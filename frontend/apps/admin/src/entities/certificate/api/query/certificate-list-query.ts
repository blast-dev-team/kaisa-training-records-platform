export interface CertificateListQuery {
  traineeId?: string
  status?: string
  /** 다운로드 상태 — pending(결제됐지만 미수령) | done */
  download?: string
  search?: string
  dateFrom?: string
  dateTo?: string
  page?: number
  limit?: number
}
