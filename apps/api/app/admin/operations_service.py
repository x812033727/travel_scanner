from __future__ import annotations

import asyncio
import json
import math
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from redis.exceptions import RedisError
from sqlalchemy import Select, String, func, not_, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.audit_safety import safe_audit_metadata
from app.admin.operations_schemas import (
    AdminAuditItem,
    AdminAuditPage,
    AdminBootstrap,
    AdminBootstrapActor,
    AdminNavigationItem,
    AdminSystemComponent,
)
from app.auth.service import (
    can_database_maintain_user,
    can_deploy_user,
    effective_admin_capabilities,
    effective_admin_roles,
)
from app.community.models import Job
from app.config import get_settings
from app.database_admin.agent import DatabaseAgentClient
from app.deployments.agent import DeploymentAgentClient
from app.deployments.host import EXECUTOR as HOST_EXECUTOR
from app.deployments.host import read_host_status
from app.deployments.schemas import HostTimerStatus
from app.infra import get_redis
from app.models import (
    ACTIVE_DEPLOYMENT_STATUSES,
    AdminAuditLog,
    DeploymentRun,
    FoodMerchant,
    HotspotGuide,
    ProviderHealth,
    TravelFood,
    TravelHotspot,
    TravelServiceProduct,
    User,
    VideoReview,
)
from app.news_automation.models import NewsCandidate, NewsSource
from app.problems import AppError
from app.schema import expected_schema_revision, schema_is_current
from app.video_shorts.overview import owner_needs_count as shorts_owner_needs_count

NAVIGATION_REGISTRY: tuple[AdminNavigationItem, ...] = (
    AdminNavigationItem(
        id="dashboard",
        group="overview",
        href="/admin",
        label_key="dashboard",
        capability="dashboard.read",
    ),
    # First-party travel intel and guides (guide_articles). No badge: ``guides_pending``
    # counts third-party HotspotGuide links, which belong to the hotspots workspace.
    AdminNavigationItem(
        id="guides",
        group="content",
        href="/admin/guides",
        label_key="guides",
        capability="content.read",
    ),
    AdminNavigationItem(
        id="news",
        group="content",
        href="/admin/news",
        label_key="news",
        capability="content.read",
        badge_key="news_review_pending",
    ),
    # The video pipeline's drafts and finished videos, waiting for the owner's decision.
    AdminNavigationItem(
        id="videos",
        group="content",
        href="/admin/videos",
        label_key="videos",
        capability="content.read",
        badge_key="video_reviews_pending",
    ),
    AdminNavigationItem(
        id="hotspots",
        group="content",
        href="/admin/hotspots",
        label_key="hotspots",
        capability="content.read",
        badge_key="hotspots_pending",
    ),
    AdminNavigationItem(
        id="foods",
        group="content",
        href="/admin/foods",
        label_key="foods",
        capability="content.read",
        badge_key="foods_pending",
    ),
    # Pages that share a `menu` are one sidebar entry, and each is a tab of the others; they
    # stay next to each other here and in one group, because the entry sits where its first
    # page is. Every page keeps its own address and capability.
    AdminNavigationItem(
        id="hotels",
        group="content",
        href="/admin/hotels",
        label_key="hotels",
        capability="content.read",
        badge_key="hotels_pending",
        menu="stays",
    ),
    AdminNavigationItem(
        id="travel_services",
        group="content",
        href="/admin/travel-services",
        label_key="travelServices",
        capability="content.read",
        menu="stays",
    ),
    AdminNavigationItem(
        id="partners",
        group="content",
        href="/admin/partners",
        label_key="partners",
        capability="content.read",
        menu="stays",
    ),
    # The log of every AI review run. The runs themselves are started from the AI review
    # section of hotspots and of foods, which link here, so it has no sidebar entry.
    AdminNavigationItem(
        id="catalog_review",
        group="content",
        href="/admin/catalog-review",
        label_key="catalogReview",
        capability="content.read",
        hidden=True,
    ),
    AdminNavigationItem(
        id="community",
        group="community",
        href="/admin/community",
        label_key="community",
        capability="community.read",
        badge_key="community_jobs_pending",
        menu="community",
    ),
    AdminNavigationItem(
        id="pet_friendly",
        group="community",
        href="/admin/pet-friendly",
        label_key="petFriendly",
        capability="community.read",
        menu="community",
    ),
    AdminNavigationItem(
        id="users",
        group="operations",
        href="/admin/users",
        label_key="users",
        capability="users.read",
    ),
    AdminNavigationItem(
        id="analytics",
        group="operations",
        href="/admin/analytics",
        label_key="analytics",
        capability="analytics.read",
    ),
    AdminNavigationItem(
        id="usage_settings",
        group="operations",
        href="/admin/usage-settings",
        label_key="usageSettings",
        capability="settings.read",
    ),
    AdminNavigationItem(
        id="ui_text",
        group="operations",
        href="/admin/ui-text",
        label_key="uiText",
        capability="settings.read",
        menu="siteContent",
    ),
    AdminNavigationItem(
        id="site_pages",
        group="operations",
        href="/admin/site-pages",
        label_key="sitePages",
        capability="settings.read",
        menu="siteContent",
    ),
    AdminNavigationItem(
        id="provider_settings",
        group="system",
        href="/admin/settings",
        label_key="providerSettings",
        capability="settings.read",
        menu="settings",
    ),
    AdminNavigationItem(
        id="system_settings",
        group="system",
        href="/admin/system-settings",
        label_key="systemSettings",
        capability="settings.read",
        menu="settings",
    ),
    AdminNavigationItem(
        id="layout_settings",
        group="system",
        href="/admin/layout-settings",
        label_key="layoutSettings",
        capability="settings.read",
        menu="settings",
    ),
    AdminNavigationItem(
        id="database",
        group="system",
        href="/admin/database",
        label_key="database",
        capability="database.read",
    ),
    # What is on Google Drive beyond one video: backups, rules, index sheets, database dumps.
    AdminNavigationItem(
        id="drive",
        group="system",
        href="/admin/drive",
        label_key="drive",
        capability="content.read",
    ),
    AdminNavigationItem(
        id="deployments",
        group="system",
        href="/admin/deployments",
        label_key="deployments",
        capability="deploy.read",
    ),
    AdminNavigationItem(
        id="audit",
        group="system",
        href="/admin/audit",
        label_key="audit",
        capability="audit.read",
    ),
    # AI settings: the site's AI keys and models (settings.read, like /admin/settings) and
    # the host's subscription accounts, a tab the page shows the owner only because its
    # routes require roles.manage.
    AdminNavigationItem(
        id="ai_accounts",
        group="system",
        href="/admin/ai-accounts",
        label_key="aiAccounts",
        capability="settings.read",
    ),
)


def _scalar_count(model: type[Any], *criteria: Any) -> Any:
    return select(func.count()).select_from(model).where(*criteria).scalar_subquery()


async def _live_pending_counts(session: AsyncSession) -> dict[str, int]:
    # One round trip keeps the operations landing page fast even as domains grow.
    statement = select(
        _scalar_count(User).label("users"),
        _scalar_count(TravelHotspot, TravelHotspot.review_status == "pending").label(
            "hotspots_pending"
        ),
        _scalar_count(TravelFood, TravelFood.review_status == "pending").label("foods_pending"),
        _scalar_count(FoodMerchant, FoodMerchant.review_status == "pending").label(
            "merchants_pending"
        ),
        _scalar_count(HotspotGuide, HotspotGuide.review_status == "pending").label(
            "guides_pending"
        ),
        _scalar_count(
            TravelServiceProduct,
            TravelServiceProduct.kind == "hotel",
            TravelServiceProduct.status == "pending",
        ).label("hotels_pending"),
        _scalar_count(Job, Job.status == "pending").label("community_jobs_pending"),
        # The same statuses as the 待審查 list on /admin/news: candidates waiting for a
        # person's decision. Failed and stopped-before-draft ones have their own list.
        _scalar_count(
            NewsCandidate,
            NewsCandidate.status.in_(("manual_review", "shadow_review")),
        ).label("news_review_pending"),
        # Enabled news sources the scanner reports "stuck": a recent entry has failed on every
        # hourly scan for more than six hours (docs/news-automation.md). An incident, not a
        # review, so it stays out of pending_total.
        _scalar_count(
            NewsSource,
            NewsSource.enabled.is_(True),
            NewsSource.last_status == "stuck",
        ).label("news_sources_stuck"),
        _scalar_count(VideoReview, VideoReview.status == "pending").label("video_reviews_pending"),
        _scalar_count(DeploymentRun, DeploymentRun.status.in_(ACTIVE_DEPLOYMENT_STATUSES)).label(
            "deployments_active"
        ),
        _scalar_count(ProviderHealth, ProviderHealth.status != "healthy").label(
            "providers_unhealthy"
        ),
    )
    values = {
        key: int(value or 0)
        for key, value in (await session.execute(statement)).mappings().one().items()
    }
    # What waits for the owner on the Shorts tab besides reviews: a consent to publish that
    # stopped holding, days of missed slots, files to upload (docs/videos/SHORTS.md).
    values["video_reviews_pending"] += await shorts_owner_needs_count(session)
    values["users_total"] = values["users"]
    values["pending_total"] = sum(
        values[key]
        for key in (
            "hotspots_pending",
            "foods_pending",
            "merchants_pending",
            "guides_pending",
            "hotels_pending",
            "news_review_pending",
            "video_reviews_pending",
        )
    )
    values["jobs_active"] = values["community_jobs_pending"]
    values["alerts_total"] = values["providers_unhealthy"]
    return values


async def pending_counts(session: AsyncSession) -> dict[str, int]:
    redis = get_redis()
    # v3: video_reviews_pending joined the counts; a cached v2 dict would show no badge.
    # v4: that count takes in what waits on the Shorts tab besides reviews.
    # v5: news_sources_stuck joined the counts; a cached v4 dict would hide the alert.
    cache_key = "admin:operations:pending:v5"
    try:
        cached = await redis.get(cache_key)
        if cached:
            parsed = json.loads(cached)
            if isinstance(parsed, dict):
                return {str(key): int(value) for key, value in parsed.items()}
    except (RedisError, ValueError, TypeError):
        pass
    values = await _live_pending_counts(session)
    try:
        await redis.set(cache_key, json.dumps(values, separators=(",", ":")), ex=15)
    except RedisError:
        pass
    return values


# A deploy window that closed without a deploy stays on the overview for a day.
MISSED_WINDOW_SHOWN_FOR = timedelta(hours=24)


def host_deployment_component(
    host: HostTimerStatus, live_sha: str | None, active_runs: int
) -> AdminSystemComponent:
    """The overview's deployment card on the host timer path (DEPLOYMENT_EXECUTOR=host_timer).

    The owner reads failures here (2026-11-16: no webhook, the admin pages are the channel), so
    the card turns red or amber for the three things that need a person: the timer is silent,
    automatic deploys are paused after a failure, or a deploy window closed without deploying.
    """
    if host.reported_at is None:
        return AdminSystemComponent(status="unavailable", detail="主機自動部署排程器尚未回報")
    if not host.responding:
        return AdminSystemComponent(
            status="unavailable", detail="主機自動部署排程器超過 15 分鐘沒有回報"
        )
    if host.paused_reason:
        return AdminSystemComponent(
            status="degraded", detail=f"自動部署已暫停：{host.paused_reason}"[:300]
        )
    missed = host.last_missed_window
    notified = missed.notified_at if missed else None
    if notified is not None and notified.tzinfo is None:
        notified = notified.replace(tzinfo=UTC)
    if missed and notified and datetime.now(UTC) - notified <= MISSED_WINDOW_SHOWN_FOR:
        return AdminSystemComponent(
            status="degraded",
            detail=(
                f"部署時段 {missed.window or ''} 結束沒部署"
                f"（{(missed.sha or '')[:7]} 卡在 {missed.gate or '?'}）"
            ),
        )
    if active_runs:
        return AdminSystemComponent(status="healthy", detail=f"{active_runs} 個部署進行中")
    version = f"目前版本 {(live_sha or 'unknown')[:7]}"
    return AdminSystemComponent(
        status="healthy", detail=f"{version}（乾跑模式）" if host.dry_run else version
    )


async def _system_status(
    session: AsyncSession, pending: dict[str, int]
) -> dict[str, AdminSystemComponent]:
    settings = get_settings()
    current_revision = await session.scalar(text("SELECT version_num FROM alembic_version"))
    expected = expected_schema_revision()
    database = AdminSystemComponent(
        status="healthy" if schema_is_current(current_revision) else "degraded",
        detail=f"schema {current_revision or 'none'} / {expected}",
    )
    try:
        await asyncio.wait_for(get_redis().ping(), timeout=1.5)
        redis = AdminSystemComponent(status="healthy")
    except (TimeoutError, RedisError):
        redis = AdminSystemComponent(status="unavailable", detail="Redis 無法連線")
    providers = AdminSystemComponent(
        status="healthy" if not pending.get("providers_unhealthy") else "degraded",
        detail=(
            None
            if not pending.get("providers_unhealthy")
            else f"{pending['providers_unhealthy']} 個 Provider 需檢查"
        ),
    )
    if not settings.deployments_configured:
        deployment = AdminSystemComponent(status="disabled", detail="部署功能尚未完成設定")
    elif settings.deployment_executor == HOST_EXECUTOR:
        row, host = await read_host_status(session)
        deployment = host_deployment_component(
            host, row.live_sha if row else None, pending.get("deployments_active", 0)
        )
    else:
        try:
            deployment_agent = await DeploymentAgentClient().overview()
        except AppError:
            deployment = AdminSystemComponent(status="unavailable", detail="部署 Agent 無法連線")
        else:
            if not deployment_agent.connected:
                deployment = AdminSystemComponent(
                    status="unavailable", detail="部署 Agent 無法連線"
                )
            else:
                unhealthy_checks = [
                    check for check in deployment_agent.checks if check.status != "ok"
                ]
                deployment = AdminSystemComponent(
                    status="degraded" if unhealthy_checks else "healthy",
                    detail=(
                        f"{pending.get('deployments_active', 0)} 個部署進行中"
                        if pending.get("deployments_active")
                        else (
                            f"{len(unhealthy_checks)} 項主機檢查需注意"
                            if unhealthy_checks
                            else f"目前版本 {(deployment_agent.deployed_sha or 'unknown')[:7]}"
                        )
                    ),
                )
    queued_jobs = pending.get("community_jobs_pending", 0)
    jobs = AdminSystemComponent(
        status="degraded" if queued_jobs >= 100 else "healthy",
        detail=f"{queued_jobs} 個背景工作等待中",
    )
    agent_transport_configured = bool(
        settings.deploy_agent_hmac_key
        and len(settings.deploy_agent_hmac_key) >= 32
        and settings.deploy_agent_socket.startswith("/")
    )
    if not agent_transport_configured:
        backup = AdminSystemComponent(status="disabled", detail="資料庫備份 Agent 尚未設定")
    else:
        try:
            database_agent = await DatabaseAgentClient().overview()
        except AppError:
            backup = AdminSystemComponent(status="unavailable", detail="資料庫備份 Agent 無法連線")
        else:
            latest_backup = max(
                database_agent.backups,
                key=lambda item: item.verified_at,
                default=None,
            )
            if not database_agent.connected or not database_agent.available:
                backup = AdminSystemComponent(
                    status="unavailable", detail="資料庫備份 Agent 尚未就緒"
                )
            elif latest_backup is None:
                backup = AdminSystemComponent(status="degraded", detail="尚無已驗證的資料庫備份")
            else:
                source = "部署" if latest_backup.source == "deployment" else "手動"
                verified_at = latest_backup.verified_at.astimezone(UTC).strftime(
                    "%Y-%m-%d %H:%M UTC"
                )
                backup = AdminSystemComponent(
                    status="healthy",
                    detail=f"最近已驗證備份：{source} / {verified_at}",
                )
    return {
        "database": database,
        "redis": redis,
        "providers": providers,
        "background_jobs": jobs,
        "deployment": deployment,
        "backup": backup,
    }


async def admin_bootstrap(session: AsyncSession, actor: User) -> AdminBootstrap:
    # AsyncSession does not permit concurrent statements on one connection.
    roles = await effective_admin_roles(session, actor)
    capabilities = await effective_admin_capabilities(session, actor)
    pending = await pending_counts(session)
    navigation = [item for item in NAVIGATION_REGISTRY if item.capability in capabilities]
    system = await _system_status(session, pending)
    return AdminBootstrap(
        actor=AdminBootstrapActor(
            id=actor.id,
            email=actor.email,
            roles=sorted(roles),
            capabilities=sorted(capabilities),
        ),
        environment=get_settings().app_env,
        navigation=navigation,
        pending=pending,
        system=system,
        can_deploy=can_deploy_user(actor, roles=roles),
        can_manage_database=can_database_maintain_user(actor, roles=roles),
        generated_at=datetime.now(UTC),
    )


def _audit_query(
    *,
    actor: str | None,
    action: str | None,
    target: str | None,
    result: str | None,
    date_from: datetime | None,
    date_to: datetime | None,
) -> Select[AdminAuditLog, str]:
    statement = select(AdminAuditLog, User.email).outerjoin(
        User, User.id == AdminAuditLog.actor_user_id
    )
    if actor:
        escaped = actor.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        statement = statement.where(
            or_(
                User.email.ilike(f"%{escaped}%", escape="\\"),
                func.cast(AdminAuditLog.actor_user_id, String).ilike(f"%{escaped}%", escape="\\"),
            )
        )
    if action:
        statement = statement.where(AdminAuditLog.action == action)
    if target:
        escaped = target.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        statement = statement.where(AdminAuditLog.target.ilike(f"%{escaped}%", escape="\\"))
    if result:
        stored_result = func.lower(
            func.coalesce(
                AdminAuditLog.metadata_json["result"].as_string(),
                AdminAuditLog.metadata_json["status"].as_string(),
                "",
            )
        )
        failed = or_(
            stored_result.in_(("failed", "failure", "error", "denied")),
            AdminAuditLog.action.ilike("%failed%"),
            AdminAuditLog.action.ilike("%failure%"),
            AdminAuditLog.action.ilike("%denied%"),
            AdminAuditLog.action.ilike("%rolled_back%"),
            AdminAuditLog.action.ilike("%manual_intervention%"),
        )
        statement = statement.where(failed if result == "failed" else not_(failed))
    if date_from:
        statement = statement.where(AdminAuditLog.created_at >= date_from)
    if date_to:
        statement = statement.where(AdminAuditLog.created_at <= date_to)
    return statement


# Compatibility seam for focused tests and any internal imports written before
# the sanitizer became shared with the user-detail endpoint.
_safe_audit_metadata = safe_audit_metadata


def _audit_result(action: str, metadata: dict[str, object]) -> str:
    stored = str(metadata.get("result") or metadata.get("status") or "").lower()
    if stored in {"failed", "failure", "error", "denied"}:
        return "failed"
    if stored in {"succeeded", "success", "ok"}:
        return "succeeded"
    lowered = action.lower()
    if any(
        marker in lowered
        for marker in ("failed", "failure", "denied", "rolled_back", "manual_intervention")
    ):
        return "failed"
    return "succeeded"


def _audit_item(audit: AdminAuditLog, actor_email: str | None) -> AdminAuditItem:
    safe_metadata = safe_audit_metadata(dict(audit.metadata_json or {}))
    metadata = safe_metadata if isinstance(safe_metadata, dict) else {}
    result_value = _audit_result(audit.action, metadata)
    metadata.pop("result", None)
    return AdminAuditItem(
        id=audit.id,
        actor_user_id=audit.actor_user_id,
        actor_email=actor_email,
        action=audit.action,
        target=audit.target,
        result=result_value,
        metadata=metadata,
        created_at=audit.created_at,
    )


async def get_audit_log(session: AsyncSession, event_id: UUID) -> AdminAuditItem:
    row = (
        await session.execute(
            select(AdminAuditLog, User.email)
            .outerjoin(User, User.id == AdminAuditLog.actor_user_id)
            .where(AdminAuditLog.id == event_id)
        )
    ).one_or_none()
    if row is None:
        raise AppError(404, "admin_audit_event_not_found", "找不到這筆稽核事件")
    audit, actor_email = row
    return _audit_item(audit, actor_email)


async def list_audit_logs(
    session: AsyncSession,
    *,
    actor: str | None,
    action: str | None,
    target: str | None,
    result: str | None,
    date_from: datetime | None,
    date_to: datetime | None,
    page: int,
    limit: int,
) -> AdminAuditPage:
    query = _audit_query(
        actor=actor,
        action=action,
        target=target,
        result=result,
        date_from=date_from,
        date_to=date_to,
    )
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    rows = (
        await session.execute(
            query.order_by(AdminAuditLog.created_at.desc(), AdminAuditLog.id.desc())
            .offset((page - 1) * limit)
            .limit(limit)
        )
    ).all()
    items = [_audit_item(audit, email) for audit, email in rows]
    return AdminAuditPage(
        items=items,
        total=total,
        page=page,
        limit=limit,
        pages=max(1, math.ceil(total / limit)),
    )
