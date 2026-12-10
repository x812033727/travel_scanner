"""Tests for Google Ads automation OAuth connection, guardrails, token scopes, and YouTube picks."""

from __future__ import annotations

import importlib.util
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs
from uuid import uuid4

import fakeredis.aioredis
import httpx
import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.auth.service import current_user
from app.config import Settings
from app.db import Base, get_session
from app.models import AdminAuditLog, ProviderConfig, User, VideoToolToken
from app.problems import AppError, app_error_handler
from app.video_ads import admin_api, connection, picks
from app.video_ads.client import (
    ADS_SCOPE,
    ANALYTICS_READONLY_SCOPE,
    SCOPE,
    YOUTUBE_READONLY_SCOPE,
)
from app.video_ads.errors import AdsRefused
from app.video_ads.models import VideoAdsAuditLog, VideoAdsConnection
from app.video_speech import admin_api as speech_api

CLIENT_ID = "911391233123-7353611vurll8s092v2ac18kuoqqmlh4.apps.googleusercontent.com"
CLIENT_SECRET = "GOCSPX-fixture-ads-secret"  # noqa: S105 -- test fixture
DEV_TOKEN = "devtoken-fixture-123456"  # noqa: S105 -- test fixture
SITE = "https://mokaair.example"
BINDING = "b" * 44
NOW = datetime(2026, 12, 2, 12, 0, tzinfo=UTC)


@dataclass
class FakeGoogleAds:
    refresh_token: str = "1//refresh-fixture-token"  # noqa: S105 -- test fixture
    access_token: str = "ya29.access-fixture"  # noqa: S105 -- test fixture
    email: str = "mokaair666@gmail.com"
    granted_scope: str = SCOPE
    fail_refresh: bool = False
    revoked_tokens: list[str] = field(default_factory=list)
    channels: list[dict[str, Any]] = field(default_factory=list)
    playlist_items: dict[str, list[str]] = field(default_factory=dict)
    videos: list[dict[str, Any]] = field(default_factory=list)
    analytics_rows: list[list[Any]] = field(default_factory=list)

    def handle(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://oauth2.googleapis.com/token":
            form = parse_qs(request.content.decode())
            grant_type = form.get("grant_type", [""])[0]
            if grant_type == "authorization_code":
                return httpx.Response(
                    200,
                    json={
                        "access_token": self.access_token,
                        "refresh_token": self.refresh_token,
                        "scope": self.granted_scope,
                        "token_type": "Bearer",
                    },
                )
            if grant_type == "refresh_token":
                if self.fail_refresh:
                    return httpx.Response(
                        400,
                        json={"error": "invalid_grant", "error_description": "Token expired"},
                    )
                return httpx.Response(
                    200,
                    json={"access_token": self.access_token, "token_type": "Bearer"},
                )
        if url == "https://oauth2.googleapis.com/revoke":
            form = parse_qs(request.content.decode())
            self.revoked_tokens.append(form.get("token", [""])[0])
            return httpx.Response(200)
        if url == "https://openidconnect.googleapis.com/v1/userinfo":
            return httpx.Response(200, json={"email": self.email})
        if request.url.host == "www.googleapis.com" and request.url.path == "/youtube/v3/channels":
            return httpx.Response(200, json={"items": self.channels})
        if (
            request.url.host == "www.googleapis.com"
            and request.url.path == "/youtube/v3/playlistItems"
        ):
            pid = request.url.params.get("playlistId", "")
            ids = self.playlist_items.get(pid, [])
            page_size = int(request.url.params.get("maxResults") or 50)
            offset = int(request.url.params.get("pageToken") or 0)
            slice_ids = ids[offset : offset + page_size]
            payload: dict[str, Any] = {
                "items": [{"contentDetails": {"videoId": vid}} for vid in slice_ids]
            }
            if offset + page_size < len(ids):
                payload["nextPageToken"] = str(offset + page_size)
            return httpx.Response(200, json=payload)
        if request.url.host == "www.googleapis.com" and request.url.path == "/youtube/v3/videos":
            wanted = set((request.url.params.get("id") or "").split(","))
            return httpx.Response(
                200,
                json={"items": [v for v in self.videos if v.get("id") in wanted]},
            )
        if (
            request.url.host == "youtubeanalytics.googleapis.com"
            and request.url.path == "/v2/reports"
        ):
            raw_filter = request.url.params.get("filters") or ""
            wanted_ids = (
                set(raw_filter.removeprefix("video==").split(","))
                if raw_filter.startswith("video==")
                else None
            )
            rows = (
                [row for row in self.analytics_rows if row and str(row[0]) in wanted_ids]
                if wanted_ids is not None
                else self.analytics_rows
            )
            return httpx.Response(
                200,
                json={
                    "columnHeaders": [
                        {"name": "video"},
                        {"name": "views"},
                        {"name": "estimatedMinutesWatched"},
                        {"name": "averageViewDuration"},
                        {"name": "averageViewPercentage"},
                        {"name": "subscribersGained"},
                    ],
                    "rows": rows,
                },
            )
        return httpx.Response(404, json={"error": {"message": f"unhandled {url}"}})


@asynccontextmanager
async def open_env(
    monkeypatch: pytest.MonkeyPatch,
    google: FakeGoogleAds,
    *,
    ads_read_access: bool = True,
    ads_operate_access: bool = False,
) -> AsyncIterator[tuple[AsyncClient, async_sessionmaker[AsyncSession], VideoToolToken]]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(
            Base.metadata.create_all,
            tables=[
                User.__table__,
                ProviderConfig.__table__,
                AdminAuditLog.__table__,
                VideoToolToken.__table__,
                VideoAdsConnection.__table__,
                VideoAdsAuditLog.__table__,
            ],
        )
    maker = async_sessionmaker(engine, expire_on_commit=False)
    fake_redis = fakeredis.aioredis.FakeRedis(decode_responses=True)

    monkeypatch.setattr(
        connection,
        "http_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(google.handle)),
    )
    monkeypatch.setattr(connection, "get_redis", lambda: fake_redis)
    monkeypatch.setattr(
        "app.admin.service.get_settings",
        lambda: Settings(
            settings_encryption_key="f" * 44,
            next_public_site_url=SITE,
        ),
    )
    monkeypatch.setattr(
        "app.video_ads.admin_api.enforce_named_rate_limit",
        lambda *args, **kwargs: _noop(),
    )

    owner = User(
        id=uuid4(),
        email="owner@mokaair.example",
        password_hash="x",
        is_active=True,
        auth_version=1,
    )
    owner._admin_roles_cache = frozenset({"owner"})  # type: ignore[attr-defined]
    token = VideoToolToken(
        id=uuid4(),
        name="雲端自動化測試",
        token_hash="a" * 64,
        token_prefix="mkv_ads123",
        created_by_user_id=owner.id,
        ads_read_access=ads_read_access,
        ads_operate_access=ads_operate_access,
    )
    async with maker() as s:
        s.add(owner)
        s.add(token)
        await s.commit()

    app = FastAPI()
    app.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    app.include_router(admin_api.admin_router, prefix="/api/v1")
    app.include_router(admin_api.tool_router, prefix="/api/v1")

    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as s:
            yield s

    async def _user() -> User:
        return owner

    async def _tool() -> VideoToolToken:
        return token

    app.dependency_overrides[get_session] = _session
    app.dependency_overrides[current_user] = _user
    app.dependency_overrides[speech_api.video_tool] = _tool

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, maker, token
    finally:
        await fake_redis.aclose()
        await engine.dispose()


async def _noop() -> None:
    return None


@pytest.mark.asyncio
async def test_admin_settings_oauth_flow_and_secret_isolation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    google = FakeGoogleAds()
    async with open_env(monkeypatch, google) as (client, maker, _token):
        initial = await client.get("/api/v1/admin/video-ads")
        assert initial.status_code == 200
        body = initial.json()
        assert body["configured"] is False
        assert body["linked"] is False
        assert body["autopilot_enabled"] is False
        assert body["redirect_uri"] == f"{SITE}/api/admin-video-ads/callback"
        assert body["min_video_publish_date"] == "2026-11-26"

        saved = await client.put(
            "/api/v1/admin/video-ads",
            json={
                "client_id": CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "developer_token": DEV_TOKEN,
                "mcc_customer_id": "5885174047",
                "gcp_project_number": "911391233123",
                "daily_total_hard_cap_twd": 1200,
                "single_campaign_max_daily_twd": 500,
                "allowed_countries": ["tw", "hk", "jp"],
                "min_video_publish_date": "2026-11-26",
            },
        )
        assert saved.status_code == 200
        saved_json = saved.json()
        assert saved_json["configured"] is True
        assert saved_json["client_secret_set"] is True
        assert saved_json["developer_token_set"] is True
        assert saved_json["mcc_customer_id"] == "588-517-4047"
        assert saved_json["allowed_countries"] == ["TW", "HK", "JP"]
        assert CLIENT_SECRET not in saved.text
        assert DEV_TOKEN not in saved.text

        started = await client.post(
            "/api/v1/admin/video-ads/oauth/start",
            json={"browser_binding": BINDING},
        )
        assert started.status_code == 200
        start_data = started.json()
        assert "accounts.google.com/o/oauth2/v2/auth" in start_data["authorization_url"]
        assert "adwords" in start_data["authorization_url"]

        linked = await client.post(
            "/api/v1/admin/video-ads/oauth/exchange",
            json={
                "flow_id": start_data["flow_id"],
                "state": start_data["state"],
                "code": "auth-code-123",
                "browser_binding": BINDING,
            },
        )
        assert linked.status_code == 200
        linked_json = linked.json()
        assert linked_json["linked"] is True
        assert linked_json["account_email"] == "mokaair666@gmail.com"
        assert linked_json["adwords_granted"] is True
        assert linked_json["youtube_granted"] is True
        assert linked_json["analytics_granted"] is True
        assert google.refresh_token not in linked.text

        verified = await client.post("/api/v1/admin/video-ads/verify")
        assert verified.status_code == 200
        assert verified.json()["verified_at"] is not None

        health = await client.get("/api/v1/video/ads/health?live=true")
        assert health.status_code == 200
        h = health.json()
        assert h["linked"] is True
        assert h["token_valid"] is True
        assert h["token_scopes"] == ["ads:read"]
        assert h["guardrails"]["daily_total_hard_cap_twd"] == 1200
        assert google.refresh_token not in health.text

        unlinked = await client.post("/api/v1/admin/video-ads/unlink")
        assert unlinked.status_code == 200
        assert unlinked.json()["revoked"] is True
        assert unlinked.json()["connection"]["linked"] is False
        assert google.revoked_tokens == [google.refresh_token]

        async with maker() as s:
            row = await s.scalar(select(VideoAdsConnection).where(VideoAdsConnection.id == 1))
            assert row is not None
            assert row.autopilot_enabled is False


@pytest.mark.asyncio
async def test_tool_refuses_without_ads_read_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    google = FakeGoogleAds()
    async with open_env(monkeypatch, google, ads_read_access=False) as (client, _maker, _token):
        res = await client.get("/api/v1/video/ads/health")
        assert res.status_code == 403
        assert res.json()["code"] == "video_tool_token_no_ads_read"

        res_picks = await client.get("/api/v1/video/ads/channels/picks")
        assert res_picks.status_code == 403
        assert res_picks.json()["code"] == "video_tool_token_no_ads_read"


@pytest.mark.asyncio
async def test_channel_picks_filters_pre_redline_and_ranks_by_retention(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    google = FakeGoogleAds(
        channels=[
            {
                "id": "UCR0rRWT4blMDUwEMx-TZ57Q",
                "snippet": {"title": "摩卡說故事 Mokaair"},
                "statistics": {"subscriberCount": "2273", "videoCount": "100"},
                "contentDetails": {"relatedPlaylists": {"uploads": "UUR0rRWT4blMDUwEMx-TZ57Q"}},
            }
        ],
        playlist_items={
            "UUR0rRWT4blMDUwEMx-TZ57Q": ["old_pre_1126", "too_fresh", "winner_1130", "runner_1129"]
        },
        videos=[
            {
                "id": "old_pre_1126",
                "snippet": {"title": "Old Pre-11/26", "publishedAt": "2026-11-24T10:00:00Z"},
                "statistics": {"viewCount": "99999", "likeCount": "500", "commentCount": "50"},
                "contentDetails": {"duration": "PT8M10S"},
                "status": {"privacyStatus": "public"},
            },
            {
                "id": "too_fresh",
                "snippet": {
                    "title": "Published 5h ago",
                    "publishedAt": (NOW - timedelta(hours=5)).isoformat().replace("+00:00", "Z"),
                },
                "statistics": {"viewCount": "500", "likeCount": "10", "commentCount": "1"},
                "contentDetails": {"duration": "PT5M0S"},
                "status": {"privacyStatus": "public"},
            },
            {
                "id": "winner_1130",
                "snippet": {"title": "八角摩卡壺", "publishedAt": "2026-11-30T08:00:00Z"},
                "statistics": {"viewCount": "120", "likeCount": "8", "commentCount": "2"},
                "contentDetails": {"duration": "PT7M20S"},
                "status": {"privacyStatus": "public"},
            },
            {
                "id": "runner_1129",
                "snippet": {"title": "一般新片", "publishedAt": "2026-11-29T08:00:00Z"},
                "statistics": {"viewCount": "400", "likeCount": "4", "commentCount": "0"},
                "contentDetails": {"duration": "PT6M0S"},
                "status": {"privacyStatus": "public"},
            },
        ],
        analytics_rows=[
            ["winner_1130", 118, 250.5, 130.0, 29.4, 4],
            ["runner_1129", 380, 95.0, 45.0, 10.2, 0],
        ],
    )
    async with open_env(monkeypatch, google) as (client, maker, _token):
        await client.put(
            "/api/v1/admin/video-ads",
            json={
                "client_id": CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "min_video_publish_date": "2026-11-26",
            },
        )
        start = (
            await client.post(
                "/api/v1/admin/video-ads/oauth/start", json={"browser_binding": BINDING}
            )
        ).json()
        await client.post(
            "/api/v1/admin/video-ads/oauth/exchange",
            json={
                "flow_id": start["flow_id"],
                "state": start["state"],
                "code": "ok",
                "browser_binding": BINDING,
            },
        )

        # Call picks service with deterministic `now`
        async with maker() as s:
            result = await picks.fetch_channel_picks(s, min_age_hours=24, max_age_days=14, now=NOW)
        assert [p.video_id for p in result.picks] == ["winner_1130", "runner_1129"]
        assert result.picks[0].average_view_percentage == pytest.approx(29.4)
        assert result.picks[0].duration_seconds == 440

        # Also verify HTTP endpoint + audit log entry
        resp = await client.get("/api/v1/video/ads/channels/picks?min_age_hours=0&max_age_days=30")
        assert resp.status_code == 200
        logs = await client.get("/api/v1/video/ads/audit-logs")
        assert logs.status_code == 200
        assert any(entry["action"] == "channels.picks" for entry in logs.json())


@pytest.mark.asyncio
async def test_channel_picks_paginates_past_scheduled_private_uploads(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduled_ids = [f"sched_{i:03d}" for i in range(60)]
    scheduled_videos = [
        {
            "id": vid,
            "snippet": {"title": f"Scheduled {vid}", "publishedAt": "2026-12-01T00:00:00Z"},
            "statistics": {"viewCount": "0", "likeCount": "0", "commentCount": "0"},
            "contentDetails": {"duration": "PT8M0S"},
            "status": {"privacyStatus": "private"},
        }
        for vid in scheduled_ids
    ]
    google = FakeGoogleAds(
        channels=[
            {
                "id": "UCR0rRWT4blMDUwEMx-TZ57Q",
                "snippet": {"title": "摩卡說故事 Mokaair"},
                "statistics": {"subscriberCount": "2300", "videoCount": "64"},
                "contentDetails": {"relatedPlaylists": {"uploads": "UUR0rRWT4blMDUwEMx-TZ57Q"}},
            }
        ],
        playlist_items={
            "UUR0rRWT4blMDUwEMx-TZ57Q": [*scheduled_ids, "public_top", "public_second"]
        },
        videos=[
            *scheduled_videos,
            {
                "id": "public_top",
                "snippet": {"title": "高留存公開片", "publishedAt": "2026-11-30T08:00:00Z"},
                "statistics": {"viewCount": "320", "likeCount": "15", "commentCount": "3"},
                "contentDetails": {"duration": "PT8M30S"},
                "status": {"privacyStatus": "public"},
            },
            {
                "id": "public_second",
                "snippet": {"title": "一般公開片", "publishedAt": "2026-11-29T08:00:00Z"},
                "statistics": {"viewCount": "180", "likeCount": "4", "commentCount": "0"},
                "contentDetails": {"duration": "PT6M15S"},
                "status": {"privacyStatus": "public"},
            },
        ],
        analytics_rows=[
            ["public_top", 310, 820.0, 160.0, 31.5, 6],
            ["public_second", 170, 210.0, 74.0, 19.8, 1],
        ],
    )
    async with open_env(monkeypatch, google) as (client, maker, _token):
        await client.put(
            "/api/v1/admin/video-ads",
            json={
                "client_id": CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "min_video_publish_date": "2026-11-26",
            },
        )
        start = (
            await client.post(
                "/api/v1/admin/video-ads/oauth/start", json={"browser_binding": BINDING}
            )
        ).json()
        await client.post(
            "/api/v1/admin/video-ads/oauth/exchange",
            json={
                "flow_id": start["flow_id"],
                "state": start["state"],
                "code": "ok",
                "browser_binding": BINDING,
            },
        )

        async with maker() as s:
            result = await picks.fetch_channel_picks(s, min_age_hours=24, max_age_days=14, now=NOW)

        assert result.channels[0].analytics_available is True
        assert [p.video_id for p in result.picks] == ["public_top", "public_second"]
        assert result.picks[0].average_view_percentage == pytest.approx(31.5)


def test_server_side_guardrails() -> None:
    row = VideoAdsConnection(
        id=1,
        autopilot_enabled=False,
        daily_total_hard_cap_twd=1200,
        single_campaign_max_daily_twd=500,
        allowed_countries=["TW", "HK", "JP"],
        min_video_publish_date=date(2026, 11, 26),
    )

    # Kill switch blocks live write, allows dry_run
    connection.enforce_autopilot_enabled(row, dry_run=True)
    with pytest.raises(AdsRefused) as exc_ks:
        connection.enforce_autopilot_enabled(row, dry_run=False)
    assert exc_ks.value.status == 403

    # Publish date redline
    connection.enforce_publish_date(row, datetime(2026, 11, 26, 0, 0, tzinfo=UTC))
    with pytest.raises(AdsRefused) as exc_old:
        connection.enforce_publish_date(row, datetime(2026, 11, 25, 23, 59, tzinfo=UTC))
    assert exc_old.value.code == "video_ads_video_too_old"

    # Country allowlist
    connection.enforce_country_allowlist(row, ["TW", "JP"])
    with pytest.raises(AdsRefused) as exc_geo:
        connection.enforce_country_allowlist(row, ["TW", "IN", "BR"])
    assert exc_geo.value.code == "video_ads_country_not_allowed"

    # Budget caps
    connection.enforce_budget_caps(row, requested_daily_twd=500, other_enabled_total_twd=700)
    with pytest.raises(AdsRefused) as exc_single:
        connection.enforce_budget_caps(row, requested_daily_twd=501, other_enabled_total_twd=0)
    assert exc_single.value.code == "video_ads_single_budget_cap_exceeded"
    with pytest.raises(AdsRefused) as exc_total:
        connection.enforce_budget_caps(row, requested_daily_twd=400, other_enabled_total_twd=900)
    assert exc_total.value.code == "video_ads_total_budget_cap_exceeded"


def test_migration_0149_metadata_and_scopes() -> None:
    path = (
        Path(__file__).resolve().parents[1]
        / "migrations"
        / "versions"
        / "0149_video_ads_automation.py"
    )
    spec = importlib.util.spec_from_file_location("m0149", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert len(module.revision) <= 32
    assert module.down_revision == "0148_video_token_flow_access"
    assert ADS_SCOPE in SCOPE
    assert YOUTUBE_READONLY_SCOPE in SCOPE
    assert ANALYTICS_READONLY_SCOPE in SCOPE
