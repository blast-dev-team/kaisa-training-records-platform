import { apiClient } from '@/src/shared/api'

export interface InquiryBulkAnswerResult {
  updated: number
  /** 이미 답변완료였던 건 — 기존 답변을 덮어쓰지 않고 건너뛴다 */
  skipped: number
}

/** 선택 문의 일괄 답변완료 — answer 를 비우면 상태만 바꾼다 */
export const postInquiryAnswerBulk = async (
  inquiryIds: string[],
  answer: string,
): Promise<InquiryBulkAnswerResult> => {
  const { data } = await apiClient.post<InquiryBulkAnswerResult>('/inquiries/answer-bulk', {
    inquiry_ids: inquiryIds,
    answer: answer.trim() || null,
  })
  return data
}
