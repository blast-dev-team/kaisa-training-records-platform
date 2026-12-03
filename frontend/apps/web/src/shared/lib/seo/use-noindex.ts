import { useEffect } from "react";

/**
 * 로그인 후 화면을 검색 색인에서 뺀다 — 마운트 동안 robots 메타를 noindex 로 바꾸고 떠나면 되돌린다.
 * robots.txt 에 Disallow 로 경로를 나열하면 내부 경로 목록이 그대로 공개돼
 * 웹 취약점 진단(2026-12, 정보 누출)에서 지적됐다. 그래서 경로를 숨기고 메타로 막는다.
 */
export function useNoIndex() {
  useEffect(() => {
    const tag = document.head.querySelector('meta[name="robots"]');
    if (!tag) return;
    const prev = tag.getAttribute("content");
    tag.setAttribute("content", "noindex, nofollow");
    return () => {
      if (prev !== null) tag.setAttribute("content", prev);
    };
  }, []);
}
