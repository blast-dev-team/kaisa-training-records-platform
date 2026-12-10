import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "react-toastify";
import {
  forwardShiftClickToCheckbox,
  useShiftRangeSelect,
} from "@/src/shared/hooks/use-shift-range-select";
import { toUserMessage } from "@/src/shared/lib/friendly-error";
import { AppTable } from "@/src/shared/ui/app-table";
import { Button } from "@/src/shared/ui/button";
import { DateField } from "@/src/shared/ui/date-picker/date-field";
import { Dialog } from "@/src/shared/ui/dialog";
import { Textarea } from "@/src/shared/ui/textarea";
import { FilterBar, FilterRow } from "@/src/shared/ui/filter-bar";
import { PageContainer } from "@/src/shared/ui/page-container";
import { PageHead } from "@/src/shared/ui/page-head";
import { Pill } from "@/src/shared/ui/pill";
import { SearchInput } from "@/src/shared/ui/search-input";
import { Select } from "@/src/shared/ui/select";
import { adjustDateRange } from "@/src/shared/utils/date-range";
import { formatDateTime } from "@/src/shared/utils/format";
import {
  INQUIRY_CATEGORY_LABELS,
  INQUIRY_STATUS_LABELS,
  inquiryCategoryLabel,
  inquiryQueries,
  postInquiryAnswerBulk,
  type InquiryListItem,
} from "@/src/entities/inquiry";
import { InquiryDetailDialog } from "./inquiry-detail-dialog";

/**
 * 문의함 — 운영 > 문의함.
 * 상태 기본값은 미해결(URL `status` 없음). 전체는 `status=all`, 답변완료는 `status=answered`.
 */
export function InquiryListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const statusParam = searchParams.get("status") ?? "";
  const status = statusParam === "all" ? "" : statusParam === "answered" ? "answered" : "open";
  const category = searchParams.get("category") ?? "";
  const author = searchParams.get("author") ?? "";
  const from = searchParams.get("from") ?? "";
  const to = searchParams.get("to") ?? "";
  const q = searchParams.get("q") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const limit = Math.max(1, Number(searchParams.get("limit") ?? 20) || 20);

  const [searchInput, setSearchInput] = useState(q);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 일괄 답변완료 대상 — 체크박스 선택. 페이지를 넘겨도 유지된다 */
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkAnswer, setBulkAnswer] = useState("");

  const queryClient = useQueryClient();
  const bulkMutation = useMutation({
    mutationFn: () => postInquiryAnswerBulk([...checkedIds], bulkAnswer),
    onSuccess: ({ updated, skipped }) => {
      toast.success(
        skipped > 0
          ? `${updated}건을 답변완료로 처리했어요 (이미 답변완료 ${skipped}건 제외)`
          : `${updated}건을 답변완료로 처리했어요`,
      );
      setCheckedIds(new Set());
      setBulkOpen(false);
      setBulkAnswer("");
      // 목록·상세·사이드바 미해결 뱃지 모두 갱신
      void queryClient.invalidateQueries({ queryKey: inquiryQueries.all() });
    },
    onError: (e: Error) => toast.error(toUserMessage(e)),
  });

  const { data, error: listError, refetch: refetchList } = useQuery(
    inquiryQueries.list({
      status: status || undefined,
      category: category || undefined,
      authorType: author || undefined,
      search: q || undefined,
      dateFrom: from || undefined,
      dateTo: to || undefined,
      page,
      limit,
    }),
  );

  const updateParams = (patch: Record<string, string | null>, resetPage = true) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    if (resetPage) next.delete("page");
    setSearchParams(next, { replace: false });
  };

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  const allPageChecked = items.length > 0 && items.every((i) => checkedIds.has(i.id));
  const somePageChecked = items.some((i) => checkedIds.has(i.id));
  const checkedCount = checkedIds.size;

  const { pick: pickRange } = useShiftRangeSelect({
    items,
    getKey: (i: InquiryListItem) => i.id,
  });
  /**
   * 이번 클릭의 Shift 여부 — 체크박스 onChange 에는 shiftKey 가 없어 셀(label) 캡처 단계에서 읽어 둔다.
   * 여백 클릭을 체크박스로 넘길 때 생기는 두 번째 클릭(Shift 없음)이 덮어쓰지 않게 OR 로 모으고,
   * 토글이 끝나면 비운다
   */
  const shiftClickRef = useRef(false);
  /** 누른 행(Shift 면 기준 행부터 범위)을 누른 행의 새 상태로 맞춘다 */
  const toggleRow = (item: InquiryListItem) => {
    const targets = pickRange(item, shiftClickRef.current);
    shiftClickRef.current = false;
    setCheckedIds((prev) => {
      const next = new Set(prev);
      const on = !prev.has(item.id);
      for (const target of targets) {
        if (on) next.add(target.id);
        else next.delete(target.id);
      }
      return next;
    });
  };
  const toggleAllPage = (checked: boolean) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const i of items) {
        if (checked) next.add(i.id);
        else next.delete(i.id);
      }
      return next;
    });
  };

  const columns = useMemo<ColumnDef<InquiryListItem, unknown>[]>(
    () => [
      {
        // 행 클릭은 상세 열기 — 선택은 체크박스로만 한다
        id: "select",
        header: () => (
          <input
            type="checkbox"
            className="size-4 accent-[--color-accent] cursor-pointer"
            checked={allPageChecked}
            ref={(el) => {
              if (el) el.indeterminate = !allPageChecked && somePageChecked;
            }}
            onChange={(e) => toggleAllPage(e.target.checked)}
            aria-label="전체 선택"
          />
        ),
        meta: { width: 44 },
        // 셀 전체(패딩 포함)를 체크 영역으로 — 체크박스 옆을 눌러도 상세 모달이 열리지 않게.
        // -mx-4 -my-3 = 표 기본 셀 패딩(px-4 py-3)만큼 넓힌다
        cell: ({ row }) => (
          <label
            className="-mx-4 -my-3 flex cursor-pointer items-center px-4 py-3"
            onClickCapture={(e) => {
              shiftClickRef.current = shiftClickRef.current || e.shiftKey;
            }}
            onClick={(e) => {
              e.stopPropagation();
              forwardShiftClickToCheckbox(e);
            }}
          >
            <input
              type="checkbox"
              className="size-4 accent-[--color-accent] cursor-pointer"
              checked={checkedIds.has(row.original.id)}
              onChange={() => toggleRow(row.original)}
              aria-label={`${row.original.title} 선택`}
            />
          </label>
        ),
      },
      {
        accessorKey: "createdAt",
        header: "접수일시",
        meta: { width: 150 },
        cell: ({ row }) => formatDateTime(row.original.createdAt),
      },
      {
        accessorKey: "category",
        header: "유형",
        meta: { width: 150 },
        cell: ({ row }) => inquiryCategoryLabel(row.original.category),
      },
      {
        accessorKey: "title",
        header: "제목",
        meta: { width: 280 },
        cell: ({ row }) => (
          <span className="font-medium text-ink" title={row.original.title}>
            {row.original.title}
          </span>
        ),
      },
      {
        accessorKey: "authorName",
        header: "문의자",
        meta: { width: 150 },
        cell: ({ row }) => (
          <span className="flex items-center gap-1.5">
            {row.original.authorName}
            <Pill tone={row.original.isMember ? "accent" : "default"}>
              {row.original.isMember ? "회원" : "비회원"}
            </Pill>
          </span>
        ),
      },
      {
        accessorKey: "status",
        header: "상태",
        meta: { width: 100 },
        cell: ({ row }) => (
          <Pill tone={row.original.status === "answered" ? "ok" : "warn"}>
            {INQUIRY_STATUS_LABELS[row.original.status]}
          </Pill>
        ),
      },
      {
        accessorKey: "answeredAt",
        header: "답변",
        meta: { width: 170 },
        cell: ({ row }) =>
          row.original.answeredAt
            ? `${row.original.answeredByName ?? "-"} · ${formatDateTime(row.original.answeredAt)}`
            : "—",
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 토글 함수는 매 렌더 새로 만들어도 동작이 같다
    [items, checkedIds],
  );

  return (
    <PageContainer>
      <PageHead
        title="문의함"
        subtitle="감리원(회원·비회원)이 남긴 문의에 답변해요"
        actions={
          <Button disabled={checkedCount === 0} onClick={() => setBulkOpen(true)}>
            {checkedCount > 0 ? `선택 ${checkedCount}건 답변완료` : "선택 답변완료"}
          </Button>
        }
      />

      <FilterBar>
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
              placeholder="제목 · 문의자 성명(전체)"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onClear={() => {
                setSearchInput("");
                updateParams({ q: null });
              }}
            />
            <Button type="submit" variant="secondary" size="sm">
              검색
            </Button>
          </form>
        </FilterRow>
        <FilterRow label="필터">
          <Select
            className="w-32"
            value={statusParam === "all" || statusParam === "answered" ? statusParam : ""}
            onChange={(e) => updateParams({ status: e.target.value || null })}
          >
            <option value="">{INQUIRY_STATUS_LABELS.open}</option>
            <option value="answered">{INQUIRY_STATUS_LABELS.answered}</option>
            <option value="all">전체 상태</option>
          </Select>
          <Select
            className="w-44"
            value={category}
            onChange={(e) => updateParams({ category: e.target.value || null })}
          >
            <option value="">전체 유형</option>
            {Object.entries(INQUIRY_CATEGORY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          <Select
            className="w-32"
            value={author}
            onChange={(e) => updateParams({ author: e.target.value || null })}
          >
            <option value="">회원·비회원</option>
            <option value="member">회원</option>
            <option value="guest">비회원</option>
          </Select>
        </FilterRow>
        <FilterRow label="접수 기간">
          <div className="flex items-center gap-2">
            <DateField
              ariaLabel="접수 시작일"
              className="w-36"
              value={from}
              onChange={(v) => {
                const r = adjustDateRange({ from, to }, "from", v);
                updateParams({ from: r.from || null, to: r.to || null });
              }}
            />
            <span className="text-ink-3">~</span>
            <DateField
              ariaLabel="접수 종료일"
              className="w-36"
              value={to}
              onChange={(v) => {
                const r = adjustDateRange({ from, to }, "to", v);
                updateParams({ from: r.from || null, to: r.to || null });
              }}
            />
          </div>
        </FilterRow>
      </FilterBar>

      <AppTable
        columns={columns}
        data={items}
        isLoading={!data && !listError}
        error={listError}
        onRetry={() => void refetchList()}
        emptyMessage={
          status === "open" && !q && !category && !author && !from && !to
            ? "미해결 문의가 없어요"
            : "조건에 맞는 문의가 없어요. 필터를 바꿔볼까요?"
        }
        onRowClick={(row) => setSelectedId(row.id)}
        page={page}
        totalPages={totalPages}
        onPageChange={(p) => updateParams({ page: String(p) }, false)}
        limit={limit}
        onLimitChange={(n) => updateParams({ limit: String(n) })}
        paginationInfo={`총 ${total.toLocaleString()}건 · ${page}/${totalPages}페이지`}
        columnDividers
      />

      <InquiryDetailDialog inquiryId={selectedId} onClose={() => setSelectedId(null)} />
      <Dialog
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        title="선택 문의 답변완료"
        description={`선택한 ${checkedCount.toLocaleString()}건을 답변완료로 바꿔요. 이미 답변완료인 건은 기존 답변을 유지하고 건너뛰어요.`}
        actions={[
          { label: "취소", variant: "secondary", onClick: () => setBulkOpen(false) },
          {
            label: bulkAnswer.trim() ? "답변 등록 · 완료 처리" : "상태만 완료 처리",
            variant: "primary",
            isLoading: bulkMutation.isPending,
            onClick: () => bulkMutation.mutate(),
          },
        ]}
      >
        <div className="flex flex-col gap-2">
          <Textarea
            rows={5}
            maxLength={5000}
            placeholder="공통 답변 (선택) — 비워 두면 답변 없이 상태만 완료로 바꿔요"
            value={bulkAnswer}
            onChange={(e) => setBulkAnswer(e.target.value)}
          />
          <p className="text-12 text-ink-3">
            입력하면 선택한 문의 모두에 같은 답변이 등록되고, 회원은 web 문의 내역에서 이 답변을 봐요.
          </p>
        </div>
      </Dialog>
    </PageContainer>
  );
}
