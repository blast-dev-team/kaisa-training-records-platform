import { toUserMessage } from "@/src/shared/lib/friendly-error";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "react-toastify";
import type { ColumnDef } from "@tanstack/react-table";
import { AppTable } from "@/src/shared/ui/app-table";
import { Button } from "@/src/shared/ui/button";
import { Dialog } from "@/src/shared/ui/dialog";
import { FilterBar, FilterRow } from "@/src/shared/ui/filter-bar";
import { DateField } from "@/src/shared/ui/date-picker/date-field";
import { adjustDateRange } from "@/src/shared/utils/date-range";
import { SearchInput } from "@/src/shared/ui/search-input";
import { Label } from "@/src/shared/ui/label";
import { PageContainer } from "@/src/shared/ui/page-container";
import { PageHead } from "@/src/shared/ui/page-head";
import { Pill, statusTone } from "@/src/shared/ui/pill";
import { Select } from "@/src/shared/ui/select";
import { Textarea } from "@/src/shared/ui/textarea";
import { formatDateTime, toYMD } from "@/src/shared/utils/format";
import {
  certificateQueries,
  CERTIFICATE_STATUS_LABELS,
  ISSUE_SOURCE_LABELS,
  isReissueReplaced,
  type Certificate,
} from "@/src/entities/certificate";
import { paymentOrderQueries, postRefundPaymentOrder } from "@/src/entities/payment";
import { formatWon } from "@/src/shared/utils/format";

export function CertificateListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const status = searchParams.get("status") ?? "";
  const download = searchParams.get("download") ?? "";
  const q = searchParams.get("q") ?? "";
  const from = searchParams.get("from") ?? "";
  const to = searchParams.get("to") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const limit = Math.max(1, Number(searchParams.get("limit") ?? 10) || 10);

  const [searchInput, setSearchInput] = useState(q);

  const [refundTarget, setRefundTarget] = useState<Certificate | null>(null);
  const [refundReason, setRefundReason] = useState("");

  const queryClient = useQueryClient();
  const { data, error: listError, refetch: refetchList } = useQuery(
    certificateQueries.list({
      status,
      download: download || undefined,
      search: q || undefined,
      dateFrom: from || undefined,
      dateTo: to || undefined,
      page,
      limit,
    }),
  );

  // 결제 환불 — 서버가 PG 취소에 성공한 뒤에만 그 결제의 확인서(묶음 전체)를 폐기한다.
  // 예전엔 폐기를 먼저 따로 불러, PG 환불이 실패하면 확인서만 폐기되고 돈은 그대로였다
  const refundMutation = useMutation({
    mutationFn: () =>
      postRefundPaymentOrder(refundTarget!.paymentOrderId!, refundReason.trim()),
    onSuccess: (order) => {
      toast.success(`확인서를 폐기하고 결제를 환불했어요 — ${formatWon(order.amountKrw)}`);
      setRefundTarget(null);
      setRefundReason("");
      queryClient.invalidateQueries({ queryKey: certificateQueries.all() });
      queryClient.invalidateQueries({ queryKey: paymentOrderQueries.all() });
    },
    onError: (e: Error) => {
      toast.error(toUserMessage(e));
      queryClient.invalidateQueries({ queryKey: certificateQueries.all() });
      queryClient.invalidateQueries({ queryKey: paymentOrderQueries.all() });
    },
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

  const columns = useMemo<ColumnDef<Certificate, unknown>[]>(
    () => [
      {
        accessorKey: "certificateNo",
        header: "증명서번호",
        meta: { width: 150 },
        cell: ({ row }) => (
          <span className="font-mono text-12 font-medium text-ink">
            {row.original.certificateNo}
          </span>
        ),
      },
      {
        accessorKey: "issuedName",
        header: "성명",
        meta: { width: 100 },
      },
      {
        accessorKey: "issueSource",
        header: "출처",
        meta: { width: 80 },
        cell: ({ row }) => {
          // 어드민 발급은 회원 유효본과 무관한 독립 문서 — 폐기 전환도 서로 무관
          if (row.original.issueSource === "admin") {
            return <Pill tone="info">{ISSUE_SOURCE_LABELS.admin}</Pill>;
          }
          return (
            <span className="text-ink-3">{ISSUE_SOURCE_LABELS.member}</span>
          );
        },
      },
      {
        accessorKey: "courseName",
        header: "과정",
        meta: { width: 260 },
        cell: ({ row }) => {
          const { courseName, memberCount } = row.original;
          return (
            <span
              className="text-ink"
              title={
                memberCount > 1
                  ? `${courseName} 외 ${memberCount - 1}건`
                  : courseName
              }
            >
              {memberCount > 1 ? `${courseName} 외 ${memberCount - 1}건` : courseName}
            </span>
          );
        },
      },
      {
        accessorKey: "institutionName",
        header: "기관",
        meta: { width: 150 },
        cell: ({ row }) => row.original.institutionName ?? "—",
      },
      {
        id: "hours",
        header: "시수",
        meta: { width: 90, align: "right" },
        cell: ({ row }) => row.original.completedHours ?? row.original.totalHours ?? "—",
      },
      {
        id: "trainingPeriod",
        header: "교육기간",
        meta: { width: 180 },
        cell: ({ row }) => {
          const s = toYMD(row.original.trainingStartedAt);
          const e = toYMD(row.original.trainingEndedAt);
          if (!s && !e) return "—";
          return `${s ?? "?"} ~ ${e ?? "?"}`;
        },
      },
      {
        accessorKey: "issuedAt",
        header: "발급일시",
        meta: { width: 150 },
        cell: ({ row }) => (row.original.issuedAt ? formatDateTime(row.original.issuedAt) : "—"),
      },
      {
        accessorKey: "status",
        header: "상태",
        meta: { width: 100 },
        cell: ({ row }) => {
          // revoked 는 환불과 재발급 대체를 포괄 — 재발급 대체는 환불로 읽히면 안 된다
          const reissue = isReissueReplaced(row.original);
          return (
            <Pill tone={reissue ? "default" : statusTone(row.original.status)}>
              {reissue
                ? CERTIFICATE_STATUS_LABELS.superseded
                : CERTIFICATE_STATUS_LABELS[row.original.status]}
            </Pill>
          );
        },
      },
      {
        // 결제 1회 = 다운로드 1회 — 회원이 PDF 를 받았는지(문의 대응용). 어드민 발급은 저장 즉시 받는다
        id: "download",
        header: "다운로드",
        meta: { width: 150 },
        cell: ({ row }) => {
          const c = row.original;
          if (c.issueSource !== "member" || c.status !== "issued") return "—";
          if (!c.downloadedAt) return <Pill tone="warn">다운로드 대기</Pill>;
          return (
            <span className="flex flex-col leading-tight">
              <Pill tone="ok">다운로드 완료</Pill>
              <span className="mt-1 text-12 text-ink-3">
                {formatDateTime(c.downloadedAt)}
                {c.downloadCount > 1 && ` · ${c.downloadCount}회`}
              </span>
            </span>
          );
        },
      },
    ],
    [],
  );

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;

  return (
    <PageContainer>
      <PageHead title="확인서 발급 내역" subtitle={`총 ${total.toLocaleString()}건`} />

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
              placeholder="확인서 번호 · 성명(전체) · 과정명"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onClear={() => updateParams({ q: null })}
            />
            <Button type="submit" variant="secondary" size="sm">
              검색
            </Button>
          </form>
        </FilterRow>
        <FilterRow label="기간">
          <div className="flex items-center gap-1.5">
            <DateField
              ariaLabel="시작일"
              className="w-36"
              value={from}
              onChange={(v) => {
                const r = adjustDateRange({ from, to }, "from", v);
                updateParams({ from: r.from || null, to: r.to || null });
              }}
              maxDate={to || undefined}
            />
            <span className="text-ink-3">~</span>
            <DateField
              ariaLabel="종료일"
              className="w-36"
              value={to}
              onChange={(v) => {
                const r = adjustDateRange({ from, to }, "to", v);
                updateParams({ from: r.from || null, to: r.to || null });
              }}
              minDate={from || undefined}
            />
          </div>
        </FilterRow>
        <FilterRow label="필터">
          <Select
            className="w-36"
            value={status}
            onChange={(e) => updateParams({ status: e.target.value || null })}
          >
            <option value="">상태 전체</option>
            {Object.entries(CERTIFICATE_STATUS_LABELS)
              // 재발급 폐지 — superseded 는 구데이터 표시용으로만 남기고 필터에서는 뺀다
              .filter(([value]) => value !== "superseded")
              .map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
          </Select>
          <Select
            className="w-36"
            value={download}
            onChange={(e) => updateParams({ download: e.target.value || null })}
          >
            <option value="">다운로드 전체</option>
            <option value="pending">다운로드 대기</option>
            <option value="done">다운로드 완료</option>
          </Select>
        </FilterRow>
      </FilterBar>

      <AppTable
        columns={columns}
        data={items}
        isLoading={!data && !listError}
        error={listError}
        onRetry={() => void refetchList()}
        emptyMessage="발급 내역이 없어요"
        page={page}
        totalPages={totalPages}
        onPageChange={(p) => updateParams({ page: String(p) }, false)}
        limit={limit}
        onLimitChange={(n) => updateParams({ limit: String(n) })}
        paginationInfo={`총 ${total.toLocaleString()}건 · ${page}/${totalPages}페이지`}
        columnDividers
      />

      <Dialog
        isOpen={refundTarget !== null}
        onClose={() => {
          setRefundTarget(null);
          setRefundReason("");
        }}
        title="결제 환불"
        description={
          refundTarget
            ? `'${refundTarget.certificateNo}' 확인서의 결제를 전액 환불해요. 같은 결제로 함께 발급된 확인서도 모두 폐기돼요.`
            : undefined
        }
        actions={[
          {
            label: "취소",
            onClick: () => {
              setRefundTarget(null);
              setRefundReason("");
            },
          },
          {
            label: "폐기 후 환불",
            variant: "danger",
            isLoading: refundMutation.isPending,
            isDisabled: !refundReason.trim(),
            onClick: () => refundMutation.mutate(),
          },
        ]}
      >
        <div className="space-y-1.5 pt-1">
          <Label>환불 사유 <span className="text-danger">*</span></Label>
          <Textarea
            rows={3}
            placeholder="예: 발급 정보 오류 — 정정 후 재발급 예정"
            value={refundReason}
            onChange={(e) => setRefundReason(e.target.value)}
          />
        </div>
      </Dialog>
    </PageContainer>
  );
}
