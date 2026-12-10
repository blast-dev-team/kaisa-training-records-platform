import { Checkbox } from "@/src/shared/ui";
import { cn } from "@/src/shared/utils/cn";

import type { TrainingHistoryItem } from "../api/get-training-history-list";

export interface TrainingHistoryTableProps {
  items: TrainingHistoryItem[];
  /** 선택된 행 id 목록 — 페이지跨 유지되는 전역 선택 */
  selectedIds: string[];
  /** 행 체크 가능 여부 — 발급 불가·선택 카테고리 불일치 행은 체크박스가 잠긴다 */
  isRowCheckable: (item: TrainingHistoryItem) => boolean;
  /** 행 체크박스 토글 */
  onToggleRow: (item: TrainingHistoryItem) => void;
  /** 헤더 체크박스 — 체크 가능한 행 전체 선택·해제 */
  onToggleAll: () => void;
  /**
   * 결제했지만 아직 받지 않은 이력 → 그 발급건(묶음)의 이력 id 목록.
   * 이 행은 '발급 완료' 대신 '다운로드 대기 · 다운로드'를 보여 재결제 없이 받게 한다
   */
  pendingDownloadByRecord?: Map<string, string[]>;
  onDownload?: (recordIds: string[]) => void;
}

/** 표 헤더·본문 공용 열 폭 — Figma node 25:2458 에 구분 열 추가 */
const COLUMNS = [
  "w-[40px] shrink-0", // 선택 (체크박스)
  "w-[100px] shrink-0", // 수강 시작일
  "w-[100px] shrink-0", // 수강 종료일
  "min-w-px flex-1", // 교육명
  "w-[150px] shrink-0", // 교육 기관
  "w-[70px] shrink-0 text-center", // 구분
  "w-[100px] shrink-0 text-center", // 교육 이수시간
] as const;

const HEADER_LABELS = [
  "",
  "수강 시작일",
  "수강 종료일",
  "교육명",
  "교육 기관",
  "구분",
  "교육 이수시간",
] as const;

const CELL_BASE = "text-14 leading-normal";
const CELL_TEXT = "text-gray-700";
const CELL_DIMMED = "text-gray-400";

function formatYMD(ymd: string): string {
  // 기간 미기재 이력 — 빈 칸 대신 '-'
  return ymd ? ymd.replace(/-/g, ".") : "-";
}

/**
 * 교육이력 표 — Figma node 25:2458 기반.
 *
 * 행 단위 발급 버튼 대신 체크박스로 발급 대상을 고르고, 상단 툴바의
 * 발급 버튼으로 일괄 신청한다. 3년 초과 등 발급 불가 행과 선택 카테고리가
 * 다른 행(발급 vs 수료증 혼합 방지)은 체크박스가 잠긴다.
 */
export function TrainingHistoryTable({
  items,
  selectedIds,
  isRowCheckable,
  onToggleRow,
  onToggleAll,
  pendingDownloadByRecord,
  onDownload,
}: TrainingHistoryTableProps) {
  const checkableIds = items.filter((item) => isRowCheckable(item)).map((item) => item.id);
  const allSelected =
    checkableIds.length > 0 && checkableIds.every((id) => selectedIds.includes(id));

  return (
    /* 좁은 화면에서는 표를 가로로 쓸어넘긴다 — 열 폭은 Figma 고정값 유지 (node 125:8531 w-1000) */
    <div className="w-full overflow-x-auto rounded-xl border border-solid border-gray-200">
      <div className="flex min-w-[1070px] flex-col">
      {/* 헤더 전체선택 — 체크 가능한 행만 토글 대상 */}
      <div className="flex w-full items-center border-b border-solid border-gray-200 bg-gray-100 px-4 py-3">
        <div className={cn("flex items-center", COLUMNS[0])}>
          <Checkbox
            size="s"
            aria-label="전체 선택"
            checked={allSelected}
            disabled={checkableIds.length === 0}
            onChange={() => onToggleAll()}
          />
        </div>
        {HEADER_LABELS.slice(1).map((label, index) => (
          <p
            key={label}
            className={cn(
              "font-sans text-14 font-semibold leading-normal text-gray-800",
              COLUMNS[index + 1],
            )}
          >
            {label}
          </p>
        ))}
      </div>

      {/* 본문 행 */}
      {items.map((item) => {
        const isDimmed = item.certificateStatus === "unavailable";
        const textColor = isDimmed ? CELL_DIMMED : CELL_TEXT;
        const isSelected = selectedIds.includes(item.id);
        const isCheckable = isRowCheckable(item);

        return (
          <div
            key={item.id}
            title={
              !isCheckable && (!item.startedOn || !item.endedOn)
                ? "수강 기간이 없는 교육은 발급할 수 없어요"
                : undefined
            }
            onClick={() => {
              if (isCheckable) onToggleRow(item);
            }}
            className={cn(
              "flex w-full items-center border-b border-solid border-gray-200 bg-white p-4 last:border-b-0",
              isCheckable ? "cursor-pointer" : "cursor-default",
            )}
          >
            {/* 체크박스 클릭은 자체 onChange에서 처리 — 행 onClick과 이중 토글 방지 */}
            <div
              className={cn("flex items-center", COLUMNS[0])}
              onClick={(event) => event.stopPropagation()}
            >
              <Checkbox
                size="s"
                aria-label={`${item.courseName} 선택`}
                checked={isSelected}
                disabled={!isCheckable}
                onChange={() => onToggleRow(item)}
              />
            </div>

            <p className={cn(CELL_BASE, COLUMNS[1], textColor)}>{formatYMD(item.startedOn)}</p>
            <p className={cn(CELL_BASE, COLUMNS[2], textColor)}>{formatYMD(item.endedOn)}</p>
            <div className={cn("flex flex-col gap-1", COLUMNS[3])}>
              <p
                className={cn(CELL_BASE, "font-semibold", isDimmed ? CELL_DIMMED : "text-gray-900")}
              >
                {item.courseName}
              </p>
              {/* 다운로드 대기 — 결제 1회 = 다운로드 1회. 받지 않은 건은 재결제 없이 여기서 받는다 */}
              {pendingDownloadByRecord?.has(item.id) ? (
                <p className="flex items-center gap-2 text-12 leading-normal whitespace-nowrap">
                  <span className="text-primary-700">다운로드 대기</span>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDownload?.(pendingDownloadByRecord.get(item.id) ?? [item.id]);
                    }}
                    className="cursor-pointer font-semibold text-gray-900 underline"
                  >
                    다운로드
                  </button>
                </p>
              ) : /* 기발급 표기 — 교육명 아래 보조 표기. 재발급과 무관하게 다시 발급 가능 */
              item.lastIssuedAt !== undefined && (
                <p className="text-12 leading-normal whitespace-nowrap text-gray-400">
                  발급 완료
                </p>
              )}
            </div>
            <p className={cn(CELL_BASE, COLUMNS[4], textColor)}>{item.organizer}</p>
            <p className={cn(CELL_BASE, COLUMNS[5], textColor)}>
              {item.institutionType === "internal" ? "사내" : "외부"}
            </p>
            <p className={cn(CELL_BASE, COLUMNS[6], textColor)}>{item.hours}시간</p>
          </div>
        );
      })}
      </div>
    </div>
  );
}
