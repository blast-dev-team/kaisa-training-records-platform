from fastapi import APIRouter, Request

from app.core.config import settings
from app.core.dependencies import get_client_ip

router = APIRouter(tags=["health"])


@router.get("/health")
async def health_check():
    return {"status": "ok"}


@router.get("/access-gate")
async def access_gate(request: Request):
    """web 차단 화면 통과 여부 — 요청 IP 가 ACCESS_GATE_ALLOWED_IPS 에 있으면 true.

    화면 노출만 가르는 값이다(API 권한과 무관). IP 는 nginx 가 덮어쓴 X-Real-IP 기준.
    """
    return {"allowed": get_client_ip(request) in settings.access_gate_allowed_ips}
