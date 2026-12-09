import json
import logging
import os
from datetime import datetime

from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)


def _load_aws_secrets_into_env() -> None:
    """AWS_SECRETS_NAME이 설정된 경우에만 Secrets Manager 값을 os.environ으로 주입.

    - AWS_SECRETS_NAME 미설정 시 no-op (.env 파일만 사용)
    - 시크릿은 JSON 평면 구조여야 함 ({"DATABASE_URL": "...", ...} 형태)
    - 이미 설정된 환경변수는 덮어쓰지 않음 → 배포에서 개별 override 가능
    """
    secret_name = os.getenv("AWS_SECRETS_NAME")
    if not secret_name:
        return

    region = os.getenv("AWS_REGION", "ap-northeast-2")

    import boto3  # 로컬 부팅 시 import 비용 회피

    client = boto3.client("secretsmanager", region_name=region)
    response = client.get_secret_value(SecretId=secret_name)
    payload = json.loads(response["SecretString"])

    for key, value in payload.items():
        os.environ.setdefault(key, str(value))

    logger.info(
        "Loaded %d entries from AWS Secrets Manager (%s)", len(payload), secret_name
    )


_load_aws_secrets_into_env()


# env_file 을 환경에 따라 선택 — 로컬은 커밋된 .env.example 을 기본으로 쓰고 (cp 불필요),
# 개인 override 가 필요하면 .env 에 같은 키를 넣으면 이긴다 (나중 파일이 우선).
# 배포(staging/production)는 compose `environment` 로 ENVIRONMENT 가 os.environ 에
# 들어오므로 .env 만 본다 (컨테이너에 파일이 없으면 무시되고 Secrets Manager/os.environ 이 값을 채운다).
_ENV_FILE = (
    (".env.example", ".env") if os.getenv("ENVIRONMENT", "local") == "local" else ".env"
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=_ENV_FILE,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "Kaisa API"
    DEBUG: bool = False

    # 배포 환경 (local | staging | production) — Sentry environment 태그 등으로 사용
    ENVIRONMENT: str = "local"

    DATABASE_URL: str = "postgresql+asyncpg://kaisa:kaisa@localhost:5432/kaisa"

    # AWS Secrets Manager (staging/production에서 secret 이름 override)
    AWS_SECRETS_NAME: str = ""
    AWS_REGION: str = "ap-northeast-2"

    # CORS 허용 프론트엔드 주소
    FRONTEND_URL: str = "http://localhost:3000"
    # 추가 CORS 오리진 — 쉼표 구분. 비면 FRONTEND_URL 단일 허용
    CORS_ORIGINS: str = ""

    # web 차단 화면(유지보수) 통과 IP — 쉼표 구분. 비면 전원 차단 화면.
    # 외부 웹 취약점 진단처럼 일반 공개 전 특정 IP 에만 사이트를 열 때 쓴다.
    ACCESS_GATE_ALLOWED_IPS: str = ""
    # 이 시각부터 전원에게 실화면 (ISO8601, 예: 2026-12-10T09:00:00+09:00). 비면 미사용.
    # 공개 시점을 미리 걸어 두면 정각에 배포·재시작 없이 열린다. 오프셋 없으면 KST 로 본다.
    ACCESS_GATE_OPEN_AT: datetime | None = None

    # 세션 (DB 세션 테이블 + httponly 쿠키 — opaque 랜덤 토큰, 서명키 없음)
    SESSION_COOKIE_NAME: str = "kaisa_session"
    # 관리자 세션 쿠키 — web(개인회원)과 같은 브라우저에서 동시 로그인하려면
    # 같은 api 호스트에 쿠키 두 개가 공존해야 하므로 이름을 분리한다
    ADMIN_SESSION_COOKIE_NAME: str = "kaisa_admin_session"
    SESSION_TTL_HOURS: int = 24
    # 개인회원(PASS 본인인증) 세션 유효시간 — 관리자(24h)와 분리. 지나면 재인증 필요
    USER_SESSION_TTL_MINUTES: int = 10
    # 관리자 세션 쿠키 수명 — 관리자 DB 세션은 요청마다 슬라이딩 연장되므로
    # 쿠키가 더 길어야 한다 (쿠키가 먼저 죽으면 연장이 무의미해짐)
    ADMIN_COOKIE_TTL_HOURS: int = 24 * 7

    # 개인정보 암호화 (Fernet) — 없으면 부팅 시 ValueError (core/crypto.py)
    CRYPTO_KEY: str = ""
    # 진위확인 요청 IP 해시용 솔트 — 비면 CRYPTO_KEY 사용
    IP_HASH_SALT: str = ""

    # PortOne (본인인증·결제)
    PORTONE_API_BASE: str = "https://api.portone.io"
    PORTONE_STORE_ID: str = ""
    PORTONE_API_SECRET: str = ""
    PORTONE_PAYMENT_CHANNEL_KEY: str = ""
    PORTONE_IDENTITY_CHANNEL_KEY: str = ""
    PORTONE_WEBHOOK_SECRET: str = ""

    # AWS S3 (앱 파일 저장) — 버킷명만 있으면 활성화. 자격증명은 명시 키(로컬 .env) 또는
    # IAM 인스턴스 롤(서버)에서 boto3 가 자동 사용하므로 ACCESS_KEY 유무로 판단하지 않는다
    S3_BUCKET_NAME: str = ""

    # Rate limit
    RATE_LIMIT_LOGIN_MAX: int = 5
    RATE_LIMIT_LOGIN_WINDOW: int = 300  # 초
    RATE_LIMIT_PUBLIC_VERIFY_MAX: int = 10
    RATE_LIMIT_PUBLIC_VERIFY_WINDOW: int = 60  # 초
    # 무인증 엔드포인트 — PASS 본인인증 시작/완료, 관리자 가입
    RATE_LIMIT_PASS_START_MAX: int = 20
    RATE_LIMIT_PASS_START_WINDOW: int = 60  # 초
    RATE_LIMIT_PASS_COMPLETE_MAX: int = 10
    RATE_LIMIT_PASS_COMPLETE_WINDOW: int = 60  # 초
    RATE_LIMIT_PASSWORD_CHANGE_MAX: int = 5
    RATE_LIMIT_PASSWORD_CHANGE_WINDOW: int = 300  # 초
    RATE_LIMIT_REGISTER_MAX: int = 5
    RATE_LIMIT_REGISTER_WINDOW: int = 300  # 초
    # 비회원 문의 — 작성(스팸)·조회(비밀번호 대입) 모두 IP 기준
    RATE_LIMIT_INQUIRY_CREATE_MAX: int = 5
    RATE_LIMIT_INQUIRY_CREATE_WINDOW: int = 600  # 초
    RATE_LIMIT_INQUIRY_LOOKUP_MAX: int = 10
    RATE_LIMIT_INQUIRY_LOOKUP_WINDOW: int = 600  # 초

    # 확인서 유효기간 (일). 0 = 무기한
    CERTIFICATE_VALID_DAYS: int = 0

    # 확인서 발급 가능 기간 (일) — 수강 시작일 기준. 초과 이력은 발급 신청 불가
    CERTIFICATE_ISSUE_WINDOW_DAYS: int = 3 * 365

    # 외부계속교육 인정 상한 (시간) — 3년 40시간 중 외부교육은 최대 16시간 인정.
    # 등록 차단(최근 3년 합계)과 확인서 합계 고정에 같은 값을 쓴다
    EXTERNAL_EDUCATION_MAX_HOURS: int = 16

    # 시드용 마스터 admin 계정 (make seed)
    ADMIN_EMAIL: str = "admin@example.com"
    ADMIN_PASSWORD: str = ""

    # Sentry — 비우면 비활성화 (로컬 기본값)
    SENTRY_DSN: str = ""
    RELEASE: str = ""

    @property
    def cors_origins(self) -> list[str]:
        if self.CORS_ORIGINS:
            return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]
        return [self.FRONTEND_URL]

    @property
    def access_gate_allowed_ips(self) -> set[str]:
        return {ip.strip() for ip in self.ACCESS_GATE_ALLOWED_IPS.split(",") if ip.strip()}


settings = Settings()

# ── 부팅 시 보안 설정 검증 — fail-closed ────────────────────────────────────────
# 서버 배포(compose)는 Secrets Manager 로 시크릿을 주입한다. 시크릿에 ENVIRONMENT
# 가 빠져 있으면 기본값 "local" 로 부팅돼 테스트 로그인·비secure 쿠키가 열린다.
# 그래서 Secrets Manager 를 쓰는데 ENVIRONMENT 가 local 이면 부팅을 거부한다.
#
# 우회 로그인·디버그 경로는 `ENVIRONMENT != "production"` 으로 열리므로, 값에 오타
# (`prod`, `Production`)가 나면 운영에서 그 경로들이 전부 열린다. 허용값 밖이면 거부한다.
_ALLOWED_ENVIRONMENTS = ("local", "staging", "production")
if settings.ENVIRONMENT not in _ALLOWED_ENVIRONMENTS:
    raise ValueError(
        f"ENVIRONMENT={settings.ENVIRONMENT!r} 는 허용되지 않습니다. "
        f"{' / '.join(_ALLOWED_ENVIRONMENTS)} 중 하나로 설정하세요."
    )
if settings.AWS_SECRETS_NAME and settings.ENVIRONMENT == "local":
    raise ValueError(
        "ENVIRONMENT 가 설정되지 않았습니다. 서버 배포 시 Secrets Manager 시크릿에 "
        "ENVIRONMENT=production (또는 staging) 을 포함하세요."
    )

logger.info(
    "Booting ENVIRONMENT=%s secure_cookie=%s debug=%s",
    settings.ENVIRONMENT,
    settings.ENVIRONMENT != "local",
    settings.DEBUG,
)
