/**
 * 차단 화면 통과 여부 — 서버가 요청 IP 를 허용 목록과 대조한다.
 *
 * 실패(네트워크·5xx)는 차단으로 본다(fail-closed): 막아 둔 사이트가
 * 서버 장애 때문에 열려 버리면 안 된다.
 */

const API_BASE = import.meta.env.VITE_API_URL ?? "";

export async function getAccessGate(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/api/access-gate`);
    if (!response.ok) return false;
    const data: { allowed?: boolean } = await response.json();
    return data.allowed === true;
  } catch (error: unknown) {
    console.error("access-gate check failed", error);
    return false;
  }
}
