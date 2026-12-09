from fastapi import APIRouter, Request

from app.core.config import settings
from app.core.dependencies import get_client_ip
from app.core.kst import ensure_kst, now_kst

router = APIRouter(tags=["health"])


@router.get("/health")
async def health_check():
    return {"status": "ok"}


@router.get("/access-gate")
async def access_gate(request: Request):
    """web 차단 화면 통과 여부 — 요청 IP 가 ACCESS_GATE_ALLOWED_IPS 에 있으면 true.

    ACCESS_GATE_OPEN_AT 이 지나면 IP 와 무관하게 true (예약 공개).
    화면 노출만 가르는 값이다(API 권한과 무관). IP 는 nginx 가 덮어쓴 X-Real-IP 기준.
    """
    open_at = settings.ACCESS_GATE_OPEN_AT
    if open_at is not None and now_kst() >= ensure_kst(open_at):
        return {"allowed": True}
    return {"allowed": get_client_ip(request) in settings.access_gate_allowed_ips}
