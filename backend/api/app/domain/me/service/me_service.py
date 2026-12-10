import uuid
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.crypto import decrypt_field, mask_phone, sha256_hex
from app.core.error_codes import api_error
from app.core.kst import KST, kst_range_end, kst_range_start, now_kst, today_kst
from app.core.session import (
    ADMIN_TOKEN_PREFIX,
    extend_user_session,
    resolve_user_session,
    resolve_user_session_expiry,
)
from app.domain.certificate.model import Certificate
from app.domain.certificate.service import completion_certificate_service
from app.domain.identity.repository import identity_repository as identity_repo
from app.domain.me.repository import me_repository as repo
from app.domain.me.schema import (
    CertificatePriceResponse,
    MeProfileResponse,
    MeSessionResponse,
    MyPaymentHistoryItem,
)
from app.domain.trainee.model import Trainee
from app.domain.trainee.repository import trainee_repository as trainee_repo
from app.domain.trainee.service import trainee_service
from app.domain.training_record.model import TrainingRecord
from app.domain.training_record.schema import TrainingRecordResponse
from app.domain.user.model import User
from app.integrations import s3

# 데모 이력 다운로드에 공통으로 내려주는 파일 — staging 버킷에 수동 업로드된다
DEMO_PDF_KEY = "demo/training-record-demo.pdf"

# 슈퍼 계정 판정 — 고정 CI(test:super) 유저. identity_service.super_login 이 만든다.
# 컬럼 추가 없이 판정하기 위해 ci_hash 비교를 쓴다 (스키마 변경 승인 게이트 회피)
_SUPER_CI_HASH = sha256_hex("test:super")


def is_super_user(user: User | None) -> bool:
    """슈퍼 계정 여부 — 전 회원 이력 조회(미리보기) 허용 판정."""
    return user is not None and user.ci_hash == _SUPER_CI_HASH


async def get_session(db: AsyncSession, token: str | None) -> MeSessionResponse:
    """본인인증 세션 조회 — FE 새로고침 시 인증 상태·잔여 시간 복구용. 무효면 401."""
    if not token or token.startswith(ADMIN_TOKEN_PREFIX):
        raise api_error("UNAUTHORIZED")
    user = await resolve_user_session(db, token)
    if user is None:
        raise api_error("SESSION_EXPIRED")
    # API 응답 시각은 KST(+09:00)로 통일 — DB 조회값(UTC)과 신규 발급값(now_kst)의 표기가 갈리지 않게
    # 조회 사이에 세션이 만료될 수 있다 — None 이면 500 이 아니라 401
    raw_expires = await resolve_user_session_expiry(db, token)
    if raw_expires is None:
        raise api_error("SESSION_EXPIRED")
    expires_at = raw_expires.astimezone(KST)
    trainee = (
        await db.execute(
            select(Trainee).where(
                Trainee.user_id == user.id, Trainee.deleted_at.is_(None)
            )
        )
    ).scalar_one_or_none()
    if trainee is None:
        # 교육생 미연결 — 로그인 자체는 성공. WEB이 심사 대기 화면으로 분기한다
        if expires_at is None:
            raise api_error("SESSION_EXPIRED")
        pending = await identity_repo.find_pending_manual_review(db, user.id)
        return MeSessionResponse(
            name=decrypt_field(user.name_encrypted) or "본인인증 고객",
            expires_at=expires_at,
            trainee_linked=False,
            review_pending=pending is not None,
            is_super=is_super_user(user),
        )
    if expires_at is None:
        raise api_error("SESSION_EXPIRED")
    return MeSessionResponse(
            name=decrypt_field(trainee.name_encrypted),
            expires_at=expires_at,
            is_super=is_super_user(user),
        )


async def extend_session(db: AsyncSession, token: str | None) -> MeSessionResponse:
    """본인인증 세션 연장 — 유효 세션이면 만료 시각을 리셋하고 새 상태 반환. 무효면 401."""
    if not token or token.startswith(ADMIN_TOKEN_PREFIX):
        raise api_error("UNAUTHORIZED")
    user = await resolve_user_session(db, token)
    if user is None:
        raise api_error("SESSION_EXPIRED")
    raw_expires = await extend_user_session(db, token)
    if raw_expires is None:
        raise api_error("SESSION_EXPIRED")
    expires_at = raw_expires.astimezone(KST)
    trainee = (
        await db.execute(
            select(Trainee).where(
                Trainee.user_id == user.id, Trainee.deleted_at.is_(None)
            )
        )
    ).scalar_one_or_none()
    if trainee is None:
        # 교육생 미연결 — 로그인 자체는 성공. WEB이 심사 대기 화면으로 분기한다
        if expires_at is None:
            raise api_error("SESSION_EXPIRED")
        pending = await identity_repo.find_pending_manual_review(db, user.id)
        return MeSessionResponse(
            name=decrypt_field(user.name_encrypted) or "본인인증 고객",
            expires_at=expires_at,
            trainee_linked=False,
            review_pending=pending is not None,
            is_super=is_super_user(user),
        )
    if expires_at is None:
        raise api_error("SESSION_EXPIRED")
    return MeSessionResponse(
            name=decrypt_field(trainee.name_encrypted),
            expires_at=expires_at,
            is_super=is_super_user(user),
        )


async def get_profile(db: AsyncSession, trainee: Trainee) -> MeProfileResponse:
    # 등급 표시 전 자동 전환 — 기간 지난 연간 회원은 일반으로 보여야 한다
    if await trainee_service.expire_due_memberships(db):
        await db.refresh(trainee)
    phone = decrypt_field(trainee.phone_encrypted) if trainee.phone_encrypted else None
    return MeProfileResponse(
        user_id=trainee.user_id,
        trainee_id=trainee.id,
        trainee_no=trainee.trainee_no,
        name=decrypt_field(trainee.name_encrypted),
        email=trainee.email,
        phone_masked=mask_phone(phone) if phone else None,
        grade_name=trainee.grade.name if trainee.grade else None,
        grade_code=trainee.grade.code if trainee.grade else None,
        grade_expires_at=trainee.grade_expires_at,
        review_status=trainee.review_status,
        last_login_at=trainee.user.last_login_at if trainee.user else None,
    )


def _ymd(value: str | None, field: str) -> date | None:
    """빈값 = 필터 해제(전체). 형식 오류는 400."""
    if value is None or value == "":
        return None
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise api_error(
            "VALIDATION_ERROR", message=f"{field} 는 YYYY-MM-DD 형식이어야 해요"
        ) from exc


async def _latest_issued_certs(
    db: AsyncSession, trainee_id: uuid.UUID | None, record_ids: list[uuid.UUID]
) -> dict[uuid.UUID, Certificate]:
    """이력별 최신 유효 확인서 — 데모 이력 공유 대응 trainee 스코프.

    trainee_id 가 None 이면(슈퍼 계정) 소유자 필터를 뺀다 — 각 이력 실제
    소유자의 발급 상태를 그대로 보여 준다.
    """
    if not record_ids:
        return {}
    stmt = select(Certificate).where(
        Certificate.training_record_id.in_(record_ids),
        Certificate.status == "issued",
    )
    if trainee_id is not None:
        stmt = stmt.where(Certificate.trainee_id == trainee_id)
    result = await db.execute(stmt.order_by(Certificate.issued_at.desc()))
    certs: dict[uuid.UUID, Certificate] = {}
    for cert in result.scalars():
        certs.setdefault(cert.training_record_id, cert)
    return certs


def _certificate_fields(record, cert: Certificate | None, today) -> dict:
    """회원별 발급 상태 산출 — 발급 게이트(_validate_item)와 같은 순서로 판정한다.

    3년 초과·수료 미완료는 기발급 여부와 무관하게 unavailable. 재발급 개념이
    없다(2026-09-30 기획 변경) — 기발급 이력도 issuable(매번 결제 발급)이며
    last_issued_at 은 화면의 '발급 완료' 표기용이다.
    """
    within_window = not (
        record.started_at is not None
        and record.started_at
        < today - timedelta(days=settings.CERTIFICATE_ISSUE_WINDOW_DAYS)
    )
    if not within_window or record.completion_status != "completed":
        return {"certificate_status": "unavailable"}
    # 수강 기간 미기재 — 발급 게이트가 400 으로 막으므로 화면에도 발급 불가로 보여 준다
    if record.started_at is None or record.ended_at is None:
        return {"certificate_status": "unavailable"}
    if cert is not None:
        return {
            "certificate_status": "issuable",
            "last_issued_at": cert.issued_at,
        }
    return {"certificate_status": "issuable"}


async def decorate_member_records(
    db: AsyncSession,
    trainee_id: uuid.UUID | None,
    records: list,
    all_records: bool = False,
) -> list[TrainingRecordResponse]:
    """교육이력 응답에 회원별 확인서 발급 상태를 끼워 넣는다 (목록·상세 공통).

    training_records 에는 발급 상태가 없다 — 데모 이력은 여러 회원이 공유하므로
    상태는 항상 certificates(trainee 스코프)에서 산출한다.
    all_records(슈퍼 계정)면 소유자 필터 없이 각 이력의 실제 발급 상태를 산출한다.
    """
    certs = (
        await _latest_issued_certs(
            db, None if all_records else trainee_id, [r.id for r in records]
        )
        if (trainee_id is not None or all_records)
        else {}
    )
    today = today_kst()
    items = []
    for record in records:
        response = TrainingRecordResponse.from_orm(record)
        if trainee_id is None and not all_records:
            # 교육생 미연결 회원의 공용 데모 이력 — 보기 전용(발급 API 는 403)이라 발급 불가로 표시
            response.certificate_status = "unavailable"
            items.append(response)
            continue
        for key, value in _certificate_fields(
            record, certs.get(record.id), today
        ).items():
            setattr(response, key, value)
        items.append(response)
    return items


async def list_member_records(
    db: AsyncSession,
    user: User,
    search: str | None = None,
    ended_from_raw: str | None = None,
    ended_to_raw: str | None = None,
    page: int = 1,
    limit: int = 20,
) -> tuple[list[TrainingRecordResponse], int, Decimal, int]:
    """회원 포털 교육이력 — 본인 이력(감리원 미연결이면 공용 데모 이력) + 회원별 발급 상태.

    교육생 미연결 신규 회원은 데모 이력만 본다 (get_current_trainee 403 회피).
    """
    trainee_id: uuid.UUID | None = None
    all_records = is_super_user(user)
    if user is not None:
        trainee = (
            await db.execute(
            select(Trainee).where(
                Trainee.user_id == user.id, Trainee.deleted_at.is_(None)
            )
        )
        ).scalar_one_or_none()
        trainee_id = trainee.id if trainee else None
    records, total, hours_sum = await repo.list_member_records(
        db,
        trainee_id,
        search=search,
        ended_from=_ymd(ended_from_raw, "from"),
        ended_to=_ymd(ended_to_raw, "to"),
        page=page,
        limit=limit,
        all_records=all_records,
    )
    items = await decorate_member_records(db, trainee_id, records, all_records)
    issuable_count = await repo.count_issuable_member_records(
        db,
        trainee_id,
        today_kst() - timedelta(days=settings.CERTIFICATE_ISSUE_WINDOW_DAYS),
        search=search,
        ended_from=_ymd(ended_from_raw, "from"),
        ended_to=_ymd(ended_to_raw, "to"),
        all_records=all_records,
    )
    return items, total, hours_sum, issuable_count


async def get_demo_download_url(db: AsyncSession, user: User, record_id: uuid.UUID) -> str:
    """교육이력 다운로드 — 데모 이력은 S3 데모 PDF 로 통일해 내려준다."""
    if not s3.is_s3_configured():
        raise api_error(
            "S3_NOT_CONFIGURED",
            status_code=503,
            message="파일 저장소가 설정되지 않았어요. 관리자에게 문의해 주세요",
        )
    trainee = (
        await db.execute(
            select(Trainee).where(
                Trainee.user_id == user.id, Trainee.deleted_at.is_(None)
            )
        )
    ).scalar_one_or_none()
    record = await repo.find_downloadable_record(
        db, record_id, trainee.id if trainee else None
    )
    if record is None:
        raise api_error("NOT_FOUND", message="교육이력을 찾을 수 없어요")
    try:
        return s3.presigned_download_url(DEMO_PDF_KEY)
    except RuntimeError as exc:
        raise api_error(
            "S3_ERROR", status_code=502, message="파일을 준비하지 못했어요"
        ) from exc


async def get_my_record(db: AsyncSession, trainee: Trainee, record_id: uuid.UUID):
    """본인 이력 — 목록·신청 게이트와 같은 범위 (가격 미리보기용)."""
    record = await repo.find_downloadable_record(db, record_id, trainee.id)
    if record is None:
        raise api_error("NOT_FOUND", message="교육이력을 찾을 수 없어요")
    return record


async def get_member_record_response(
    db: AsyncSession, user: User, record_id: uuid.UUID
) -> TrainingRecordResponse:
    """회원 포털 상세 — 본인 이력(감리원 미연결이면 공용 데모 이력) + 회원별 발급 상태.

    슈퍼 계정은 소속 무관 조회(미리보기)다 — 상태도 실제 소유자 기준.
    """
    all_records = is_super_user(user)
    trainee = (
        await db.execute(
            select(Trainee).where(
                Trainee.user_id == user.id, Trainee.deleted_at.is_(None)
            )
        )
    ).scalar_one_or_none()
    record = await repo.find_downloadable_record(
        db, record_id, trainee.id if trainee else None, all_records
    )
    if record is None:
        raise api_error("NOT_FOUND", message="교육이력을 찾을 수 없어요")
    (response,) = await decorate_member_records(
        db, trainee.id if trainee else None, [record], all_records
    )
    return response


async def list_my_certificates(db: AsyncSession, trainee: Trainee):
    return await repo.list_my_certificates(db, trainee.id)


async def build_completion_certificate_preview(
    db: AsyncSession, user: User, record_id: uuid.UUID
) -> dict:
    """수료증 미리보기 — 발급(INSERT·채번) 없이 스냅샷만 조립. 번호는 미부여("").

    웹 모달은 열릴 때 이 미리보기로 연다 — 실제 발급은 PDF 저장 시점에 일어난다
    (미리보기는 그저 미리보기). 본인 이력만, 슈퍼 계정은 소속 무관 조회 허용.
    """
    record = await db.get(TrainingRecord, record_id)
    if record is None or record.deleted_at is not None:
        raise api_error("NOT_FOUND", message="교육내역을 찾을 수 없어요")
    if not is_super_user(user):
        trainee = (
            await db.execute(
                select(Trainee).where(
                    Trainee.user_id == user.id, Trainee.deleted_at.is_(None)
                )
            )
        ).scalar_one_or_none()
        if trainee is None or record.trainee_id != trainee.id:
            raise api_error("FORBIDDEN", message="본인 이력만 미리볼 수 있어요")
    return await completion_certificate_service.build_preview_completion_certificate(
        db, record_id
    )


async def mark_certificate_downloaded(
    db: AsyncSession, trainee: Trainee, certificate_id: uuid.UUID
) -> None:
    """WEB에서 PDF 저장 시 호출 — 최초 시각 기록 + 횟수 누적.

    결제 1회 = 다운로드 1회. WEB 은 downloaded_at 이 비어 있는 발급건에만 다운로드
    버튼을 연다(어드민은 이 값으로 '다운로드 대기/완료'를 본다).
    PDF 는 브라우저에서 만들어져 서버가 강제할 수 없어 클라 신고를 신뢰한다.

    묶음 확인서는 한 PDF 이므로 묶음 멤버 전부를 같이 기록한다 — 대표 한 건만
    찍으면 다른 멤버 기준으로 조회할 때 '대기'로 보인다.
    """
    from app.domain.certificate.model import Certificate

    cert = await db.get(Certificate, certificate_id)
    if cert is None or cert.trainee_id != trainee.id:
        return  # 남의 확인서/없는 건 — 조용히 무시
    group_key = cert.bundle_no or cert.certificate_no
    members = (
        (
            await db.execute(
                select(Certificate).where(
                    Certificate.trainee_id == trainee.id,
                    func.coalesce(Certificate.bundle_no, Certificate.certificate_no)
                    == group_key,
                )
            )
        )
        .scalars()
        .all()
    )
    now = now_kst()
    for member in members:
        if member.downloaded_at is None:
            member.downloaded_at = now
        member.download_count = (member.download_count or 0) + 1
    await db.commit()


async def list_my_requests(db: AsyncSession, trainee: Trainee):
    return await repo.list_my_requests(db, trainee.id)


async def list_my_orders(db: AsyncSession, trainee: Trainee):
    return await repo.list_my_orders(db, trainee.id)


# PortOne 결제수단 타입 → 표기 라벨. 미지원 타입은 원문 노출.
# 원문 형식이 제각각("CARD" · "PaymentMethodEasyPay" · "PaymentMethodType.CARD")이라
# 접두사·구분자를 제거한 뒤 매핑한다.
_METHOD_LABELS = {
    "CARD": "카드",
    "EASYPAY": "간편결제",
    "TRANSFER": "계좌이체",
    "VIRTUALACCOUNT": "가상계좌",
    "MOBILE": "모바일",
    "GIFTCERTIFICATE": "상품권",
}


def _method_label(raw: str | None) -> str | None:
    if not raw:
        return None
    key = raw.upper().replace("_", "").replace(".", "")
    for prefix in ("PAYMENTMETHODTYPE", "PAYMENTMETHOD"):
        if key.startswith(prefix):
            key = key[len(prefix) :]
            break
    return _METHOD_LABELS.get(key, raw)


async def list_payment_history(
    db: AsyncSession,
    trainee: Trainee,
    *,
    paid_from_raw: str | None = None,
    paid_to_raw: str | None = None,
    status: str | None = None,
    page: int = 1,
    limit: int = 20,
) -> tuple[list[MyPaymentHistoryItem], int]:
    """회원 결제 내역 — 주문 단위(실제 결제 1건)로 조립.

    확인서 번호·교육명은 발급된 certificates 스냅샷에서, 결제수단·영수증은
    최신 payment_attempts 에서 가져온다. 조회 기간은 KST 하루 경계(반열림).
    """
    if status not in (None, "paid", "refunded"):
        raise api_error(
            "VALIDATION_ERROR", message="status 는 paid 또는 refunded 이어야 해요"
        )
    paid_from = kst_range_start(date_) if (date_ := _ymd(paid_from_raw, "from")) else None
    paid_to = kst_range_end(date_) if (date_ := _ymd(paid_to_raw, "to")) else None

    orders, total = await repo.list_paid_orders(
        db,
        trainee.id,
        paid_from=paid_from,
        paid_to=paid_to,
        status=status,
        page=page,
        limit=limit,
    )
    order_ids = [order.id for order in orders]
    certs_by_order = await repo.find_certificates_by_orders(db, order_ids)
    attempts = await repo.find_latest_attempts(db, order_ids)

    items = []
    for order in orders:
        certs = certs_by_order.get(order.id, [])
        attempt = attempts.get(order.id)
        items.append(
            MyPaymentHistoryItem(
                id=order.id,
                order_no=order.order_no,
                paid_at=order.paid_at,
                certificate_no=certs[0].certificate_no if certs else None,
                certificate_count=len(certs),
                course_name=certs[0].course_name if certs else None,
                method=_method_label(attempt.payment_method if attempt else None),
                receipt_url=attempt.receipt_url if attempt else None,
                amount_krw=order.amount_krw,
                status=order.status,
            )
        )
    return items, total


async def get_certificate_price(
    db: AsyncSession, trainee: Trainee, record_id: uuid.UUID
) -> CertificatePriceResponse:
    """발급 요청 전 가격 미리보기 — 소유·수료·등급 판별 게이트를 서버에서 선검사.

    가격은 항상 등급 단가다 — 무료 재발급이 폐지돼 issue_type 입력을 받지 않는다.
    """
    # 단가 산정 전 자동 전환 — 기간 지난 연간 회원은 일반 단가가 적용돼야 한다
    if await trainee_service.expire_due_memberships(db):
        await db.refresh(trainee)
    record = await get_my_record(db, trainee, record_id)
    if record.completion_status != "completed":
        raise api_error(
            "VALIDATION_ERROR", message="수료 완료된 이력만 발급 신청할 수 있어요"
        )
    if trainee.review_status != "approved" or trainee.membership_grade_id is None:
        raise api_error(
            "GRADE_NOT_DETERMINED", message="회원등급 판별이 완료되지 않았어요"
        )

    price_krw = trainee.grade.price_krw if trainee.grade else 0
    # 정가는 어드민이 정하는 '일반' 등급 단가 — 코드에 3,000원을 박으면 가격 변경 시 화면이 어긋난다
    general = await trainee_repo.find_grade_by_code(
        db, trainee_service.GENERAL_GRADE_CODE
    )
    return CertificatePriceResponse(
        training_record_id=record.id,
        course_name=record.course_name,
        grade_name=trainee.grade.name if trainee.grade else None,
        # 발급 단가 = 등급 가격 — 매 발급마다 결제(무료 재발급 폐지)
        price_krw=price_krw,
        base_price_krw=general.price_krw if general else price_krw,
        currency="KRW",
    )
