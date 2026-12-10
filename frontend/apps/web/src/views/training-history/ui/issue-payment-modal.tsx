import { toUserMessage } from "@/src/shared/lib/friendly-error";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type TouchList } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { CaretDownIcon, CaretUpIcon, XIcon } from "@/src/shared/icon";
import { Button, Checkbox, Toast } from "@/src/shared/ui";
import { cn } from "@/src/shared/utils/cn";

import { reportDownloaded } from "../../issuance-complete/api/download-certificate-pdf";
import { getIssuanceBundles } from "../../issuance-complete/api/get-issuance-result";
import { useAuthStore } from "@/src/shared/store/auth-store";
import {
  trainingHistoryPdfFileName,
  generateCertificatePdf,
} from "../api/generate-certificate-pdf";
import { getCertificatePrice } from "../api/get-certificate-price";
import { getTrainingHistoryDetail, type TrainingHistoryDetail } from "../api/get-training-history-detail";
import {
  checkPaymentAfterWindowClosed,
  confirmIssuancePayment,
  IssuanceError,
  PaymentConfirmPendingError,
  postIssuancePayment,
  readPendingIssuance,
} from "../api/post-issuance-payment";
import { postSessionExtend } from "@/src/shared/api/post-session-extend";
import {
  documentHoursSummary,
  isExternalInstitutionType,
} from "@/src/shared/utils/document-total-hours";
import {
  CertificateDocumentSheet,
  paginateRows,
  toSheetRows,
  type CertificateSheetPage,
} from "./certificate-document-sheet";
import { DocumentHoursNotice } from "./document-hours-notice";

export interface IssuePaymentModalProps {
  /** 발급 대상 교육이력 ID 목록 — 1건이면 단건과 동일, N건이면 일괄 결제 */
  recordIds: string[];
  onClose: () => void;
  /** 발급 확정 시 — 페이지가 선택 상태를 비운다 */
  onIssued?: () => void;
  /** 슈퍼 계정 — 결제·발급 없이 미리보기만 제공한다 */
  previewOnly?: boolean;
  /** 모바일 리디렉션 결제에서 돌아온 경우 — 발급 완료 화면(PDF 다운로드)으로 바로 연다 */
  initialPhase?: "preview" | "issued";
}

const TOAST_DURATION_MS = 3000;

/**
 * 모달 단계 — 발급될 PDF 미리보기·결제 → 신청 내용(발급 완료).
 * confirming: 결제창은 끝났는데 서버 확정을 못 받음 — 재결제 대신 재확인만 제공한다.
 */
type ModalPhase = "preview" | "confirming" | "issued";

/** 확인서 합계 — 사내 합계 + min(외부 합계, 16). 행 시간은 그대로 둔다 */
function documentHoursOf(details: TrainingHistoryDetail[]) {
  return documentHoursSummary(
    details.map((detail) => ({
      hours: detail.hours,
      isExternal: isExternalInstitutionType(detail.institutionType),
    })),
  );
}

/** 32 → "32", 8.5 → "8.5" — 합계 시간의 소수점 꼬리 정리 */
function formatHours(value: number): string {
  return String(Number(value.toFixed(2)));
}

/**
 * 확인서 발급 미리보기·결제 모달.
 *
 * 발급 버튼을 누르면 먼저 발급될 확인서 PDF 미리보기를 보여 주고, 결제하기를
 * 눌러야 포트원 결제창이 열린다. 결제(또는 무료 재발급)가 끝나면 같은 자리에서
 * 신청 내용 요약으로 전환되고, 하단 PDF 다운로드로 확인서를 내려받는다.
 */
export function IssuePaymentModal({
  recordIds,
  onClose,
  onIssued,
  previewOnly = false,
  initialPhase = "preview",
}: IssuePaymentModalProps) {
  const [phase, setPhase] = useState<ModalPhase>(initialPhase);
  /** 확정을 기다리는 주문번호 — confirming 단계에서 재확인에 쓴다 */
  const [pendingOrderNo, setPendingOrderNo] = useState<string | null>(null);
  /**
   * 이번 발급 건의 식별값 — 발급 결과 쿼리키에 넣는다. 같은 이력을 다시 발급해도
   * 이전 묶음(문서번호·발급일)이 캐시에서 나와 PDF 에 찍히지 않게 한다.
   */
  const [issuedKey, setIssuedKey] = useState<string>(
    initialPhase === "issued" ? `return-${Date.now()}` : "",
  );
  const signIn = useAuthStore((state) => state.signIn);
  /**
   * 이전 결제가 확인돼 서버가 이미 발급함(409 PAYMENT_ALREADY_COMPLETED) — 실패로 오해해
   * 다시 누르면 새 주문으로 또 결제된다(재발급 허용 정책). 결제 버튼을 잠근다.
   */
  const [isAlreadyIssued, setIsAlreadyIssued] = useState(false);
  const [agreed, setAgreed] = useState(false);
  /** 신청 문서 상세(교육명 목록) 펼침 여부 — 신청 내용 화면에서만 쓴다 */
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  // 페이드아웃 진행 여부를 함께 들고 있다가 애니메이션 후 언마운트한다
  const [toast, setToast] = useState<{ message: string; isClosing: boolean } | null>(
    null,
  );
  const toastTimer = useRef<number | null>(null);

  /** 확인서 문서 시트 — 발급 완료 후 PDF 캡처 대상 (화면 밖 렌더) */
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [isPdfGenerating, setIsPdfGenerating] = useState(false);
  /** 이 모달에서 방금 내려받았다 — 서버 재조회 전에도 버튼을 바로 잠근다 */
  const [downloadedNow, setDownloadedNow] = useState(false);

  const queryClient = useQueryClient();

  const {
    data: details,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["training-history", "details", ...recordIds],
    queryFn: () => Promise.all(recordIds.map((id) => getTrainingHistoryDetail(id))),
  });

  /**
   * 발급 단가 — 회원등급이 가진 가격으로 서버가 정한다
   * (기본: 일반 3,000원 · 평생·연간 1,800원, 어드민 등급 화면에서 수정).
   * 표기용이며 매 발급마다 이 단가로 결제한다(무료 재발급 폐지).
   */
  const prices = useQuery({
    queryKey: ["certificate-price", ...recordIds],
    queryFn: () => Promise.all(recordIds.map((id) => getCertificatePrice(id))),
    enabled: details !== undefined,
  });

  // 발급 완료 결과 — 묶음 확인서(한 발급 이벤트 = 확인서 1건). 결제·무료 재발급으로
  // 발급이 확정된 뒤 조회한다. PDF 다운로드에 실제 확인서 번호·발급일이 들어간다
  const issuance = useQuery({
    queryKey: ["issuance-complete", issuedKey, ...recordIds],
    queryFn: () => getIssuanceBundles(recordIds),
    enabled: phase === "issued",
    staleTime: 0,
  });

  /** 결제 대상 — 전 건. 무료 재발급이 폐지돼 예외 없다 */
  const paidIds = recordIds;

  /** 건별 단가 — 서버 규칙값. 아직 로드 전이면 undefined */
  const priceById = new Map(
    (prices.data ?? []).map((price) => [price.training_record_id, price.price_krw]),
  );

  // 표기 금액 = 유료 건 단가 1회 — 단 건·일괄 동일 요금 정책. 서버 주문도 최고 단가 1회로
  // 생성하므로(sum이 아님) 화면과 실제 청구가 같다. 최종 판정은 신청 시점에 서버가 한다
  const totalAmount = paidIds.reduce(
    (max, id) => Math.max(max, priceById.get(id) ?? 0),
    0,
  );
  /** 할인 전 정가('일반' 등급 단가) — 회원 할인이 있으면 취소선으로 함께 보여 준다 */
  const basePrice = (prices.data ?? []).reduce(
    (max, price) => Math.max(max, price.base_price_krw ?? 0),
    0,
  );
  const gradeName = prices.data?.[0]?.grade_name ?? null;

  /** 발급 확정 — 목록·결제내역을 갱신하고 같은 모달에서 신청 내용으로 전환한다 */
  const handleIssued = (orderId: string | null) => {
    queryClient.invalidateQueries({ queryKey: ["training-history", "list"] });
    queryClient.invalidateQueries({ queryKey: ["payment-history"] });
    setIssuedKey(orderId ?? `free-${Date.now()}`);
    setPendingOrderNo(null);
    setPhase("issued");
    onIssued?.();
  };

  const payment = useMutation({
    mutationFn: async () => {
      // 결제창을 여는 동안 10분 인증이 끝나면 화면이 튕기고 confirm 이 401 이 된다 —
      // 결제 직전에 서버 세션을 연장하고 FE 타이머도 새 만료 시각으로 맞춘다
      const session = await postSessionExtend().catch(() => null);
      if (session) signIn(session.name, new Date(session.expires_at).getTime());
      return postIssuancePayment({
        items: recordIds.map((id) => ({ recordId: id })),
      });
    },
    onSuccess: (result) => handleIssued(result.orderId),
    onError: (error) => {
      if (error instanceof PaymentConfirmPendingError) {
        setPendingOrderNo(error.orderNo);
        setPhase("confirming");
        return;
      }
      if (error instanceof IssuanceError && error.code === "PAYMENT_ALREADY_COMPLETED") {
        // 이전 결제로 이미 발급됐다 — 목록을 갱신하고 재결제를 막는다(안내는 에러 문구로)
        setIsAlreadyIssued(true);
        queryClient.invalidateQueries({ queryKey: ["training-history", "list"] });
        queryClient.invalidateQueries({ queryKey: ["payment-history"] });
      }
    },
  });

  /**
   * 결제창을 닫았는데 '결제 중...'이 끝나지 않는 경우 — 결제 SDK 가 창 닫힘을 알려 주지
   * 않을 때가 있다(간편결제 팝업 등). 창 포커스가 돌아오거나 일정 시간이 지나면
   * '결제창을 닫으셨나요?' 구제 버튼을 연다. 화면만 풀면 이중 결제가 될 수 있어
   * 반드시 서버에 실제 결제 여부를 확인한 뒤 풀거나 발급으로 넘긴다.
   */
  const [isPayWindowStuck, setIsPayWindowStuck] = useState(false);
  useEffect(() => {
    if (!payment.isPending) {
      setIsPayWindowStuck(false);
      return;
    }
    let focusTimer: number | undefined;
    const handleFocus = () => {
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => setIsPayWindowStuck(true), 1500);
    };
    window.addEventListener("focus", handleFocus);
    const fallbackTimer = window.setTimeout(() => setIsPayWindowStuck(true), 15000);
    return () => {
      window.removeEventListener("focus", handleFocus);
      window.clearTimeout(focusTimer);
      window.clearTimeout(fallbackTimer);
    };
  }, [payment.isPending]);

  const closedWindowCheck = useMutation({
    mutationFn: async () => {
      const orderNo = readPendingIssuance()?.orderNo ?? null;
      // 주문 생성 전에 멈췄다면 결제창이 열린 적도 없다
      const paid = orderNo ? await checkPaymentAfterWindowClosed(orderNo) : false;
      return { orderNo, paid };
    },
    onSuccess: ({ orderNo, paid }) => {
      payment.reset();
      if (paid) {
        handleIssued(orderNo);
        return;
      }
      showToast("결제가 완료되지 않았어요. 다시 결제할 수 있어요");
    },
    onError: (error) => {
      showToast(toUserMessage(error, "결제 확인이 늦어지고 있어요. 잠시 후 다시 확인해 주세요"));
    },
  });

  const reconfirm = useMutation({
    mutationFn: () => confirmIssuancePayment(pendingOrderNo ?? ""),
    onSuccess: () => handleIssued(pendingOrderNo),
  });

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  /** 페이드아웃(200ms) 후 완전히 제거한다 */
  const dismissToast = () => {
    setToast((current) =>
      current ? { ...current, isClosing: true } : current,
    );
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 200);
  };

  const showToast = (message: string) => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    setToast({ message, isClosing: false });
    toastTimer.current = window.setTimeout(dismissToast, TOAST_DURATION_MS);
  };

  /**
   * PDF 다운로드 — 화면 밖에 렌더해 둔 확인서 문서 페이지들을 캡처해
   * A4 PDF 한 파일로 저장한다. 선택한 교육 건들이 하나의 문서(묶음 확인서)로
   * 합쳐진다 — 5건까지 1페이지, 넘으면 페이지가 이어진다.
   */
  const handleDownloadPdf = async () => {
    const container = sheetRef.current;
    if (!container || isDownloadUsed) return;
    setIsPdfGenerating(true);
    try {
      const elements = Array.from(
        container.querySelectorAll<HTMLElement>("[data-sheet-page]"),
      );
      if (elements.length === 0) return;
      await generateCertificatePdf(
        elements,
        trainingHistoryPdfFileName(
          issuedSheets[0]?.bundle.issuedAt ?? new Date(),
          memberName,
        ),
      );
      // 결제 1회 = 다운로드 1회 — 저장이 끝난 뒤 서버에 기록해 다시 받지 못하게 한다.
      // 슈퍼 계정 미리보기는 발급건이 아니라 기록하지 않는다
      setDownloadedNow(true);
      if (!previewOnly) {
        await Promise.all(
          issuedSheets.map(({ bundle }) => reportDownloaded(bundle.certificateId)),
        );
        queryClient.invalidateQueries({ queryKey: ["pending-downloads"] });
      }
      showToast("다운로드했어요");
    } catch (err) {
      showToast(
        toUserMessage(err, "문제가 생겼어요. 잠시 후 다시 시도해 주세요"),
      );
    } finally {
      setIsPdfGenerating(false);
    }
  };

  // 결제·재확인 진행 중에는 닫지 못하게 한다
  const canClose = !(
    (phase === "preview" && payment.isPending) ||
    (phase === "confirming" && reconfirm.isPending)
  );

  /** 미리보기 축소율 — 모달 폭에 맞춰 A4 시트(794px)를 등비 축소한다 */
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [previewScale, setPreviewScale] = useState(0.987);
  /**
   * 모바일 '크게 보기' — 폭 맞춤 미리보기는 A4 를 1/3 로 줄여 글씨를 읽을 수 없다.
   * 전체화면에서 배율을 직접 다룬다(null 이면 닫힘).
   *
   * 브라우저 핀치 확대(화면 전체 확대)는 고정 레이어 안이라 확대 후 한 손가락 이동이 먹지
   * 않았다. 그래서 이 레이어는 touch-action 으로 브라우저 확대를 끄고, 두 손가락 거리로
   * 문서 배율을 바꾼다 — 문서가 커진 만큼 스크롤 영역이 생겨 한 손가락 이동은 일반 스크롤이 된다.
   */
  const [zoomScale, setZoomScale] = useState<number | null>(null);
  const zoomFitScale =
    typeof window === "undefined" ? 1 : Math.min(1, (window.innerWidth - 32) / 794);
  const zoomBoxRef = useRef<HTMLDivElement | null>(null);
  /** 핀치 시작 상태 — 두 손가락 중점 아래 문서 좌표를 고정해 그 지점을 기준으로 확대한다 */
  const pinchRef = useRef<{
    dist: number;
    scale: number;
    midX: number;
    midY: number;
    docX: number;
    docY: number;
  } | null>(null);
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);

  const touchGeometry = (touches: TouchList, box: HTMLElement) => {
    // 호출부가 두 손가락일 때만 부른다
    const a = touches[0] as React.Touch;
    const b = touches[1] as React.Touch;
    const rect = box.getBoundingClientRect();
    return {
      dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      midX: (a.clientX + b.clientX) / 2 - rect.left,
      midY: (a.clientY + b.clientY) / 2 - rect.top,
    };
  };
  const handleZoomTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    const box = zoomBoxRef.current;
    if (event.touches.length !== 2 || zoomScale === null || !box) return;
    const g = touchGeometry(event.touches, box);
    pinchRef.current = {
      ...g,
      scale: zoomScale,
      docX: (box.scrollLeft + g.midX) / zoomScale,
      docY: (box.scrollTop + g.midY) / zoomScale,
    };
  };
  const handleZoomTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const box = zoomBoxRef.current;
    const pinch = pinchRef.current;
    if (event.touches.length !== 2 || !pinch || !box || pinch.dist === 0) return;
    const g = touchGeometry(event.touches, box);
    const next = Math.min(3, Math.max(zoomFitScale, (pinch.scale * g.dist) / pinch.dist));
    pendingScrollRef.current = {
      left: pinch.docX * next - pinch.midX,
      top: pinch.docY * next - pinch.midY,
    };
    setZoomScale(next);
  };
  const handleZoomTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length < 2) pinchRef.current = null;
  };
  // 배율이 바뀐 뒤(레이아웃 반영 후) 핀치 중점이 같은 문서 위치에 오도록 스크롤을 맞춘다
  useLayoutEffect(() => {
    const box = zoomBoxRef.current;
    const pending = pendingScrollRef.current;
    if (!box || !pending) return;
    box.scrollLeft = pending.left;
    box.scrollTop = pending.top;
    pendingScrollRef.current = null;
  }, [zoomScale]);
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const update = () => setPreviewScale(el.clientWidth / 794);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
    // isLoading — 미리보기는 상세 로딩이 끝나야 붙는다. phase 만 보면 마운트 시점(로딩 중)에
    // ref 가 비어 관찰을 못 걸고, 기본 배율 0.987(≈784px)로 남아 모바일에서 화면 밖으로 넘쳤다
  }, [phase, isLoading]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && canClose) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [canClose, onClose]);

  // 모달 뒤 본문 스크롤 잠금 — 모달 안 제스처로 배경 페이지가 굴러가지 않게 한다
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  /** 미리보기 문서 페이지 — 선택한 이력 전체가 한 문서로 합쳐진다 (연속 문서 분할) */
  const previewPages = useMemo(
    () => paginateRows(toSheetRows(details ?? [])),
    [details],
  );
  /** 빈 행으로 채우지 않은 원본 행 — 여러 페이지를 한 문서로 이어 보여줄 때 쓴다 */
  const sheetRows = useMemo(() => toSheetRows(details ?? []), [details]);
  /** 문서 머리 표기(서식·문서번호·감리원) — 첫 이력 값 */
  const headDetail = details?.[0];

  /** 발급 완료 묶음별 문서 페이지 — PDF 다운로드 캡처 대상. 보통 묶음은 1개다 */
  const issuedSheets = useMemo(() => {
    if (issuance.data === undefined || details === undefined) return [];
    const byId = new Map(details.map((detail) => [detail.id, detail]));
    return issuance.data.map((bundle) => {
      const bundleDetails = bundle.recordIds
        .map((id) => byId.get(id))
        .filter((detail): detail is TrainingHistoryDetail => detail !== undefined);
      const bundleHours = documentHoursOf(bundleDetails);
      return {
        bundle,
        pages: paginateRows(toSheetRows(bundleDetails)),
        head: bundleDetails[0],
        totalHours: bundleHours.total,
        externalCapped: bundleHours.capped,
      };
    });
  }, [issuance.data, details]);

  /** 확인서 성명 — 슈퍼 계정은 이력 소유 교육생명, 일반 회원은 로그인명 */
  const storeName = useAuthStore((state) => state.userName).replace(/\s*님$/, "");
  const memberName = previewOnly
    ? details?.[0]?.traineeName ?? storeName
    : storeName;

  /** 발급 대상 확인서 합계 — 외부교육 16시간 상한 반영. 미리보기·신청 내용 요약 표기 */
  const documentHours = documentHoursOf(details ?? []);
  const totalHours = documentHours.total;

  /** 이미 받은 발급건 — 결제 1회당 다운로드 1회라 버튼을 잠근다 */
  const isDownloadUsed =
    downloadedNow ||
    (issuedSheets.length > 0 && issuedSheets.every(({ bundle }) => bundle.downloadedAt));

  /**
   * 확인서 미리보기 문서 — 배율만 바꿔 모달 본문(폭 맞춤)과 모바일 '크게 보기' 전체화면이 함께 쓴다.
   * 시트 원본은 A4 794px. 래퍼 폭을 794×배율로 고정해 단일 페이지(aspect-ratio)도 같은 크기가 된다
   */
  const renderPreviewDocument = (scale: number) => (
    <div style={{ width: 794 * scale }}>
                  {previewPages.length > 1 ? (
                    <div
                      className="overflow-hidden mx-auto"
                      style={{ width: 794 * scale }}
                    >
                      <div style={{ zoom: scale }}>
                        <CertificateDocumentSheet
                          continuous
                          rows={sheetRows}
                          memberName={memberName}
                          supervisorGrade={headDetail?.supervisorGrade}
                          supervisorCertNo={headDetail?.supervisorCertNo}
                          formNo="제31호"
                          totalHours={totalHours}
                          externalCapped={documentHours.capped}
                        />
                      </div>
                    </div>
                  ) : (
                    previewPages.map((page, pageIndex) => (
                      <div
                        key={pageIndex}
                        className="overflow-hidden"
                        style={{ aspectRatio: "794 / 1123" }}
                      >
                        {/* 모달 본문 폭에 맞춘 등비 축소 — 시트 원본은 A4 794px */}
                        <div
                          style={{
                            width: 794,
                            transform: `scale(${scale})`,
                            transformOrigin: "top left",
                          }}
                        >
                          <PreviewSheet
                            page={page}
                            headDetail={headDetail}
                            memberName={memberName}
                            totalHours={totalHours}
                            externalCapped={documentHours.capped}
                          />
                        </div>
                      </div>
                    ))
                  )}
    </div>
  );

  const pricesLoaded = prices.isSuccess;
  const feeLabel = pricesLoaded ? totalAmount.toLocaleString("ko-KR") : "—";
  /** 선택 건 단가 — 한 회원은 등급이 하나라 전 건 단가 동일 */
  const unitFeeLabel = pricesLoaded
    ? (headDetail ? priceById.get(headDetail.id) ?? 0 : 0).toLocaleString("ko-KR")
    : "—";
  /** 회원 할인 — 정가보다 싸게 결제할 때만 정가·할인액을 표기한다 */
  const discount = pricesLoaded && basePrice > totalAmount ? basePrice - totalAmount : 0;
  const baseFeeLabel = basePrice.toLocaleString("ko-KR");
  /** 0원 등급 — 결제창 없이 서버 신청만으로 발급된다 */
  const isFree = totalAmount === 0;
  const canPay =
    agreed &&
    !payment.isPending &&
    !isAlreadyIssued &&
    pricesLoaded &&
    (totalAmount > 0 || isFree);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-5"
      onClick={() => canClose && onClose()}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={
          phase === "preview"
            ? "확인서 발급 미리보기"
            : phase === "confirming"
              ? "결제 확인"
              : "신청 내용"
        }
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "relative flex max-h-[calc(100dvh-40px)] max-w-full flex-col gap-4 overflow-y-auto overscroll-contain rounded-lg bg-white p-7 font-sans shadow-[0px_4px_24px_0px_rgba(0,0,0,0.15)] mobile:p-4",
          phase === "preview"
            ? "h-[720px] w-[840px] mobile:h-[calc(100dvh-40px)] mobile:w-full"
            : "w-[500px] mobile:w-full",
        )}
      >
        {/* X 로 닫는다. 결제 진행 중엔 닫을 수 없다 */}
        {canClose && (
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className="absolute right-4 top-4 z-10 flex size-8 cursor-pointer items-center justify-center text-gray-500"
          >
            <XIcon className="size-6" />
          </button>
        )}
        {phase === "confirming" ? (
          <div className="flex flex-col gap-4 py-2">
            <h2 className="text-18 leading-normal font-bold text-gray-900 mobile:text-16">
              결제를 확인하고 있어요
            </h2>
            <p className="text-14 leading-[1.6] text-gray-600">
              결제창은 끝났지만 아직 서버에서 결제가 확인되지 않았어요. 카드 결제가
              이미 됐을 수 있으니 <b className="text-gray-900">다시 결제하지 말고</b>{" "}
              아래 &lsquo;다시 확인&rsquo;을 눌러 주세요. 결제가 확인되면 바로 발급돼요.
            </p>
            {(reconfirm.error ?? payment.error) instanceof Error && (
              <p className="text-12 leading-normal text-red-500" role="alert">
                {toUserMessage(reconfirm.error ?? payment.error, "결제를 확인하지 못했어요. 잠시 후 다시 시도해 주세요")}
              </p>
            )}
            <Button
              color="black"
              fullWidth
              disabled={reconfirm.isPending}
              onClick={() => reconfirm.mutate()}
              className="rounded-lg bg-gray-900 py-4 text-16 font-bold hover:bg-gray-800 mobile:py-3 mobile:text-14"
            >
              {reconfirm.isPending ? "확인 중..." : "다시 확인"}
            </Button>
            <a
              href="/payment-history"
              className="text-center text-13 text-gray-500 underline"
            >
              발급·결제 내역에서 확인하기
            </a>
          </div>
        ) : phase === "preview" ? (
          isLoading ? (
            <p className="py-20 text-center text-14 text-gray-500">
              미리보기를 불러오고 있어요
            </p>
          ) : isError || !details ? (
            <div className="flex flex-col items-center gap-4 py-16 text-center">
              <p className="text-14 text-gray-700">
                {toUserMessage(error, "문제가 생겼어요. 잠시 후 다시 시도해 주세요")}
              </p>
              <div className="flex gap-2">
                <Button variant="outlined" color="gray" onClick={() => refetch()}>
                  다시 시도
                </Button>
                <Button variant="outlined" color="gray" onClick={onClose}>
                  닫기
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* 발급될 확인서 미리보기 — 결제 전이라 확인서 번호·발급일은 비어 있다 */}
              {/* 우측 여백 — 모달 우상단 닫기(X)와 겹치지 않게 */}
              <div className="flex items-center justify-between gap-2 mobile:pr-9">
                <h2 className="text-18 leading-normal font-bold text-gray-900 mobile:text-16">
                  발급 미리보기
                </h2>
                {/* 모바일 — 축소본은 글씨를 읽을 수 없어 전체화면으로 크게 본다 */}
                <button
                  type="button"
                  onClick={() => setZoomScale(zoomFitScale)}
                  className="hidden shrink-0 cursor-pointer rounded-md border border-solid border-gray-300 bg-white px-2.5 py-1 font-sans text-12 font-semibold text-gray-700 mobile:inline-flex"
                >
                  크게 보기
                </button>
              </div>
              <DocumentHoursNotice summary={documentHours} />

              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
                <div
                  ref={previewRef}
                  // 모바일 — 축소 미리보기를 누르면 크게 보기. 데스크톱은 그대로 읽을 수 있어 동작 없음
                  onClick={() => {
                    if (window.matchMedia("(max-width: 800px)").matches) setZoomScale(zoomFitScale);
                  }}
                  className="w-full flex-none [&>*]:pointer-events-none mobile:cursor-zoom-in"
                >
                  {/* 여러 페이지 — 미리보기에서는 한 문서로 이어 보여준다. 페이지 경계마다
                      생기던 여백 띠(앞 페이지 하단 슬랙+다음 페이지 상단 패딩)를 없애고
                      연속 문서처럼 보이게. 페이지 분할은 내려받는 PDF(밑의 캡처 컨테이너)가 담당.
                      zoom 은 transform 과 달리 레이아웃 높이에 반영돼 다음 요소와 간격이 유지된다 */}
                  {renderPreviewDocument(previewScale)}
                </div>
              </div>

              {/* 슈퍼 계정 — 결제 단계 없음. 미리보기 안내만 */}
              {previewOnly ? (
                <p className="shrink-0 rounded-md bg-gray-100 px-4 py-3 text-13 leading-normal text-gray-500">
                  슈퍼 계정 미리보기예요. 발급·결제는 일반 회원 로그인에서만 가능해요.
                </p>
              ) : (
              <div className="flex shrink-0 flex-col gap-3">
                {paidIds.length > 0 && (
                  <div className="flex w-full items-start justify-between text-14 leading-normal mobile:text-12">
                    <p className="text-gray-600">
                      확인서 {paidIds.length}건 (
                      {discount > 0 && (
                        <span className="mr-1 text-gray-400 line-through">{baseFeeLabel}원</span>
                      )}
                      {unitFeeLabel}원)
                    </p>
                    <p className="text-gray-700">{discount > 0 ? baseFeeLabel : feeLabel}원</p>
                  </div>
                )}

                {discount > 0 && (
                  <div className="flex w-full items-start justify-between text-14 leading-normal mobile:text-12">
                    <p className="text-gray-600">{gradeName ? `${gradeName} 회원 할인` : "회원 할인"}</p>
                    <p className="text-primary-700">-{discount.toLocaleString("ko-KR")}원</p>
                  </div>
                )}

                <div className="flex w-full items-start justify-between text-16 leading-normal font-bold text-gray-900 mobile:text-14">
                  <p>결제 금액</p>
                  <p>
                    {discount > 0 && (
                      <span className="mr-1.5 font-medium text-gray-400 line-through">
                        {baseFeeLabel}원
                      </span>
                    )}
                    {feeLabel}원
                  </p>
                </div>

                <Checkbox
                  size="s"
                  checked={agreed}
                  onChange={(event) => setAgreed(event.target.checked)}
                >
                  [필수] 발급·환불 규정에 동의합니다.
                </Checkbox>

                <Button
                  color="black"
                  fullWidth
                  disabled={!canPay}
                  onClick={() => payment.mutate()}
                  className="rounded-lg bg-gray-900 py-4 text-16 font-bold hover:bg-gray-800 mobile:py-3 mobile:text-14"
                >
                  <span className="flex items-center gap-2">
                    <span>{feeLabel}원</span>
                    <span>
                      {payment.isPending
                        ? "결제 중..."
                        : isFree
                          ? "발급하기"
                          : "결제하기"}
                    </span>
                  </span>
                </Button>

                {payment.isPending && isPayWindowStuck && (
                  <div className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 px-4 py-3 mobile:px-3">
                    <p className="text-13 leading-normal text-gray-700 mobile:text-12">
                      결제창을 닫으셨나요?
                    </p>
                    <button
                      type="button"
                      disabled={closedWindowCheck.isPending}
                      onClick={() => closedWindowCheck.mutate()}
                      className="shrink-0 cursor-pointer font-sans text-13 font-semibold text-gray-900 underline disabled:cursor-default disabled:text-gray-400 mobile:text-12"
                    >
                      {closedWindowCheck.isPending ? "확인 중..." : "결제 상태 확인"}
                    </button>
                  </div>
                )}

                {prices.isError && (
                  <p className="text-12 leading-normal text-red-500" role="alert">
                    가격 정보를 불러오지 못했어요. 모달을 닫고 다시 열어 주세요
                  </p>
                )}

                {payment.isError && (
                  <p className="text-12 leading-normal text-red-500" role="alert">
                    {toUserMessage(payment.error, "결제에 실패했어요. 잠시 후 다시 시도해 주세요")}
                  </p>
                )}

                {isAlreadyIssued && (
                  <a
                    href="/payment-history"
                    className="text-center text-13 text-gray-700 underline"
                  >
                    발급·결제 내역에서 확인서 보기
                  </a>
                )}

                <p className="text-12 leading-normal text-gray-400">
                  발급 완료 후에는 환불되지 않습니다.
                </p>
              </div>
              )}
            </>
          )
        ) : (
          <>
            {/* 신청 내용 — 발급 완료 요약. 확인서 번호·진위확인 정보는 발급·결제 내역 화면에서 본다 */}
            <h2 className="text-18 leading-normal font-bold text-gray-900 mobile:text-16">
              신청 내용
            </h2>

            {issuance.isLoading ? (
              <p className="py-20 text-center text-14 text-gray-500">
                확인서 정보를 불러오고 있어요
              </p>
            ) : issuance.isError || !issuance.data ? (
              <div className="flex flex-col items-center gap-4 py-16 text-center">
                <p className="text-14 text-gray-700">
                  {toUserMessage(issuance.error, "문제가 생겼어요. 잠시 후 다시 시도해 주세요")}
                </p>
                <Button
                  variant="outlined"
                  color="gray"
                  onClick={() => issuance.refetch()}
                >
                  다시 시도
                </Button>
              </div>
            ) : (
              <dl className="flex w-full flex-col gap-4 rounded-lg border border-solid border-gray-200 p-5 mobile:p-3">
                <div className="flex flex-col gap-3">
                  <DetailRow label="신청 문서" value="계속교육내역확인서" />
                  {/* 상세보기 — 신청한 교육 건들을 나열한다. 접으면 한 줄 토글만 남는다 */}
                  <button
                    type="button"
                    aria-expanded={isDetailOpen}
                    onClick={() => setIsDetailOpen((open) => !open)}
                    className="flex cursor-pointer items-center gap-1 self-start font-sans text-12 leading-normal font-medium text-gray-500 hover:text-gray-700"
                  >
                    상세보기
                    {isDetailOpen ? (
                      <CaretUpIcon className="size-3" />
                    ) : (
                      <CaretDownIcon className="size-3" />
                    )}
                  </button>
                  {isDetailOpen && (
                    <ul className="flex flex-col gap-1.5 pb-1">
                      {(details ?? []).map((detail) => (
                        <li
                          key={detail.id}
                          className="font-sans text-12 leading-normal text-gray-600"
                        >
                          {detail.courseName}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <DetailRow label="총시간" value={`${formatHours(totalHours)}시간`} />
                <DetailRow label="총건수" value={`${details?.length ?? recordIds.length}건`} />
              </dl>
            )}

            {/* PDF 다운로드 — 발급된 묶음 확인서를 내려받는다. 결제 1회당 1회 */}
            <div className="mt-auto flex shrink-0 flex-col gap-2">
              <p className="text-center font-sans text-12 leading-normal text-gray-500">
                {isDownloadUsed
                  ? "이미 내려받은 확인서예요. 다시 받으려면 새로 발급해 주세요"
                  : "결제한 확인서는 1회 다운로드할 수 있어요"}
              </p>
              <Button
                color="black"
                fullWidth
                disabled={isPdfGenerating || issuedSheets.length === 0 || isDownloadUsed}
                onClick={() => void handleDownloadPdf()}
                className="rounded-lg bg-gray-900 py-4 text-16 font-bold hover:bg-gray-800 mobile:py-3 mobile:text-14"
              >
                {isPdfGenerating ? "생성 중..." : isDownloadUsed ? "다운로드 완료" : "PDF 다운로드"}
              </Button>
            </div>

            {/* 화면 밖 렌더 — PDF 캡처 대상. 묶음별 문서 페이지를 모두 담는다 */}
            {issuedSheets.length > 0 && (
              <div
                aria-hidden
                className="fixed left-[-10000px] top-0"
              >
                <div ref={sheetRef}>
                  {issuedSheets.map(({ bundle, pages, head, totalHours, externalCapped }) =>
                    pages.map((page, pageIndex) => (
                      <div
                        key={`${bundle.verificationId}-${pageIndex}`}
                        data-sheet-page>
                        {/* 확인서 번호는 모든 페이지 하단에 같은 번호로 들어간다(협회 발급 방식) */}
                        <CertificateDocumentSheet
                          rows={page.rows}
                          showHead={page.showHead}
                          showClosing={page.showClosing}
                          startNo={page.startNo}
                          pageNo={pageIndex + 1}
                          pageCount={pages.length}
                          totalHours={totalHours}
                          externalCapped={externalCapped}
                          memberName={memberName}
                          supervisorGrade={head?.supervisorGrade}
                          supervisorCertNo={head?.supervisorCertNo}
                          formNo="제31호"
                          docNo={bundle.docNo ?? undefined}
                          issuedOnLabel={formatKoreanDate(bundle.issuedAt)}
                          certificateNumber={bundle.certificateNumber ?? undefined}
                        />
                      </div>
                    )),
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* 모바일 '크게 보기' — 전체화면. 두 손가락 확대, 한 손가락 이동(스크롤) */}
      {zoomScale !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="확인서 미리보기 크게 보기"
          className="fixed inset-0 z-[60] flex flex-col bg-gray-900"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3">
            <p className="font-sans text-14 font-semibold text-white">확인서 미리보기</p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZoomScale(zoomScale < 0.99 ? 1 : zoomFitScale)}
                className="cursor-pointer rounded-md border border-solid border-white/40 px-2.5 py-1 font-sans text-12 font-semibold text-white"
              >
                {zoomScale < 0.99 ? "원본 크기" : "화면 맞춤"}
              </button>
              <button
                type="button"
                aria-label="크게 보기 닫기"
                onClick={() => setZoomScale(null)}
                className="flex size-8 cursor-pointer items-center justify-center text-white"
              >
                <XIcon className="size-5" />
              </button>
            </div>
          </div>
          <div
            ref={zoomBoxRef}
            onTouchStart={handleZoomTouchStart}
            onTouchMove={handleZoomTouchMove}
            onTouchEnd={handleZoomTouchEnd}
            onTouchCancel={handleZoomTouchEnd}
            // 브라우저 핀치 확대를 끄고 한 손가락 스크롤만 허용 — 확대는 위 핸들러가 한다
            style={{ touchAction: "pan-x pan-y" }}
            className="min-h-0 flex-1 overflow-auto overscroll-contain px-4 pb-6"
          >
            <div className="mx-auto w-fit bg-white [&>*]:pointer-events-none">
              {renderPreviewDocument(zoomScale)}
            </div>
          </div>
        </div>
      )}

      {/* 다운로드 피드백 */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2">
          <Toast
            type="success"
            onClose={dismissToast}
            className={cn(toast.isClosing && "animate-toast-out")}
          >
            {toast.message}
          </Toast>
        </div>
      )}
    </div>
  );
}

/** 신청 내용 행 — 라벨(gray-500) / 값(gray-800), 하단 구분선 */
function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex w-full items-center justify-between border-b border-solid border-gray-100 pb-3 text-14 leading-normal font-medium">
      <dt className="whitespace-nowrap text-gray-500">{label}</dt>
      <dd className="text-gray-800">{value}</dd>
    </div>
  );
}

/** 발급일시(ISO) → 확인서 발급일 표기 (예: 2026년 7월 23일) */
function formatKoreanDate(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일`;
}

/**
 * 미리보기 문서 — 결제 전이라 발급일·확인서 번호는 비워 둔다.
 * 실제 발급분과 같은 서식이라 내려받은 PDF와 모양이 같다.
 */
function PreviewSheet({
  page,
  headDetail,
  memberName,
  totalHours,
  externalCapped,
}: {
  page: CertificateSheetPage;
  headDetail?: TrainingHistoryDetail;
  memberName: string;
  totalHours: number;
  externalCapped: boolean;
}) {
  return (
    <CertificateDocumentSheet
      rows={page.rows}
      showHead={page.showHead}
      showClosing={page.showClosing}
      startNo={page.startNo}
      totalHours={totalHours}
      externalCapped={externalCapped}
      memberName={memberName}
      supervisorGrade={headDetail?.supervisorGrade}
      supervisorCertNo={headDetail?.supervisorCertNo}
      formNo="제31호"
    />
  );
}
