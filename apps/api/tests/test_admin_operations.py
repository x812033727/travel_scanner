from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.schema as schema_module
from app.admin import operations_router, operations_service
from app.admin.operations_schemas import AdminAuditItem, AdminAuditPage
from app.auth.service import current_user
from app.config import get_settings
from app.database_admin.agent import DatabaseAgentClient
from app.database_admin.schemas import AgentDatabaseOverview, AgentVerifiedBackup
from app.db import Base, get_session
from app.deployments.agent import DeploymentAgentClient
from app.deployments.schemas import AgentOverview, HostTimerStatus
from app.models import AdminAuditLog, User
from app.news_automation.models import NewsSource
from app.problems import AppError, app_error_handler
from app.schema import expected_schema_revision


def test_navigation_registry_has_stable_unique_destinations() -> None:
    ids = [item.id for item in operations_service.NAVIGATION_REGISTRY]
    hrefs = [item.href for item in operations_service.NAVIGATION_REGISTRY]

    assert len(ids) == len(set(ids))
    assert len(hrefs) == len(set(hrefs))
    assert "/admin/database" in hrefs
    assert "/admin/audit" in hrefs
    # The web fallback list has carried /admin/guides since PR #398, but the layout trusts
    # this registry whenever the API answers, so a missing row made the page "forbidden".
    assert "/admin/guides" in hrefs
    assert "/admin/news" in hrefs
    ai_accounts = next(
        item for item in operations_service.NAVIGATION_REGISTRY if item.id == "ai_accounts"
    )
    assert (ai_accounts.href, ai_accounts.capability) == ("/admin/ai-accounts", "settings.read")
    # What is on Google Drive sits beside the database page, for anyone who reads content.
    drive = next(item for item in operations_service.NAVIGATION_REGISTRY if item.id == "drive")
    assert (drive.group, drive.href, drive.capability) == ("system", "/admin/drive", "content.read")
    ids = [item.id for item in operations_service.NAVIGATION_REGISTRY]
    assert ids.index("drive") == ids.index("database") + 1
    news = next(item for item in operations_service.NAVIGATION_REGISTRY if item.id == "news")
    assert news.badge_key == "news_review_pending"
    videos = next(item for item in operations_service.NAVIGATION_REGISTRY if item.id == "videos")
    assert (videos.href, videos.capability, videos.badge_key) == (
        "/admin/videos",
        "content.read",
        "video_reviews_pending",
    )
    assert all(item.href.startswith("/admin") for item in operations_service.NAVIGATION_REGISTRY)


def test_the_sidebar_has_eighteen_entries_and_every_page_keeps_its_address() -> None:
    registry = operations_service.NAVIGATION_REGISTRY
    menus: dict[str, list[str]] = {}
    for item in registry:
        if item.menu:
            menus.setdefault(item.menu, []).append(item.id)

    assert menus == {
        "stays": ["hotels", "travel_services", "partners"],
        "community": ["community", "pet_friendly"],
        "siteContent": ["ui_text", "site_pages"],
        "settings": ["provider_settings", "system_settings", "layout_settings"],
    }
    assert [item.id for item in registry if item.hidden] == ["catalog_review"]
    # One entry for each menu and one for each page outside a menu that is not hidden.
    assert len(menus) + sum(not item.menu and not item.hidden for item in registry) == 18

    ids = [item.id for item in registry]
    for members in menus.values():
        first = ids.index(members[0])
        # The entry sits where its first page is, so the pages of a menu stay together, in
        # one group, and a role that reads one of them reads them all.
        assert ids[first : first + len(members)] == members
        rows = [item for item in registry if item.id in members]
        assert len({item.group for item in rows}) == 1
        assert len({item.capability for item in rows}) == 1
    # A hidden page is not a tab either: nothing would lead to it from the sidebar.
    assert not any(item.hidden and item.menu for item in registry)


def test_audit_metadata_redacts_nested_credentials_and_bounds_values() -> None:
    result = operations_service._safe_audit_metadata(  # noqa: SLF001
        {
            "status": "ok",
            "token": "never expose",
            "nested": {
                "api_secret": "never expose either",
                "detail": "Authorization: Bearer exposed-value " + "x" * 1200,
                "dsn": "postgresql://travel:database-secret@postgres/db",
                "jwt": ("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature0123456789"),
                "assignment": "api-key=exposed-api-key",
            },
            "events": list(range(120)),
        }
    )

    assert result == {
        "status": "ok",
        "nested": {
            "detail": "Authorization: *** " + "x" * 981,
            "dsn": "postgresql://travel:***@postgres/db",
            "jwt": "***",
            "assignment": "api-key=***",
        },
        "events": list(range(100)),
    }


@pytest.mark.parametrize(
    ("action", "metadata", "expected"),
    [
        ("user_roles_updated", {}, "succeeded"),
        ("database.operation.failed", {}, "failed"),
        ("deployment.rolled_back", {}, "failed"),
        ("provider.test", {"result": "failure"}, "failed"),
        ("provider.test", {"result": "success"}, "succeeded"),
        ("provider_connection_tested", {"status": "failed"}, "failed"),
        ("provider_connection_tested", {"status": "success"}, "succeeded"),
    ],
)
def test_audit_result_is_truthful_for_legacy_and_explicit_events(
    action: str, metadata: dict[str, object], expected: str
) -> None:
    assert operations_service._audit_result(action, metadata) == expected  # noqa: SLF001


@pytest.mark.asyncio
async def test_audit_detail_is_sanitized_and_missing_is_404() -> None:
    event_id = uuid4()
    audit = AdminAuditLog(
        id=event_id,
        actor_user_id=None,
        action="provider.test",
        target="provider:maps",
        metadata_json={
            "result": "failure",
            "detail": "visible",
            "access_token": "must-not-leak",
            "nested": {"client_secret": "must-not-leak", "count": 2},
        },
        created_at=datetime.now(UTC),
    )
    result = Mock()
    result.one_or_none.return_value = (audit, "operator@example.com")
    session = AsyncMock()
    session.execute.return_value = result

    item = await operations_service.get_audit_log(session, event_id)

    assert item.result == "failed"
    assert item.actor_email == "operator@example.com"
    assert item.metadata == {"detail": "visible", "nested": {"count": 2}}
    result.one_or_none.return_value = None
    with pytest.raises(AppError) as missing:
        await operations_service.get_audit_log(session, uuid4())
    assert missing.value.status == 404
    assert missing.value.code == "admin_audit_event_not_found"


@pytest.mark.asyncio
async def test_audit_detail_route_requires_audit_capability(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    event_id = uuid4()
    holder = {"user": User(id=uuid4(), email="user@example.com", password_hash="unused")}

    async def override_user() -> User:
        return holder["user"]

    async def override_session() -> Any:
        yield AsyncMock()

    item = AdminAuditItem(
        id=event_id,
        actor_user_id=None,
        actor_email=None,
        action="database.operation.succeeded",
        target="backup:test",
        result="succeeded",
        metadata={},
        created_at=datetime.now(UTC),
    )
    detail = AsyncMock(return_value=item)
    monkeypatch.setattr(operations_router, "get_audit_log", detail)
    application = FastAPI()
    application.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    application.include_router(operations_router.router, prefix="/api/v1")
    application.dependency_overrides[current_user] = override_user
    application.dependency_overrides[get_session] = override_session

    async with AsyncClient(
        transport=ASGITransport(app=application), base_url="http://test"
    ) as client:
        forbidden = await client.get(f"/api/v1/admin/audit/{event_id}")
        assert forbidden.status_code == 403
        holder["user"]._admin_roles_cache = frozenset({"viewer"})  # type: ignore[attr-defined]
        allowed = await client.get(f"/api/v1/admin/audit/{event_id}")

    assert allowed.status_code == 200
    assert allowed.json()["id"] == str(event_id)
    detail.assert_awaited_once()


@pytest.mark.asyncio
async def test_audit_list_rejects_naive_dates_and_normalizes_aware_boundaries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = User(id=uuid4(), email="viewer@example.com", password_hash="unused")
    user._admin_roles_cache = frozenset({"viewer"})  # type: ignore[attr-defined]

    async def override_user() -> User:
        return user

    async def override_session() -> Any:
        yield AsyncMock()

    listing = AsyncMock(return_value=AdminAuditPage(items=[], total=0, page=1, limit=50, pages=0))
    monkeypatch.setattr(operations_router, "list_audit_logs", listing)
    application = FastAPI()
    application.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    application.include_router(operations_router.router, prefix="/api/v1")
    application.dependency_overrides[current_user] = override_user
    application.dependency_overrides[get_session] = override_session

    async with AsyncClient(
        transport=ASGITransport(app=application), base_url="http://test"
    ) as client:
        naive = await client.get("/api/v1/admin/audit?date_from=2026-09-01T00:00:00")
        mixed = await client.get(
            "/api/v1/admin/audit?date_from=2026-09-01T00:00:00&date_to=2026-09-02T00:00:00Z"
        )
        aware = await client.get(
            "/api/v1/admin/audit?date_from=2026-09-01T08:00:00%2B08:00&date_to=2026-09-02T08:00:00%2B08:00"
        )

    assert naive.status_code == 422
    assert naive.json()["code"] == "audit_timezone_required"
    assert mixed.status_code == 422
    assert mixed.json()["code"] == "audit_timezone_required"
    assert aware.status_code == 200
    call = listing.await_args.kwargs
    assert call["date_from"] == datetime(2026, 9, 1, tzinfo=UTC)
    assert call["date_to"] == datetime(2026, 9, 2, tzinfo=UTC)


@pytest.mark.asyncio
async def test_bootstrap_navigation_comes_from_backend_capabilities(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = SimpleNamespace(id=uuid4(), email="db@example.test")
    monkeypatch.setattr(
        operations_service,
        "effective_admin_roles",
        AsyncMock(return_value={"database_operator"}),
    )
    monkeypatch.setattr(
        operations_service,
        "effective_admin_capabilities",
        AsyncMock(
            return_value={
                "admin.access",
                "dashboard.read",
                "database.read",
                "database.maintain",
                "audit.read",
            }
        ),
    )
    monkeypatch.setattr(
        operations_service,
        "pending_counts",
        AsyncMock(return_value={"hotspots_pending": 2}),
    )
    monkeypatch.setattr(
        operations_service,
        "_system_status",
        AsyncMock(return_value={}),
    )

    result = await operations_service.admin_bootstrap(object(), actor)  # type: ignore[arg-type]

    assert result.actor.roles == ["database_operator"]
    assert {item.id for item in result.navigation} == {"dashboard", "database", "audit"}
    assert "users" not in {item.id for item in result.navigation}


@pytest.mark.asyncio
async def test_system_health_uses_live_agents_and_latest_verified_backup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "deployments_enabled", True)
    monkeypatch.setattr(settings, "deploy_admin_emails", "deploy@example.com")
    monkeypatch.setattr(settings, "deploy_agent_hmac_key", "x" * 32)
    monkeypatch.setattr(settings, "deploy_agent_socket", "/run/deployer.sock")
    session = AsyncMock()
    session.scalar.return_value = expected_schema_revision()
    redis = SimpleNamespace(ping=AsyncMock(return_value=True))
    monkeypatch.setattr(operations_service, "get_redis", lambda: redis)
    monkeypatch.setattr(
        DeploymentAgentClient,
        "overview",
        AsyncMock(
            return_value=AgentOverview(
                connected=True,
                deployed_sha="a" * 40,
                target_sha="a" * 40,
                ci_status="success",
            )
        ),
    )
    older = datetime.now(UTC) - timedelta(days=1)
    latest = datetime.now(UTC)
    monkeypatch.setattr(
        DatabaseAgentClient,
        "overview",
        AsyncMock(
            return_value=AgentDatabaseOverview(
                connected=True,
                available=True,
                backups=[
                    AgentVerifiedBackup(
                        backup_name="older.dump",
                        checksum_sha256="a" * 64,
                        size_bytes=100,
                        schema_revision="0068_admin_operations_center",
                        release_sha="a" * 40,
                        source="manual",
                        source_job_id=uuid4(),
                        verified_at=older,
                    ),
                    AgentVerifiedBackup(
                        backup_name="latest.dump",
                        checksum_sha256="b" * 64,
                        size_bytes=200,
                        schema_revision="0068_admin_operations_center",
                        release_sha="a" * 40,
                        source="deployment",
                        source_job_id=uuid4(),
                        verified_at=latest,
                    ),
                ],
            )
        ),
    )

    result = await operations_service._system_status(  # noqa: SLF001
        session, {"deployments_active": 0, "community_jobs_pending": 0}
    )

    assert result["deployment"].status == "healthy"
    assert result["backup"].status == "healthy"
    assert result["backup"].detail is not None
    assert "部署" in result["backup"].detail
    assert latest.strftime("%Y-%m-%d") in result["backup"].detail


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("revision", "status"),
    [
        ("0133_story_followon_budget", "healthy"),
        ("0134_unreviewed_change", "degraded"),
    ],
)
async def test_system_health_uses_exact_rollback_schema_compatibility(
    monkeypatch: pytest.MonkeyPatch, revision: str, status: str
) -> None:
    monkeypatch.setattr(
        schema_module, "expected_schema_revision", lambda: "0132_video_pilot_budget"
    )
    monkeypatch.setattr(
        operations_service, "expected_schema_revision", lambda: "0132_video_pilot_budget"
    )
    monkeypatch.setattr(
        operations_service,
        "get_settings",
        lambda: SimpleNamespace(
            deployments_configured=False,
            deploy_agent_hmac_key="",
            deploy_agent_socket="",
        ),
    )
    monkeypatch.setattr(operations_service, "get_redis", lambda: SimpleNamespace(ping=AsyncMock()))
    session = AsyncMock()
    session.scalar.return_value = revision
    result = await operations_service._system_status(session, {})  # noqa: SLF001
    assert result["database"].status == status


@pytest.mark.asyncio
async def test_system_health_never_turns_missing_agents_into_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "deployments_enabled", True)
    monkeypatch.setattr(settings, "deploy_admin_emails", "deploy@example.com")
    monkeypatch.setattr(settings, "deploy_agent_hmac_key", "x" * 32)
    monkeypatch.setattr(settings, "deploy_agent_socket", "/run/deployer.sock")
    monkeypatch.setattr(settings, "admin_database_maintenance_enabled", True)
    monkeypatch.setattr(settings, "database_admin_emails", "database@example.com")
    session = AsyncMock()
    session.scalar.return_value = expected_schema_revision()
    redis = SimpleNamespace(ping=AsyncMock(return_value=True))
    monkeypatch.setattr(operations_service, "get_redis", lambda: redis)
    missing = AppError(503, "deployment_agent_unavailable", "offline")
    monkeypatch.setattr(
        DeploymentAgentClient,
        "overview",
        AsyncMock(side_effect=missing),
    )
    monkeypatch.setattr(
        DatabaseAgentClient,
        "overview",
        AsyncMock(side_effect=AppError(503, "database_agent_unavailable", "offline")),
    )

    result = await operations_service._system_status(  # noqa: SLF001
        session, {"deployments_active": 0, "community_jobs_pending": 0}
    )

    assert result["deployment"].status == "unavailable"
    assert result["backup"].status == "unavailable"


@pytest.mark.asyncio
async def test_system_health_treats_disconnected_agent_snapshots_as_stale(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "deployments_enabled", True)
    monkeypatch.setattr(settings, "deploy_admin_emails", "deploy@example.com")
    monkeypatch.setattr(settings, "deploy_agent_hmac_key", "x" * 32)
    monkeypatch.setattr(settings, "deploy_agent_socket", "/run/deployer.sock")
    session = AsyncMock()
    session.scalar.return_value = expected_schema_revision()
    monkeypatch.setattr(operations_service, "get_redis", lambda: SimpleNamespace(ping=AsyncMock()))
    monkeypatch.setattr(
        DeploymentAgentClient,
        "overview",
        AsyncMock(return_value=AgentOverview(connected=False)),
    )
    monkeypatch.setattr(
        DatabaseAgentClient,
        "overview",
        AsyncMock(return_value=AgentDatabaseOverview(connected=False, available=False)),
    )

    result = await operations_service._system_status(  # noqa: SLF001
        session, {"deployments_active": 0, "community_jobs_pending": 0}
    )

    assert result["deployment"].status == "unavailable"
    assert result["backup"].status == "unavailable"


class _Counts:
    """A session that answers the one statement of the counts with these numbers."""

    def __init__(self, values: dict[str, int]) -> None:
        self.values = values
        self.statements: list[Any] = []

    async def execute(self, statement: Any) -> Any:
        self.statements.append(statement)
        mapping = Mock()
        mapping.one.return_value = self.values
        result = Mock()
        result.mappings.return_value = mapping
        return result


# The labels of that one statement.
_COUNT_LABELS = (
    "users",
    "hotspots_pending",
    "foods_pending",
    "merchants_pending",
    "guides_pending",
    "hotels_pending",
    "community_jobs_pending",
    "news_review_pending",
    "news_sources_stuck",
    "video_reviews_pending",
    "deployments_active",
    "providers_unhealthy",
)


@pytest.mark.asyncio
async def test_the_videos_badge_takes_in_what_waits_on_the_shorts_tab(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _Counts(
        {**dict.fromkeys(_COUNT_LABELS, 0), "video_reviews_pending": 2, "foods_pending": 1}
    )
    waiting = AsyncMock(return_value=3)
    monkeypatch.setattr(operations_service, "shorts_owner_needs_count", waiting)

    values = await operations_service._live_pending_counts(session)  # type: ignore[arg-type]  # noqa: SLF001

    waiting.assert_awaited_once_with(session)
    assert values["video_reviews_pending"] == 5, "two reviews, and three things on the Shorts tab"
    assert values["pending_total"] == 6


@pytest.mark.asyncio
async def test_stuck_news_sources_are_counted_apart_from_the_pending_reviews(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _Counts(
        {**dict.fromkeys(_COUNT_LABELS, 0), "news_review_pending": 1, "news_sources_stuck": 2}
    )
    monkeypatch.setattr(operations_service, "shorts_owner_needs_count", AsyncMock(return_value=0))

    values = await operations_service._live_pending_counts(session)  # type: ignore[arg-type]  # noqa: SLF001

    assert values["news_sources_stuck"] == 2
    # An incident, not a review: neither the Pending card nor the incidents card counts it.
    assert values["pending_total"] == 1
    assert values["alerts_total"] == 0

    # The count itself, run on a database: enabled sources the scanner reported "stuck".
    stuck = next(
        column
        for column in session.statements[0].selected_columns
        if column.name == "news_sources_stuck"
    )
    engine = create_async_engine("sqlite+aiosqlite://")
    async with engine.begin() as connection:
        await connection.run_sync(
            lambda sync: Base.metadata.create_all(sync, tables=[NewsSource.__table__])
        )
    async with async_sessionmaker(engine)() as database:
        database.add_all(
            NewsSource(
                name=name,
                url=f"https://{name}.example/feed",
                format="rss",
                role="evidence",
                vertical="ai",
                enabled=enabled,
                last_status=status,
            )
            for name, enabled, status in (
                ("refused", True, "stuck"),
                ("challenged", True, "stuck"),
                ("switched-off", False, "stuck"),
                ("timed-out-once", True, "partial"),
                ("fine", True, "succeeded"),
            )
        )
        await database.commit()
        assert await database.scalar(select(stuck)) == 2
    await engine.dispose()


@pytest.mark.asyncio
async def test_the_counts_are_cached_under_a_key_no_older_count_used(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A dict cached under v4 has no news_sources_stuck, so it is never read.
    stored: dict[str, str] = {"admin:operations:pending:v4": '{"video_reviews_pending":1}'}

    async def get(key: str) -> str | None:
        return stored.get(key)

    async def put(key: str, value: str, ex: int) -> None:
        assert ex == 15
        stored[key] = value

    monkeypatch.setattr(operations_service, "get_redis", lambda: SimpleNamespace(get=get, set=put))
    live = AsyncMock(return_value={"video_reviews_pending": 5})
    monkeypatch.setattr(operations_service, "_live_pending_counts", live)

    first = await operations_service.pending_counts(object())  # type: ignore[arg-type]
    second = await operations_service.pending_counts(object())  # type: ignore[arg-type]

    assert first == second == {"video_reviews_pending": 5}
    assert stored["admin:operations:pending:v5"] == '{"video_reviews_pending":5}'
    live.assert_awaited_once()


def _host(**fields: object) -> HostTimerStatus:
    values: dict[str, object] = {
        "reported_at": datetime.now(UTC),
        "responding": True,
        "dry_run": False,
    }
    values.update(fields)
    return HostTimerStatus.model_validate(values)


@pytest.mark.parametrize(
    ("host", "active", "status", "fragment"),
    [
        (_host(reported_at=None, responding=False), 0, "unavailable", "尚未回報"),
        (_host(responding=False), 0, "unavailable", "超過 15 分鐘沒有回報"),
        (_host(paused_reason="deploy of bbbbbbbbbbbb exited 1"), 0, "degraded", "exited 1"),
        (
            _host(
                last_missed_window={
                    "window": "04:30-06:00",
                    "gate": "ci",
                    "sha": "b" * 40,
                    "notified_at": datetime.now(UTC) - timedelta(hours=3),
                }
            ),
            0,
            "degraded",
            "04:30-06:00 結束沒部署（bbbbbbb 卡在 ci）",
        ),
        (
            _host(
                last_missed_window={
                    "window": "04:30-06:00",
                    "gate": "ci",
                    "notified_at": datetime.now(UTC) - timedelta(hours=30),
                }
            ),
            0,
            "healthy",
            "目前版本 aaaaaaa",
        ),
        (_host(), 1, "healthy", "1 個部署進行中"),
        (_host(dry_run=True), 0, "healthy", "（乾跑模式）"),
    ],
)
def test_host_timer_deployment_card_warns_about_what_needs_a_person(
    host: HostTimerStatus, active: int, status: str, fragment: str
) -> None:
    card = operations_service.host_deployment_component(host, "a" * 40, active)
    assert card.status == status
    assert card.detail is not None and fragment in card.detail


@pytest.mark.asyncio
async def test_system_health_reads_the_host_timer_instead_of_the_agent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "deployments_enabled", True)
    monkeypatch.setattr(settings, "deployment_executor", "host_timer")
    monkeypatch.setattr(settings, "deploy_admin_emails", "owner@example.com")
    monkeypatch.setattr(settings, "deploy_agent_hmac_key", None)
    session = AsyncMock()
    session.scalar.return_value = expected_schema_revision()
    redis = SimpleNamespace(ping=AsyncMock(return_value=True))
    monkeypatch.setattr(operations_service, "get_redis", lambda: redis)
    agent = AsyncMock(side_effect=AssertionError("the agent must not be asked"))
    monkeypatch.setattr(DeploymentAgentClient, "overview", agent)
    row = SimpleNamespace(live_sha="c" * 40)
    monkeypatch.setattr(
        operations_service,
        "read_host_status",
        AsyncMock(return_value=(row, _host(paused_reason="deploy exited 2"))),
    )
    result = await operations_service._system_status(  # noqa: SLF001
        session, {"deployments_active": 0, "community_jobs_pending": 0}
    )
    assert result["deployment"].status == "degraded"
    assert result["deployment"].detail == "自動部署已暫停：deploy exited 2"
    agent.assert_not_called()
