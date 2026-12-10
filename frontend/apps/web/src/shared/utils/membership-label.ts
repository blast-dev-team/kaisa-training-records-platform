import type { MemberProfile } from "@/src/shared/api/get-profile";

export interface MembershipLabel {
  /** 예: "연간 회원" */
  grade: string;
  /** 연간 회원만 — 예: "2027. 03. 31. 만료" */
  expires?: string;
}

/** 프로필 → 사이드바 표기. 등급 판별 전(grade_name 없음)이면 null */
export function getMembershipLabel(
  profile: MemberProfile | null | undefined,
): MembershipLabel | null {
  if (!profile?.grade_name) return null;
  const [y, m, d] = profile.grade_expires_at?.split("-") ?? [];
  return {
    grade: `${profile.grade_name} 회원`,
    expires:
      profile.grade_code === "annual" && y && m && d ? `${y}. ${m}. ${d}. 만료` : undefined,
  };
}
