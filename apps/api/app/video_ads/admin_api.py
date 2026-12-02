"""HTTP routers for Google Ads automation (admin settings + scoped video tool proxy)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.service import require_capability
from app.db import get_session
from app.infra import enforce_named_rate_limit
from app.models import User, VideoToolToken
from app.problems import AppError
from app.video_ads import connection, picks
from app.video_ads.client import (
    ADS_SCOPE,
    ANALYTICS_READONLY_SCOPE,
    YOUTUBE_READONLY_SCOPE,
    AdsUpstreamError,
)
from app.video_ads.errors import AdsRefused
from app.video_ads.schemas import (
    AdsAuditLogOut,
    AdsChannelPicksOut,
    AdsConnectionSaveIn,
    AdsConnectionView,
    AdsHealthOut,
    AdsOAuthExchangeIn,
    AdsOAuthStartIn,
    AdsOAuthStartOut,
    AdsUnlinkOut,
)
from app.video_speech.admin_api import VideoTool

Session = Annotated[AsyncSession, Depends(get_session)]
ContentReader = Annotated[User, Depends(require_capability("content.read"))]
SettingsManager = Annotated[User, Depends(require_capability("settings.manage"))]

admin_router = APIRouter(prefix="/admin/video-ads", tags=["admin video ads"])
tool_router = APIRouter(prefix="/video/ads", tags=["video tool"])

PICKS_PER_HOUR = 60
HEALTH_PER_HOUR = 120


@contextmanager
def _answered() -> Iterator[None]:
    try:
        yield
    except AdsRefused as refused:
        raise AppError(refused.status, refused.code, refused.detail) from refused


def _require_ads_read(token: VideoToolToken) -> None:
    if not token.ads_read_access and not token.ads_operate_access:
        raise AppError(
            403,
            "video_tool_token_no_ads_read",
            "這組影片工具權杖沒有 Google Ads 自動化讀取權限；請在後台建立權杖時勾選",
        )


def _require_ads_operate(token: VideoToolToken) -> None:
    if not token.ads_operate_access:
        raise AppError(
            403,
            "video_tool_token_no_ads_operate",
            "這組影片工具權杖沒有 Google Ads 自動化操作權限；請在後台建立權杖時勾選",
        )


def _token_scopes(token: VideoToolToken) -> list[str]:
    scopes: list[str] = []
    if token.ads_read_access or token.ads_operate_access:
        scopes.append("ads:read")
    if token.ads_operate_access:
        scopes.append("ads:operate")
    return scopes


# --- Admin settings & OAuth routes ---------------------------------------------------------------


@admin_router.get("", response_model=AdsConnectionView)
async def read_connection(user: ContentReader, session: Session) -> AdsConnectionView:
    _ = user
    with _answered():
        return await connection.connection_view(session)


@admin_router.put("", response_model=AdsConnectionView)
async def save_settings(
    payload: AdsConnectionSaveIn, user: SettingsManager, session: Session
) -> AdsConnectionView:
    with _answered():
        return await connection.save_settings(session, user, payload)


@admin_router.post("/oauth/start", response_model=AdsOAuthStartOut)
async def start_oauth(
    payload: AdsOAuthStartIn, user: SettingsManager, session: Session
) -> AdsOAuthStartOut:
    with _answered():
        return await connection.start_link(session, user, payload)


@admin_router.post("/oauth/exchange", response_model=AdsConnectionView)
async def finish_oauth(
    payload: AdsOAuthExchangeIn, user: SettingsManager, session: Session
) -> AdsConnectionView:
    with _answered():
        return await connection.finish_link(session, user, payload)


@admin_router.post("/verify", response_model=AdsConnectionView)
async def verify_connection(user: SettingsManager, session: Session) -> AdsConnectionView:
    _ = user
    with _answered():
        return await connection.verify(session)


@admin_router.post("/unlink", response_model=AdsUnlinkOut)
async def unlink_connection(user: SettingsManager, session: Session) -> AdsUnlinkOut:
    with _answered():
        revoked, current = await connection.unlink(session, user)
    return AdsUnlinkOut(revoked=revoked, connection=current)


@admin_router.get("/audit-logs", response_model=list[AdsAuditLogOut])
async def admin_audit_logs(
    user: ContentReader,
    session: Session,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[AdsAuditLogOut]:
    _ = user
    return await connection.list_audit_logs(session, limit=limit)


# --- Tool proxy routes (`Bearer mkv_...`) --------------------------------------------------------


@tool_router.get("/health", response_model=AdsHealthOut)
async def tool_health(
    tool: VideoTool,
    session: Session,
    live: bool = False,
) -> AdsHealthOut:
    _require_ads_read(tool)
    await enforce_named_rate_limit(
        "video_ads_health", str(tool.id), limit=HEALTH_PER_HOUR, window_seconds=3600
    )
    row = await connection.connection_row(session)
    is_linked = connection.linked(row)
    token_valid = False
    problem = row.problem

    if is_linked and live:
        async with connection.http_client() as http:
            try:
                await connection.access_token(session, http)
                token_valid = True
                problem = None
            except AdsRefused as error:
                problem = error.detail
            except (AdsUpstreamError, httpx.HTTPError) as error:
                problem = str(error)[:200]
    elif is_linked:
        token_valid = row.problem is None

    granted = set((row.scope or "").split()) if is_linked else set()
    return AdsHealthOut(
        configured=connection.configured(row),
        linked=is_linked,
        token_valid=token_valid,
        account_email=row.account_email if is_linked else None,
        mcc_customer_id=row.mcc_customer_id,
        gcp_project_number=row.gcp_project_number,
        adwords_granted=ADS_SCOPE in granted,
        youtube_granted=YOUTUBE_READONLY_SCOPE in granted,
        analytics_granted=ANALYTICS_READONLY_SCOPE in granted,
        verified_at=row.verified_at if is_linked else None,
        problem=problem,
        guardrails=connection.guardrails_summary(row),
        token_scopes=_token_scopes(tool),
    )


@tool_router.get("/channels/picks", response_model=AdsChannelPicksOut)
async def tool_channel_picks(
    tool: VideoTool,
    session: Session,
    channel_id: Annotated[str | None, Query(max_length=64)] = None,
    min_age_hours: Annotated[int, Query(ge=0, le=720)] = 48,
    max_age_days: Annotated[int, Query(ge=1, le=90)] = 14,
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> AdsChannelPicksOut:
    _require_ads_read(tool)
    await enforce_named_rate_limit(
        "video_ads_picks", str(tool.id), limit=PICKS_PER_HOUR, window_seconds=3600
    )
    with _answered():
        result = await picks.fetch_channel_picks(
            session,
            channel_id=channel_id,
            min_age_hours=min_age_hours,
            max_age_days=max_age_days,
            limit=limit,
        )
    connection.record_audit_log(
        session,
        token_id=tool.id,
        token_label=tool.name,
        action="channels.picks",
        target_id=channel_id or "all",
        status="ok",
        after_json={
            "channels_count": len(result.channels),
            "picks_count": len(result.picks),
            "min_video_publish_date": result.min_video_publish_date.isoformat(),
        },
    )
    await session.commit()
    return result


@tool_router.get("/audit-logs", response_model=list[AdsAuditLogOut])
async def tool_audit_logs(
    tool: VideoTool,
    session: Session,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[AdsAuditLogOut]:
    _require_ads_read(tool)
    return await connection.list_audit_logs(session, limit=limit)
