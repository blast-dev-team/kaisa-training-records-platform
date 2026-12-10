/**
 * 회원 프로필 조회 — 사이드바의 회원등급·연간 회원 만료일 표시용.
 * 교육생 미연결·슈퍼 계정 등 프로필이 없으면 null (등급 줄을 숨긴다).
 */

const API_BASE = import.meta.env.VITE_API_URL ?? "";

export interface MemberProfile {
  name: string;
  grade_name: string | null;
  /** general · lifetime · annual */
  grade_code: string | null;
  /** 연간 회원 만료일 (YYYY-MM-DD) — 만료일 당일까지 유효 */
  grade_expires_at: string | null;
  review_status: string;
}

export async function getProfile(): Promise<MemberProfile | null> {
  const response = await fetch(`${API_BASE}/api/me/profile`, {
    credentials: "include",
  });
  if (!response.ok) return null;
  return response.json();
}
