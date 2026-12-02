"""Encrypted OAuth connection, guardrails, and audit logging for Google Ads automation."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlencode
from uuid import UUID

import httpx
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.service import decrypt_secrets, encrypt_secrets, load_runtime_settings
from app.infra import get_redis
from app.models import AdminAuditLog, User
from app.video_ads.client import (
    ADS_SCOPE,
    ANALYTICS_READONLY_SCOPE,
    AUTHORIZE,
    SCOPE,
    YOUTUBE_READONLY_SCOPE,
    AdsAuthorizationLost,
    AdsUpstreamError,
    exchange_code,
    fetch_userinfo_email,
    refresh_access_token,
    revoke_token,
)
from app.video_ads.errors import AdsRefused
from app.video_ads.models import (
    DEFAULT_ALLOWED_COUNTRIES,
    DEFAULT_DAILY_TOTAL_HARD_CAP_TWD,
    DEFAULT_MIN_VIDEO_PUBLISH_DATE,
    DEFAULT_SINGLE_CAMPAIGN_MAX_DAILY_TWD,
    VideoAdsAuditLog,
    VideoAdsConnection,
)
from app.video_ads.schemas import (
    AdsAuditLogOut,
    AdsConnectionSaveIn,
    AdsConnectionView,
    AdsGuardrailsSummary,
    AdsOAuthExchangeIn,
    AdsOAuthStartIn,
    AdsOAuthStartOut,
)

FLOW_TTL_SECONDS = 600
FLOW_KEY = "video-ads-flow:{}"
CALLBACK_PATH = "/api/admin-video-ads/callback"
LOST_GRANT = "Google Ads 自動化授權已失效（可能在 Google 帳戶被撤銷），請重新連結"


def http_client() -> httpx.AsyncClient:
    """HTTP client for Google APIs; tests monkeypatch this."""
    return httpx.AsyncClient(follow_redirects=False)


def redirect_uri(site_url: str) -> str:
    return f"{site_url.rstrip('/')}{CALLBACK_PATH}"


def _challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def _scopes(value: str | None) -> set[str]:
    return set((value or "").split())


async def connection_row(session: AsyncSession, *, lock: bool = False) -> VideoAdsConnection:
    statement = select(VideoAdsConnection).where(VideoAdsConnection.id == 1)
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(statement)
    if row is None:
        row = VideoAdsConnection(
            id=1,
            autopilot_enabled=False,
            daily_total_hard_cap_twd=DEFAULT_DAILY_TOTAL_HARD_CAP_TWD,
            single_campaign_max_daily_twd=DEFAULT_SINGLE_CAMPAIGN_MAX_DAILY_TWD,
            allowed_countries=list(DEFAULT_ALLOWED_COUNTRIES),
            min_video_publish_date=DEFAULT_MIN_VIDEO_PUBLISH_DATE,
        )
        session.add(row)
        await session.flush()
    return row


def stored_secrets(row: VideoAdsConnection) -> dict[str, str]:
    return decrypt_secrets(row.secret_config_encrypted)


def _store_secrets(row: VideoAdsConnection, values: dict[str, str]) -> None:
    row.secret_config_encrypted = encrypt_secrets({k: v for k, v in values.items() if v})


def configured(row: VideoAdsConnection) -> bool:
    return bool(row.client_id and stored_secrets(row).get("client_secret"))


def linked(row: VideoAdsConnection) -> bool:
    return bool(configured(row) and stored_secrets(row).get("refresh_token"))


def guardrails_summary(row: VideoAdsConnection) -> AdsGuardrailsSummary:
    return AdsGuardrailsSummary(
        autopilot_enabled=bool(row.autopilot_enabled),
        daily_total_hard_cap_twd=int(row.daily_total_hard_cap_twd),
        single_campaign_max_daily_twd=int(row.single_campaign_max_daily_twd),
        allowed_countries=list(row.allowed_countries or DEFAULT_ALLOWED_COUNTRIES),
        min_video_publish_date=row.min_video_publish_date or DEFAULT_MIN_VIDEO_PUBLISH_DATE,
    )


def view(row: VideoAdsConnection, site_url: str) -> AdsConnectionView:
    values = stored_secrets(row)
    is_linked = bool(row.client_id and values.get("client_secret") and values.get("refresh_token"))
    granted = _scopes(row.scope) if is_linked else set()
    return AdsConnectionView(
        client_id=row.client_id,
        client_secret_set=bool(values.get("client_secret")),
        developer_token_set=bool(values.get("developer_token")),
        redirect_uri=redirect_uri(site_url),
        scope=SCOPE,
        configured=bool(row.client_id and values.get("client_secret")),
        linked=is_linked,
        account_email=row.account_email if is_linked else None,
        mcc_customer_id=row.mcc_customer_id,
        gcp_project_number=row.gcp_project_number,
        autopilot_enabled=bool(row.autopilot_enabled),
        daily_total_hard_cap_twd=int(row.daily_total_hard_cap_twd),
        single_campaign_max_daily_twd=int(row.single_campaign_max_daily_twd),
        allowed_countries=list(row.allowed_countries or DEFAULT_ALLOWED_COUNTRIES),
        min_video_publish_date=row.min_video_publish_date or DEFAULT_MIN_VIDEO_PUBLISH_DATE,
        linked_at=row.linked_at if is_linked else None,
        verified_at=row.verified_at if is_linked else None,
        problem=row.problem,
        adwords_granted=ADS_SCOPE in granted,
        youtube_granted=YOUTUBE_READONLY_SCOPE in granted,
        analytics_granted=ANALYTICS_READONLY_SCOPE in granted,
    )


async def _site_url(session: AsyncSession) -> str:
    return (await load_runtime_settings(session)).next_public_site_url


def _admin_audit(session: AsyncSession, user: User | None, action: str, **metadata: Any) -> None:
    session.add(
        AdminAuditLog(
            actor_user_id=user.id if user else None,
            action=action,
            target="video-ads-connection:1",
            metadata_json=metadata,
        )
    )


def record_audit_log(
    session: AsyncSession,
    *,
    token_id: UUID | None,
    token_label: str,
    action: str,
    status: str,
    customer_id: str | None = None,
    target_id: str | None = None,
    dry_run: bool = False,
    reason: str | None = None,
    before_json: dict[str, Any] | None = None,
    after_json: dict[str, Any] | None = None,
    error_message: str | None = None,
) -> VideoAdsAuditLog:
    entry = VideoAdsAuditLog(
        token_id=token_id,
        token_label=token_label[:100],
        action=action[:80],
        customer_id=customer_id[:32] if customer_id else None,
        target_id=target_id[:128] if target_id else None,
        dry_run=dry_run,
        reason=reason,
        before_json=before_json,
        after_json=after_json,
        status=status[:32],
        error_message=error_message,
    )
    session.add(entry)
    return entry


async def list_audit_logs(session: AsyncSession, *, limit: int = 50) -> list[AdsAuditLogOut]:
    capped = min(max(limit, 1), 200)
    rows = await session.scalars(
        select(VideoAdsAuditLog).order_by(VideoAdsAuditLog.created_at.desc()).limit(capped)
    )
    return [
        AdsAuditLogOut(
            id=row.id,
            created_at=row.created_at,
            token_label=row.token_label,
            action=row.action,
            customer_id=row.customer_id,
            target_id=row.target_id,
            dry_run=bool(row.dry_run),
            reason=row.reason,
            before_json=row.before_json,
            after_json=row.after_json,
            status=row.status,
            error_message=row.error_message,
        )
        for row in rows
    ]


async def connection_view(session: AsyncSession) -> AdsConnectionView:
    row = await connection_row(session)
    await session.commit()
    return view(row, await _site_url(session))


async def save_settings(
    session: AsyncSession, user: User, payload: AdsConnectionSaveIn
) -> AdsConnectionView:
    row = await connection_row(session, lock=True)
    values = stored_secrets(row)
    if (
        payload.client_id is not None
        and row.client_id
        and payload.client_id != row.client_id
        and values.get("refresh_token")
    ):
        raise AdsRefused(
            409,
            "video_ads_client_in_use",
            "目前仍連結著舊的 OAuth 用戶端：請先解除連結再更換用戶端 ID",
        )
    new_daily = (
        payload.daily_total_hard_cap_twd
        if payload.daily_total_hard_cap_twd is not None
        else row.daily_total_hard_cap_twd
    )
    new_single = (
        payload.single_campaign_max_daily_twd
        if payload.single_campaign_max_daily_twd is not None
        else row.single_campaign_max_daily_twd
    )
    if new_single > new_daily:
        raise AdsRefused(
            422,
            "video_ads_cap_invalid",
            "單一廣告活動每日上限不可大於全帳戶每日硬天花板",
        )

    changed: list[str] = []
    if payload.client_id is not None and payload.client_id != row.client_id:
        row.client_id = payload.client_id
        changed.append("client_id")
    if payload.client_secret is not None:
        values["client_secret"] = payload.client_secret
        changed.append("client_secret")
    if payload.developer_token is not None:
        values["developer_token"] = payload.developer_token
        changed.append("developer_token")
    if payload.mcc_customer_id is not None and payload.mcc_customer_id != row.mcc_customer_id:
        row.mcc_customer_id = payload.mcc_customer_id
        changed.append("mcc_customer_id")
    if (
        payload.gcp_project_number is not None
        and payload.gcp_project_number != row.gcp_project_number
    ):
        row.gcp_project_number = payload.gcp_project_number
        changed.append("gcp_project_number")
    if (
        payload.autopilot_enabled is not None
        and payload.autopilot_enabled != row.autopilot_enabled
    ):
        row.autopilot_enabled = payload.autopilot_enabled
        changed.append("autopilot_enabled")
    if (
        payload.daily_total_hard_cap_twd is not None
        and payload.daily_total_hard_cap_twd != row.daily_total_hard_cap_twd
    ):
        row.daily_total_hard_cap_twd = payload.daily_total_hard_cap_twd
        changed.append("daily_total_hard_cap_twd")
    if (
        payload.single_campaign_max_daily_twd is not None
        and payload.single_campaign_max_daily_twd != row.single_campaign_max_daily_twd
    ):
        row.single_campaign_max_daily_twd = payload.single_campaign_max_daily_twd
        changed.append("single_campaign_max_daily_twd")
    if payload.allowed_countries is not None and payload.allowed_countries != row.allowed_countries:
        row.allowed_countries = list(payload.allowed_countries)
        changed.append("allowed_countries")
    if (
        payload.min_video_publish_date is not None
        and payload.min_video_publish_date != row.min_video_publish_date
    ):
        row.min_video_publish_date = payload.min_video_publish_date
        changed.append("min_video_publish_date")

    _store_secrets(row, values)
    row.updated_by_user_id = user.id
    _admin_audit(
        session,
        user,
        "video_ads_settings_saved",
        changed=sorted(changed),
        autopilot_enabled=row.autopilot_enabled,
        daily_total_hard_cap_twd=row.daily_total_hard_cap_twd,
        single_campaign_max_daily_twd=row.single_campaign_max_daily_twd,
    )
    await session.commit()
    return view(row, await _site_url(session))


async def start_link(
    session: AsyncSession, user: User, payload: AdsOAuthStartIn
) -> AdsOAuthStartOut:
    row = await connection_row(session)
    if not configured(row):
        raise AdsRefused(
            409,
            "video_ads_client_missing",
            "請先填入 GCP 網頁應用程式 OAuth 用戶端 ID 與密鑰並儲存",
        )
    flow_id = secrets.token_urlsafe(32)
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    record = {
        "state": state,
        "verifier": verifier,
        "binding": hashlib.sha256(payload.browser_binding.encode()).hexdigest(),
        "user_id": str(user.id),
        "auth_version": user.auth_version,
    }
    try:
        await get_redis().set(FLOW_KEY.format(flow_id), json.dumps(record), ex=FLOW_TTL_SECONDS)
    except RedisError as exc:
        raise AdsRefused(
            503, "video_ads_state_unavailable", "暫時無法啟動 OAuth 授權，請稍後再試"
        ) from exc
    params = {
        "client_id": row.client_id,
        "redirect_uri": redirect_uri(await _site_url(session)),
        "response_type": "code",
        "scope": SCOPE,
        "access_type": "offline",
        "prompt": "select_account consent",
        "state": state,
        "code_challenge": _challenge(verifier),
        "code_challenge_method": "S256",
    }
    await session.commit()
    return AdsOAuthStartOut(
        authorization_url=f"{AUTHORIZE}?{urlencode(params)}",
        flow_id=flow_id,
        state=state,
        expires_in=FLOW_TTL_SECONDS,
    )


async def _read_flow(user: User, payload: AdsOAuthExchangeIn) -> dict[str, Any]:
    try:
        raw = await get_redis().getdel(FLOW_KEY.format(payload.flow_id))
    except RedisError as exc:
        raise AdsRefused(
            503, "video_ads_state_unavailable", "暫時無法完成 OAuth 授權，請再試一次"
        ) from exc
    invalid = AdsRefused(
        401, "video_ads_state_invalid", "授權已逾時或不是從這個瀏覽器啟動的，請重新連結"
    )
    if not raw:
        raise invalid
    try:
        flow = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise invalid from exc
    binding = hashlib.sha256(payload.browser_binding.encode()).hexdigest()
    if (
        not isinstance(flow, dict)
        or not hmac.compare_digest(str(flow.get("state", "")), payload.state)
        or not hmac.compare_digest(str(flow.get("binding", "")), binding)
        or flow.get("user_id") != str(user.id)
        or flow.get("auth_version") != user.auth_version
    ):
        raise invalid
    return flow


async def finish_link(
    session: AsyncSession, user: User, payload: AdsOAuthExchangeIn
) -> AdsConnectionView:
    flow = await _read_flow(user, payload)
    row = await connection_row(session, lock=True)
    values = stored_secrets(row)
    if not row.client_id or not values.get("client_secret"):
        raise AdsRefused(409, "video_ads_client_missing", "OAuth 用戶端未設定，請先儲存")
    site_url = await _site_url(session)
    async with http_client() as http:
        try:
            grant = await exchange_code(
                http,
                client_id=row.client_id,
                client_secret=values["client_secret"],
                code=payload.code,
                verifier=str(flow["verifier"]),
                redirect_uri=redirect_uri(site_url),
            )
            granted_scopes = _scopes(grant.scope)
            if ADS_SCOPE not in granted_scopes or YOUTUBE_READONLY_SCOPE not in granted_scopes:
                raise AdsRefused(
                    422,
                    "video_ads_scope_missing",
                    "Google 同意畫面未勾選 Google Ads 與 YouTube 唯讀權限，請重新連結並全選",
                )
            if grant.refresh_token is None:
                raise AdsRefused(
                    502,
                    "video_ads_no_refresh_token",
                    "Google 沒有核發長期 Refresh Token；請到 Google 帳戶移除存取權後重新連結",
                )
            account_email = await fetch_userinfo_email(http, grant.access_token)
        except AdsUpstreamError as error:
            raise AdsRefused(
                502, "video_ads_exchange_failed", f"Google 拒絕授權：{error.message}"
            ) from error
        except httpx.HTTPError as error:
            raise AdsRefused(502, "video_ads_unreachable", "連不到 Google，請稍後再試") from error

    now = datetime.now(UTC)
    values["refresh_token"] = grant.refresh_token
    _store_secrets(row, values)
    row.scope = grant.scope
    row.account_email = account_email
    row.linked_at = now
    row.linked_by_user_id = user.id
    row.verified_at = now
    row.problem = None
    _admin_audit(
        session,
        user,
        "video_ads_oauth_linked",
        account_email=account_email,
        mcc_customer_id=row.mcc_customer_id,
    )
    await session.commit()
    return view(row, site_url)


async def access_token(session: AsyncSession, http: httpx.AsyncClient) -> str:
    row = await connection_row(session)
    values = stored_secrets(row)
    refresh = values.get("refresh_token")
    if not row.client_id or not values.get("client_secret") or not refresh:
        raise AdsRefused(409, "video_ads_not_linked", "尚未完成 Google Ads 自動化 OAuth 授權")
    try:
        return await refresh_access_token(
            http,
            client_id=row.client_id,
            client_secret=values["client_secret"],
            refresh_token=refresh,
        )
    except AdsAuthorizationLost as error:
        row.problem = LOST_GRANT
        await session.commit()
        raise AdsRefused(409, "video_ads_grant_lost", LOST_GRANT) from error


async def verify(session: AsyncSession) -> AdsConnectionView:
    row = await connection_row(session)
    site_url = await _site_url(session)
    if not linked(row):
        await session.commit()
        return view(row, site_url)
    asked_for = row.linked_at
    async with http_client() as http:
        try:
            token = await access_token(session, http)
            email = await fetch_userinfo_email(http, token)
        except AdsRefused as error:
            if error.code == "video_ads_grant_lost":
                return view(await connection_row(session), site_url)
            raise
        except AdsUpstreamError as error:
            raise AdsRefused(
                502, "video_ads_verify_failed", f"Google 驗證失敗：{error.message}"
            ) from error
        except httpx.HTTPError as error:
            raise AdsRefused(502, "video_ads_unreachable", "連不到 Google，請稍後再試") from error
    row = await connection_row(session, lock=True)
    if not linked(row) or row.linked_at != asked_for:
        await session.commit()
        return view(row, site_url)
    if email:
        row.account_email = email
    row.verified_at = datetime.now(UTC)
    row.problem = None
    await session.commit()
    return view(row, site_url)


async def unlink(session: AsyncSession, user: User) -> tuple[bool, AdsConnectionView]:
    row = await connection_row(session, lock=True)
    values = stored_secrets(row)
    refresh = values.pop("refresh_token", None)
    revoked = True
    if refresh:
        async with http_client() as http:
            revoked = await revoke_token(http, refresh)
    _store_secrets(row, values)
    prev_email = row.account_email
    row.account_email = None
    row.scope = None
    row.linked_at = None
    row.linked_by_user_id = None
    row.verified_at = None
    row.problem = None
    row.autopilot_enabled = False
    _admin_audit(
        session,
        user,
        "video_ads_oauth_unlinked",
        account_email=prev_email,
        revoked=revoked,
    )
    await session.commit()
    return revoked, view(row, await _site_url(session))


# --- Server-side guardrail validators (reused by PR 2 / PR 3 write endpoints) --------------------


def enforce_autopilot_enabled(row: VideoAdsConnection, *, dry_run: bool) -> None:
    if not dry_run and not row.autopilot_enabled:
        raise AdsRefused(
            403,
            "video_ads_autopilot_disabled",
            "後台自動化總開關（Kill Switch）目前關閉，僅允許 dry_run=true 預演",
        )


def enforce_publish_date(row: VideoAdsConnection, published_at: datetime) -> None:
    min_date = row.min_video_publish_date or DEFAULT_MIN_VIDEO_PUBLISH_DATE
    if published_at.date() < min_date:
        raise AdsRefused(
            422,
            "video_ads_video_too_old",
            f"影片發布日期（{published_at.date().isoformat()}）早於選片紅線 {min_date.isoformat()}",
        )


def enforce_country_allowlist(row: VideoAdsConnection, countries: list[str]) -> None:
    allowed = {c.upper() for c in (row.allowed_countries or DEFAULT_ALLOWED_COUNTRIES)}
    blocked = sorted({c.strip().upper() for c in countries if c.strip().upper() not in allowed})
    if blocked:
        raise AdsRefused(
            422,
            "video_ads_country_not_allowed",
            f"投放地區包含非白名單國家：{', '.join(blocked)}",
        )


def enforce_budget_caps(
    row: VideoAdsConnection,
    *,
    requested_daily_twd: int,
    other_enabled_total_twd: int,
) -> None:
    if requested_daily_twd > row.single_campaign_max_daily_twd:
        raise AdsRefused(
            422,
            "video_ads_single_budget_cap_exceeded",
            f"單活動每日預算 {requested_daily_twd} "
            f"超過硬上限 {row.single_campaign_max_daily_twd} TWD",
        )
    if other_enabled_total_twd + requested_daily_twd > row.daily_total_hard_cap_twd:
        raise AdsRefused(
            422,
            "video_ads_total_budget_cap_exceeded",
            f"變更後啟用中總預算 {other_enabled_total_twd + requested_daily_twd} "
            f"超過全帳戶硬上限 {row.daily_total_hard_cap_twd} TWD",
        )
