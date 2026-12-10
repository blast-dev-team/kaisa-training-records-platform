import { toUserMessage } from "@/src/shared/lib/friendly-error";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "react-toastify";
import type { ColumnDef } from "@tanstack/react-table";
import { Award, FileSpreadsheet, CalendarPlus, FileDown, Pencil, Plus, Trash2 } from "lucide-react";
import { AppTable } from "@/src/shared/ui/app-table";
import { Button } from "@/src/shared/ui/button";
import { Dialog } from "@/src/shared/ui/dialog";
import { FilterBar, FilterRow } from "@/src/shared/ui/filter-bar";
import { PageContainer } from "@/src/shared/ui/page-container";
import { TrainingRecordImportDialog } from "./training-record-import-dialog";
import { PageHead } from "@/src/shared/ui/page-head";
import { SearchableSelect, fetchOptions } from "@/src/shared/ui/searchable-select";
import { DateField } from "@/src/shared/ui/date-picker/date-field";
import { adjustDateRange } from "@/src/shared/utils/date-range";
import { SearchInput } from "@/src/shared/ui/search-input";
import { Select } from "@/src/shared/ui/select";
import { cn } from "@/src/shared/utils/cn";
import { formatNumber, toYMD, todayYMD, yearsAgoYMD } from "@/src/shared/utils/format";
import { useShiftRangeSelect } from "@/src/shared/hooks/use-shift-range-select";
import {
  deleteTrainingRecord,
  deleteTrainingRecordBulk,
  postCompletionCertificatesIssue,
  trainingRecordQueries,
  COMPLETION_STATUS_LABELS,
  type CompletionCertificate,
  type TrainingRecord,
} from "@/src/entities/training-record";
import { traineeQueries } from "@/src/entities/trainee";
import { TrainingRecordFormDialog } from "./training-record-form-dialog";
import { TrainingRecordBulkEditDialog } from "./training-record-bulk-edit-dialog";
import { CertificatePreviewModal } from "./certificate-preview-modal";
import { CompletionCertificateModal } from "./completion-certificate-modal";
import { SessionPickerDialog } from "@/src/views/course-sessions/ui/session-picker-dialog";
import { AttachTraineesDialog } from "@/src/views/course-sessions/ui/attach-trainees-dialog";
import type { CourseSession } from "@/src/entities/course-session";

/** 수료증 발급 자격 — 내부 기관의 수료 완료 내역 + 수강 기간 존재 */
const canIssueCompletion = (record: TrainingRecord) =>
  record.institutionType === "internal" &&
  record.completionStatus === "completed" &&
  Boolean(record.startedAt) &&
  Boolean(record.endedAt);

/** 조회기간 칩 — 레거시 프로그램(전체·최근 3년·최근 1년) 이식. 'all'이 기본이라 URL 키 생략 */
const PERIOD_CHIPS = [
  { key: "all", label: "전체" },
  { key: "recent3y", label: "최근 3년" },
  { key: "recent1y", label: "최근 1년" },
] as const;
type PeriodChip = (typeof PERIOD_CHIPS)[number]["key"];

/** 교육생 선택 드롭다운 옵션 — 성명 검색, 보조 표기는 수석감리원증번호 → 감리원증번호 → 교육생번호 */
const traineeOptionsFetcher = fetchOptions("/trainees", {}, (t) => ({
  value: t.id as string,
  label: t.name as string,
  hint:
    (t.senior_cert_no as string | null) ??
    (t.cert_no as string | null) ??
    (t.trainee_no as string | null) ??
    undefined,
}));

export function TrainingRecordListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const traineeId = searchParams.get("trainee_id") ?? "";
  const institutionType = searchParams.get("type") ?? "";
  const status = searchParams.get("status") ?? "";
  const q = searchParams.get("q") ?? "";
  const from = searchParams.get("from") ?? "";
  const to = searchParams.get("to") ?? "";
  // 조회기간 칩 — from/to 직접 지정 시 칩은 해제된다 (web 교육이력과 동일 패턴)
  const period = (searchParams.get("period") as PeriodChip | null) ?? "all";
  // 정렬 — 수강기간순이 기본. 등록순은 이관 데이터가 등록 시각이 없어 실등록분만 본다
  const sort = searchParams.get("sort") === "registration" ? "registration" : "period";
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const limit = Math.max(1, Number(searchParams.get("limit") ?? 10) || 10);

  const [searchInput, setSearchInput] = useState(q);
  const [formOpen, setFormOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<TrainingRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TrainingRecord | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachSession, setAttachSession] = useState<CourseSession | null>(null);

  /**
   * 칩 기간의 실효 조회 범위 — 쿼리·date input에 그대로 노출된다.
   * URL에 from/to가 있으면 그 값이 우선(직접 지정), 없으면 칩 기간으로 오늘 기준 역산.
   * 렌더마다 재계산 — '오늘'을 굳히지 않는다 (timezone.md).
   */
  const defaultFrom =
    period === "recent1y" ? yearsAgoYMD(1) : period === "recent3y" ? yearsAgoYMD(3) : "";
  const effFrom = from || defaultFrom;
  const effTo = to || (period === "all" ? "" : todayYMD());

  // 확인서 PDF 발급 — 체크박스 선택(페이지 이동 간 유지) + 모달 미리보기 후 다운로드
  const [selected, setSelected] = useState<Map<string, TrainingRecord>>(new Map());
  const [previewRecords, setPreviewRecords] = useState<TrainingRecord[] | null>(null);
  // 수료증 발급 — 발급 응답(번호 포함)으로 미리보기 모달
  const [issuedCertificates, setIssuedCertificates] = useState<CompletionCertificate[] | null>(
    null,
  );
  // 일괄 수정 모달 — 체크박스 선택분. 저장 성공 시 선택 해제
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkEditRecords, setBulkEditRecords] = useState<TrainingRecord[]>([]);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const { data, error: listError, refetch: refetchList } = useQuery(
    trainingRecordQueries.list({
      traineeId: traineeId || undefined,
      institutionType: institutionType || undefined,
      completionStatus: status || undefined,
      search: q || undefined,
      dateFrom: effFrom || undefined,
      dateTo: effTo || undefined,
      sort,
      page,
      limit,
    }),
  );

  // Shift+클릭 범위 선택 — 현재 페이지에 보이는 순서 기준
  const { pick: pickRange } = useShiftRangeSelect({
    items: data?.items ?? [],
    getKey: (r: TrainingRecord) => r.id,
  });

  /** 누른 행(Shift 면 범위)을 checked 상태로 맞춘다 — checked 생략 시 누른 행의 반대 상태 */
  const setRowsChecked = useCallback(
    (record: TrainingRecord, checked?: boolean) => {
      const targets = pickRange(record);
      setSelected((prev) => {
        const next = new Map(prev);
        const on = checked ?? !prev.has(record.id);
        for (const t of targets) {
          if (on) next.set(t.id, t);
          else next.delete(t.id);
        }
        return next;
      });
    },
    [pickRange],
  );

  /** 행 클릭·체크박스 공용 토글 — 행 자체를 클릭해도 선택이 바뀐다 */
  const toggleRow = useCallback((record: TrainingRecord) => setRowsChecked(record), [setRowsChecked]);

  // 검색·필터가 바뀌면 행 집합의 의미가 달라진다 — 안 보이는 내역이 남지 않게 선택 해제
  useEffect(() => {
    setSelected(new Map());
  }, [traineeId, institutionType, status, q, from, to, period, sort]);

  /** 선택된 교육생 이름 — 옵션 목록에 없어도 드롭다운에 표시 */
  const { data: selectedTrainee } = useQuery({
    ...traineeQueries.detail(traineeId),
    enabled: !!traineeId,
  });

  const queryClient = useQueryClient();

  // 선택은 선택 시점의 행 객체를 담는다 — 목록이 다시 오면 보이는 행의 최신 값으로 바꿔 끼운다
  // (예전에는 다른 곳에서 고친 시수가 확인서 미리보기·일괄 작업에 반영되지 않았다)
  useEffect(() => {
    const items = data?.items;
    if (!items || items.length === 0) return;
    setSelected((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const row of items) {
        if (next.has(row.id) && next.get(row.id) !== row) {
          next.set(row.id, row);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [data]);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteTrainingRecord(id),
    onSuccess: (_result, id) => {
      // 삭제한 행은 선택에서도 뺀다 — 남아 있으면 일괄 삭제가 404 로 전체 실패했다
      setSelected((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      toast.success("이력을 삭제했어요");
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: trainingRecordQueries.all() });
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: (ids: string[]) => deleteTrainingRecordBulk(ids),
    onSuccess: (deleted) => {
      toast.success(`${deleted}건의 이력을 삭제했어요. 감사로그에는 남아 있어요`);
      setBulkDeleteOpen(false);
      setSelected(new Map());
      queryClient.invalidateQueries({ queryKey: trainingRecordQueries.all() });
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  /** 선택 중 수료증 발급 자격 건 — 일괄 발급 버튼 활성·대상 계산에 쓴다 */
  const eligibleRecords = [...selected.values()].filter(canIssueCompletion);

  // 수료증 발급 — 서버에 문서 생성(번호 채번) → 응답으로 미리보기 모달
  const issueCompletionMutation = useMutation({
    mutationFn: (ids: string[]) => postCompletionCertificatesIssue({ training_record_ids: ids }),
    onSuccess: (certificates) => {
      setIssuedCertificates(certificates);
      // 발급이 확정된 내역은 선택에서 뺀다 — 일괄 발급이면 선택이 비고,
      // 행 단건 발급은 선택하지 않은 다른 행을 건드리지 않는다
      setSelected((prev) => {
        const next = new Map(prev);
        for (const cert of certificates) next.delete(cert.trainingRecordId);
        return next;
      });
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const updateParams = (patch: Record<string, string | null>, resetPage = true) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    if (resetPage) next.delete("page");
    setSearchParams(next, { replace: false });
  };

  const columns = useMemo<ColumnDef<TrainingRecord, unknown>[]>(
    () => [
      {
        id: "select",
        header: ({ table }) => {
          const pageRows = table.getCoreRowModel().rows;
          const pageIds = pageRows.map((r) => r.original.id);
          const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
          return (
            <input
              type="checkbox"
              className="size-4 accent-accent cursor-pointer"
              checked={allSelected}
              onChange={(e) => {
                const next = new Map(selected);
                for (const r of pageRows) {
                  if (e.target.checked) next.set(r.original.id, r.original);
                  else next.delete(r.original.id);
                }
                setSelected(next);
              }}
            />
          );
        },
        cell: ({ row }) => (
          <input
            type="checkbox"
            className="size-4 accent-accent cursor-pointer"
            checked={selected.has(row.original.id)}
            onChange={(e) => setRowsChecked(row.original, e.target.checked)}
            onClick={(e) => e.stopPropagation()}
          />
        ),
        meta: { width: 50 },
      },
      {
        accessorKey: "courseName",
        header: "과정명",
        meta: { width: 330 },
        cell: ({ row }) => (
          <span className="block truncate font-medium text-ink" title={row.original.courseName}>
            {row.original.courseName}
          </span>
        ),
      },
      {
        accessorKey: "institutionType",
        header: "구분",
        meta: { width: 60 },
        cell: ({ row }) => {
          // 이력 source(생성 시점 스냅샷) 말고 기관의 현재 구분 — 확인서 합계·16시간 한도와 같은 기준.
          // 구분 미선택은 없다 — NULL 도 외부 취급
          const type = row.original.institutionType;
          return type === "internal" ? "사내" : "외부";
        },
      },
      {
        accessorKey: "institutionName",
        header: "기관",
        meta: { width: 200 },
        cell: ({ row }) => (
          <span title={row.original.institutionName ?? undefined}>
            {row.original.institutionName ?? "—"}
          </span>
        ),
      },
      {
        id: "trainee",
        header: "감리원",
        meta: { width: 100 },
        cell: ({ row }) => (
          <span>
            <span className="text-ink">{row.original.traineeName ?? "—"}</span>
          </span>
        ),
      },
      {
        // 감리원증 번호 — trainee 조인 값(현재 값). record 스냅샷 컬럼은 레거시
        id: "traineeCertNo",
        header: "자격증번호",
        meta: { width: 230 },
        cell: ({ row }) => row.original.traineeCertNo ?? "—",
      },
      {
        accessorKey: "traineeBirthDate",
        header: "생년월일",
        meta: { width: 120 },
        cell: ({ row }) => row.original.traineeBirthDate ?? "—",
      },
      {
        id: "hours",
        header: "이수시수",
        meta: { width: 80, align: "right" },
        // 시수는 하나로 관리 — 이수 시수(서버가 total_hours 로 채움)만 노출, 없으면 총 시수로 폴백
        cell: ({ row }) => row.original.completedHours ?? row.original.totalHours ?? "—",
      },
      {
        id: "period",
        header: "기간",
        meta: { width: 220 },
        cell: ({ row }) => {
          const s = row.original.startedAt;
          const e = row.original.endedAt;
          if (!s && !e) return "—";
          return `${s ?? "?"} ~ ${e ?? "진행중"}`;
        },
      },
      {
        id: "createdAt",
        header: "등록일",
        meta: { width: 120 },
        cell: ({ row }) => toYMD(row.original.createdAt) ?? "—",
      },
      {
        id: "actions",
        header: "",
        // PDF·수료증 아이콘 버튼 각 ~68px + 수정·삭제 각 48px + gap 18px + 셀 패딩 32px = 262px — 그래서 270.
        meta: { width: 300 },
        cell: ({ row }) => {
          const eligible = canIssueCompletion(row.original);
          return (
            <div className="flex items-center justify-end gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setPreviewRecords([row.original]);
                }}
              >
                <FileDown className="size-3.5" /> PDF
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!eligible}
                title={
                  eligible
                    ? undefined
                    : !row.original.startedAt || !row.original.endedAt
                      ? "수강 기간이 없는 교육은 수료증을 발급할 수 없어요"
                      : "사내 기관의 수료 완료 내역만 발급할 수 있어요"
                }
                onClick={(e) => {
                  e.stopPropagation();
                  issueCompletionMutation.mutate([row.original.id]);
                }}
              >
                <Award className="size-3.5" /> 수료증
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditTarget(row.original);
                  setFormOpen(true);
                }}
              >
                수정
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-danger hover:text-danger"
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteTarget(row.original);
                }}
              >
                삭제
              </Button>
            </div>
          );
        },
      },
    ],
    // toggleRow 는 setRowsChecked 를 감싼 useCallback 이라 함께 안정적이다
    [selected, setRowsChecked],
  );

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  /** 현재 필터(기간·검색·교육생) 전체의 시수 합계 — 현재 페이지 합이 아님 (BE SUM) */
  const hoursSum = data?.totalHoursSum ?? 0;

  return (
    <PageContainer>
      <TrainingRecordImportDialog isOpen={importOpen} onClose={() => setImportOpen(false)} />

      <PageHead
        title="교육 내역 관리"
        subtitle={`총 ${total.toLocaleString()}건`}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <FileSpreadsheet className="size-4" /> 엑셀 등록
            </Button>
            <Button variant="outline" onClick={() => setPickerOpen(true)}>
              <CalendarPlus className="size-4" /> 일정으로 등록
            </Button>
            <Button
              onClick={() => {
                setEditTarget(null);
                setFormOpen(true);
              }}
            >
              <Plus className="size-4" /> 내역 등록
            </Button>
          </div>
        }
      />

      <FilterBar>
        <FilterRow label="감리원">
          <SearchableSelect
            className="w-100"
            value={traineeId || null}
            onChange={(v) => updateParams({ trainee_id: v })}
            fetchPage={traineeOptionsFetcher}
            placeholder="성명(전체)으로 검색 후 선택"
            clearable
            disableCreate
            queryKeyPrefix={["options", "trainees"]}
            // 동명이인 구분 — 선택 후에도 어떤 감리원인지 번호로 보이게
            // 번호 우선순위: 수석감리원증번호 → 감리원증번호 → 교육생번호
            selectedLabel={
              selectedTrainee
                ? `${selectedTrainee.name} (${
                    selectedTrainee.seniorCertNo ??
                    selectedTrainee.certNo ??
                    selectedTrainee.traineeNo ??
                    "미지정"
                  })`
                : undefined
            }
          />
        </FilterRow>
        <FilterRow label="검색">
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              updateParams({ q: searchInput.trim() || null });
            }}
          >
            <SearchInput
              className="w-64"
              placeholder="과정명 · 기관명"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onClear={() => updateParams({ q: null })}
            />
            <Button type="submit" variant="secondary" size="sm">
              검색
            </Button>
          </form>
        </FilterRow>
        <FilterRow label="구분">
          <Select
            className="w-36"
            value={institutionType}
            onChange={(e) => updateParams({ type: e.target.value || null })}
          >
            <option value="">전체</option>
            <option value="internal">사내</option>
            <option value="external">외부</option>
          </Select>
        </FilterRow>
        <FilterRow label="정렬">
          <Select
            className="w-36"
            value={sort}
            onChange={(e) =>
              updateParams({ sort: e.target.value === "registration" ? e.target.value : null })
            }
          >
            <option value="period">수강기간순</option>
            <option value="registration">등록순</option>
          </Select>
        </FilterRow>
        <FilterRow label="기간">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <DateField
                ariaLabel="시작일"
                className="w-36"
                value={effFrom}
                onChange={(v) => {
                  const r = adjustDateRange({ from: effFrom, to: effTo }, "from", v);
                  updateParams({ from: r.from || null, to: r.to || null, period: null });
                }}
                maxDate={effTo || undefined}
              />
              <span className="text-ink-3">~</span>
              <DateField
                ariaLabel="종료일"
                className="w-36"
                value={effTo}
                onChange={(v) => {
                  const r = adjustDateRange({ from: effFrom, to: effTo }, "to", v);
                  updateParams({ from: r.from || null, to: r.to || null, period: null });
                }}
                minDate={effFrom || undefined}
              />
            </div>
            {/* 조회기간 칩 — 직접 지정 시 칩은 해제 (web 교육이력과 동일) */}
            <div className="flex gap-1.5">
              {PERIOD_CHIPS.map((chip) => {
                const active = (from || to ? null : period) === chip.key;
                return (
                  <button
                    key={chip.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      updateParams({
                        from: null,
                        to: null,
                        period: chip.key === "all" ? null : chip.key,
                      })
                    }
                    className={cn(
                      "cursor-pointer rounded-md px-3 py-1.5 text-13 font-medium whitespace-nowrap transition-colors",
                      active
                        ? "bg-ink text-white"
                        : "border border-line bg-panel text-ink-2 hover:text-ink",
                    )}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>
        </FilterRow>
      </FilterBar>

      {/* 등록순 안내 — 이관(미러링) 데이터는 created_at 이 일괄 반영되어 등록순의 의미가 없다.
          서버가 2026-09-01 이후 실등록분만 내려주므로 그 사실을 그대로 알려준다 */}
      {sort === "registration" && (
        <div className="flex w-full items-start rounded-md border-l-4 border-solid border-accent bg-accent-soft px-4 py-2.5">
          <p className="flex-1 text-13 leading-[1.6] text-ink-2">
            등록순은 <b className="font-semibold text-ink">2026년 9월 이후 등록된 내역</b>만
            보여줘요 — 그 이전 데이터는 시스템 이관으로 일괄 등록되어 실제 등록 순서가 없어요. 이관
            데이터는 수강기간순으로 확인해 주세요.
          </p>
        </div>
      )}

      {/* 총 수료시간 — 교육생 필터가 있을 때만. 없으면 전체 교육생 합계라 의미가 없다 (레거시 총계 위치) */}
      {traineeId && (
        <div className="mb-1 flex items-baseline gap-1.5">
          <span className="text-14 text-ink-2">총 수료시간</span>
          <span className="text-14 font-semibold text-ink">{formatNumber(hoursSum)}</span>
          <span className="text-14 text-ink-2">시간</span>
        </div>
      )}

      {selected.size > 0 && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-line bg-panel px-4 py-2.5">
          <span className="text-14 text-ink-2">선택 {selected.size}건</span>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Map())}>
            선택 해제
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setBulkEditRecords([...selected.values()]);
              setBulkEditOpen(true);
            }}
          >
            <Pencil className="size-3.5" /> 일괄 수정
          </Button>
          <Button
            size="sm"
            title="수강 기간이 없는 이력은 발급 대상에서 제외돼요"
            onClick={() => {
              const values = [...selected.values()];
              // 수강 기간 미기재 이력은 확인서에 기간이 비어 발급될 수 없다 — 대상에서 제외
              const withoutPeriod = values.filter(
                (r) => !r.startedAt || !r.endedAt,
              );
              const issuables = values.filter((r) => r.startedAt && r.endedAt);
              if (withoutPeriod.length > 0) {
                toast.info(
                  `수강 기간이 없는 교육은 확인서를 발급할 수 없어요 — ${withoutPeriod.length}건은 제외했어요`,
                );
              }
              if (issuables.length === 0) return;
              setPreviewRecords(issuables);
            }}
          >
            <FileDown className="size-4" /> 확인서 미리보기
          </Button>
          <Button
            size="sm"
            disabled={eligibleRecords.length === 0}
            title={
              eligibleRecords.length === 0
                ? "선택 내역 중 사내 기관 수료 완료 건이 없어요"
                : undefined
            }
            onClick={() => {
              const excluded = selected.size - eligibleRecords.length;
              if (excluded > 0) {
                toast.info(`사내 기관 수료 완료 건만 발급해요 — ${excluded}건은 제외했어요`);
              }
              issueCompletionMutation.mutate(eligibleRecords.map((r) => r.id));
            }}
          >
            <Award className="size-4" /> 수료증 발급
          </Button>
          <Button variant="destructive" size="sm" onClick={() => setBulkDeleteOpen(true)}>
            <Trash2 className="size-3.5" /> 일괄 삭제
          </Button>
        </div>
      )}

      <AppTable
        columns={columns}
        data={items}
        isLoading={!data && !listError}
        error={listError}
        onRetry={() => void refetchList()}
        onRowClick={toggleRow}
        isRowSelected={(r) => selected.has(r.id)}
        emptyMessage={
          traineeId && selectedTrainee
            ? `${selectedTrainee.name}(${selectedTrainee.traineeNo ?? "미지정"}) 감리원의 교육내역이 없어요`
            : "조건에 맞는 교육내역이 없어요"
        }
        page={page}
        totalPages={totalPages}
        onPageChange={(p) => updateParams({ page: String(p) }, false)}
        limit={limit}
        onLimitChange={(n) => updateParams({ limit: String(n) })}
        paginationInfo={`총 ${total.toLocaleString()}건 · ${page}/${totalPages}페이지`}
        columnDividers
        fixedLayout
      />

      <TrainingRecordFormDialog
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        record={editTarget}
      />

      <CertificatePreviewModal
        isOpen={previewRecords !== null}
        onClose={() => setPreviewRecords(null)}
        records={previewRecords ?? []}
        onDownloaded={(ids) =>
          setSelected((prev) => {
            const next = new Map(prev);
            for (const id of ids) next.delete(id);
            return next;
          })
        }
      />

      <CompletionCertificateModal
        isOpen={issuedCertificates !== null}
        onClose={() => setIssuedCertificates(null)}
        certificates={issuedCertificates}
      />

      <TrainingRecordBulkEditDialog
        isOpen={bulkEditOpen}
        onClose={() => setBulkEditOpen(false)}
        records={bulkEditRecords}
        onSaved={() => setSelected(new Map())}
      />

      <SessionPickerDialog
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(session) => setAttachSession(session)}
      />
      <AttachTraineesDialog
        isOpen={attachSession !== null}
        onClose={() => setAttachSession(null)}
        session={attachSession}
      />

      <Dialog
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="내역 삭제"
        description={
          deleteTarget
            ? `${deleteTarget.traineeName ?? ""}의 '${deleteTarget.courseName}' 내역을 삭제할까요? 삭제 후에도 감사로그에는 남아요.`
            : undefined
        }
        actions={[
          { label: "취소", onClick: () => setDeleteTarget(null) },
          {
            label: "삭제",
            variant: "danger",
            isLoading: deleteMutation.isPending,
            onClick: () => {
              if (!deleteTarget) return;
              deleteMutation.mutate(deleteTarget.id);
            },
          },
        ]}
      />

      <Dialog
        isOpen={bulkDeleteOpen}
        onClose={() => setBulkDeleteOpen(false)}
        title="내역 일괄 삭제"
        description={`선택한 ${selected.size.toLocaleString()}건의 내역을 삭제할까요? 삭제 후에도 감사로그에는 남아요.`}
        actions={[
          { label: "취소", onClick: () => setBulkDeleteOpen(false) },
          {
            label: `${selected.size.toLocaleString()}건 삭제`,
            variant: "danger",
            isLoading: bulkDeleteMutation.isPending,
            onClick: () => bulkDeleteMutation.mutate([...selected.keys()]),
          },
        ]}
      />
    </PageContainer>
  );
}
