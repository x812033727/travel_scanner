"""Tests for Google Ads Scripts Cloud Bridge snapshot sync and guardrail command queue."""

from __future__ import annotations

import importlib.util
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.auth.service import current_user
from app.db import Base, get_session
from app.models import AdminAuditLog, ProviderConfig, User, VideoToolToken
from app.problems import AppError, app_error_handler
from app.video_ads import admin_api
from app.video_ads.models import (
    VideoAdsAuditLog,
    VideoAdsCommand,
    VideoAdsConnection,
    VideoAdsSnapshot,
)
from app.video_speech import admin_api as speech_api

CUSTOMER_ID = "495-821-5456"


async def _noop() -> None:
    return None


@asynccontextmanager
async def open_bridge_env(
    monkeypatch: pytest.MonkeyPatch,
    *,
    ads_read_access: bool = True,
    ads_operate_access: bool = True,
    autopilot_enabled: bool = True,
    daily_cap: int = 1000,
    single_cap: int = 500,
) -> AsyncIterator[tuple[AsyncClient, async_sessionmaker[AsyncSession]]]:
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
                VideoAdsSnapshot.__table__,
                VideoAdsCommand.__table__,
            ],
        )
    maker = async_sessionmaker(engine, expire_on_commit=False)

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
        name="Cloud Bridge Test Token",
        token_hash="b" * 64,
        token_prefix="mkv_brg123",
        created_by_user_id=owner.id,
        ads_read_access=ads_read_access,
        ads_operate_access=ads_operate_access,
    )
    conn_row = VideoAdsConnection(
        id=1,
        mcc_customer_id="588-517-4047",
        gcp_project_number="911391233123",
        autopilot_enabled=autopilot_enabled,
        daily_total_hard_cap_twd=daily_cap,
        single_campaign_max_daily_twd=single_cap,
    )
    async with maker() as s:
        s.add(owner)
        s.add(token)
        s.add(conn_row)
        await s.commit()

    app = FastAPI()
    app.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    app.include_router(admin_api.admin_router, prefix="/api/v1")
    app.include_router(admin_api.tool_router, prefix="/api/v1")

    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_session] = _session
    app.dependency_overrides[current_user] = lambda: owner
    app.dependency_overrides[speech_api.video_tool] = lambda: token

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, maker
    finally:
        await engine.dispose()


def _sample_sync_payload(
    command_results: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    return {
        "customer_id": "4958215456",
        "account_name": "Mokaair CH1",
        "currency_code": "TWD",
        "time_zone": "America/Los_Angeles",
        "today_total_cost": 450.25,
        "campaigns": [
            {
                "campaign_id": "24582307349",
                "name": "摩卡說故事 - 台港 In-Feed",
                "channel_type": "VIDEO",
                "status": "ENABLED",
                "daily_budget_twd": 350.0,
                "end_date": "2026-12-07",
                "today_cost": 150.0,
                "today_impressions": 3200,
                "today_views": 380,
                "last_7d_cost": 300.49,
                "last_7d_views": 763,
                "last_7d_avg_cpv": 0.39,
            },
            {
                "campaign_id": "24587934472",
                "name": "Mokaair 網站轉換測試 (促銷達標用)",
                "channel_type": "SEARCH",
                "status": "ENABLED",
                "daily_budget_twd": 300.0,
                "end_date": "2026-12-06",
                "today_cost": 0.0,
                "today_impressions": 10,
                "today_clicks": 0,
                "all_time_conversions": 0.0,
            },
        ],
        "summary": {"script_version": "2.0"},
        "command_results": command_results or [],
    }


@pytest.mark.asyncio
async def test_bridge_sync_read_enqueue_ack_and_cancel_lifecycle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with open_bridge_env(
        monkeypatch, autopilot_enabled=True, daily_cap=1000, single_cap=500
    ) as (
        client,
        _maker,
    ):
        # 1. Script pushes live snapshot
        sync1 = await client.post("/api/v1/video/ads/bridge/sync", json=_sample_sync_payload())
        assert sync1.status_code == 200
        body1 = sync1.json()
        assert body1["customer_id"] == CUSTOMER_ID
        assert body1["campaigns_recorded"] == 2
        assert body1["pending_commands"] == []

        # 2. Cloud agent reads campaigns snapshot
        camps = await client.get("/api/v1/video/ads/campaigns")
        assert camps.status_code == 200
        accounts = camps.json()["accounts"]
        assert len(accounts) == 1
        assert accounts[0]["customer_id"] == CUSTOMER_ID
        assert len(accounts[0]["campaigns"]) == 2

        # 3. Cloud agent runs dry_run first (does not enqueue)
        dry = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24587934472/status",
            json={"status": "PAUSED", "reason": "Promo unlocked", "dry_run": True},
        )
        assert dry.status_code == 200
        assert dry.json()["dry_run"] is True
        assert dry.json()["queued"] is False
        assert dry.json()["command"] is None

        # 4. Cloud agent queues live pause + budget update + end-date update
        pause = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24587934472/status",
            json={"status": "PAUSED", "reason": "Promo unlocked", "dry_run": False},
        )
        assert pause.status_code == 200
        cmd1_id = pause.json()["command"]["id"]

        budget = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24582307349/budget",
            json={"daily_budget_twd": 450, "reason": "Scale TW/HK winner", "dry_run": False},
        )
        assert budget.status_code == 200
        cmd2_id = budget.json()["command"]["id"]

        end_date = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24582307349/end-date",
            json={"end_date": "2026-12-31", "reason": "Extend test", "dry_run": False},
        )
        assert end_date.status_code == 200
        cmd3_id = end_date.json()["command"]["id"]

        # Cancel cmd3 before next script tick
        cancelled = await client.post(f"/api/v1/video/ads/commands/{cmd3_id}/cancel")
        assert cancelled.status_code == 200
        assert cancelled.json()["status"] == "cancelled"

        # 5. Next script tick pulls only pending commands (cmd1 & cmd2)
        sync2 = await client.post("/api/v1/video/ads/bridge/sync", json=_sample_sync_payload())
        assert sync2.status_code == 200
        pulled_ids = [item["id"] for item in sync2.json()["pending_commands"]]
        assert pulled_ids == [cmd1_id, cmd2_id]

        # 6. Script executes and acknowledges results
        sync3 = await client.post(
            "/api/v1/video/ads/bridge/sync",
            json=_sample_sync_payload(
                command_results=[
                    {"command_id": cmd1_id, "status": "applied", "result": {"status": "PAUSED"}},
                    {
                        "command_id": cmd2_id,
                        "status": "failed",
                        "error_message": "Campaign budget locked",
                    },
                ]
            ),
        )
        assert sync3.status_code == 200
        assert sync3.json()["results_processed"] == 2
        assert sync3.json()["pending_commands"] == []

        cmds = await client.get("/api/v1/video/ads/commands")
        statuses = {row["id"]: row["status"] for row in cmds.json()}
        assert statuses[cmd1_id] == "applied"
        assert statuses[cmd2_id] == "failed"
        assert statuses[cmd3_id] == "cancelled"


@pytest.mark.asyncio
async def test_guardrails_block_kill_switch_budget_caps_and_readonly_tokens(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Kill switch OFF blocks live mutations, allows dry_run, and hides pending commands on sync
    async with open_bridge_env(
        monkeypatch, autopilot_enabled=False, daily_cap=600, single_cap=400
    ) as (
        client,
        _maker,
    ):
        await client.post("/api/v1/video/ads/bridge/sync", json=_sample_sync_payload())
        blocked = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24587934472/status",
            json={
                "status": "PAUSED",
                "reason": "Should fail when kill switch off",
                "dry_run": False,
            },
        )
        assert blocked.status_code == 403
        assert blocked.json()["code"] == "video_ads_autopilot_disabled"

        dry = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24587934472/status",
            json={"status": "PAUSED", "reason": "Dry run allowed", "dry_run": True},
        )
        assert dry.status_code == 200

    # Budget caps enforced against single cap AND sum of other enabled campaigns
    async with open_bridge_env(
        monkeypatch, autopilot_enabled=True, daily_cap=650, single_cap=400
    ) as (
        client,
        _maker,
    ):
        await client.post("/api/v1/video/ads/bridge/sync", json=_sample_sync_payload())
        # Single campaign cap exceeded (> 400)
        over_single = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24582307349/budget",
            json={"daily_budget_twd": 401, "reason": "Too high", "dry_run": False},
        )
        assert over_single.status_code == 422
        assert over_single.json()["code"] == "video_ads_single_budget_cap_exceeded"

        # Total enabled cap exceeded (other enabled = 300 + requested 360 = 660 > 650)
        over_total = await client.post(
            f"/api/v1/video/ads/campaigns/{CUSTOMER_ID}/24582307349/budget",
            json={"daily_budget_twd": 360, "reason": "Over total cap", "dry_run": False},
        )
        assert over_total.status_code == 422
        assert over_total.json()["code"] == "video_ads_total_budget_cap_exceeded"

    # Read-only token can read campaigns/commands but cannot mutate or sync bridge
    async with open_bridge_env(
        monkeypatch, ads_read_access=True, ads_operate_access=False, autopilot_enabled=True
    ) as (client, _maker):
        assert (await client.get("/api/v1/video/ads/campaigns")).status_code == 200
        assert (await client.get("/api/v1/video/ads/commands")).status_code == 200
        sync_denied = await client.post(
            "/api/v1/video/ads/bridge/sync", json=_sample_sync_payload()
        )
        assert sync_denied.status_code == 403
        assert sync_denied.json()["code"] == "video_tool_token_no_ads_operate"


def test_migration_0150_metadata() -> None:
    path = (
        Path(__file__).resolve().parents[1]
        / "migrations"
        / "versions"
        / "0150_video_ads_cloud_bridge.py"
    )
    spec = importlib.util.spec_from_file_location("m0150", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert len(module.revision) <= 32
    assert module.down_revision == "0149_video_ads_automation"
