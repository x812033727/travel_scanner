"""ORM models for Google Ads automation settings and audit logs (migration 0149)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

DEFAULT_ALLOWED_COUNTRIES: list[str] = ["TW", "HK", "JP", "US", "CA", "GB", "AU", "KR"]
DEFAULT_MIN_VIDEO_PUBLISH_DATE = date(2026, 11, 26)
DEFAULT_DAILY_TOTAL_HARD_CAP_TWD = 1200
DEFAULT_SINGLE_CAMPAIGN_MAX_DAILY_TWD = 500


def utcnow() -> datetime:
    return datetime.now(UTC)


def default_allowed_countries() -> list[str]:
    return list(DEFAULT_ALLOWED_COUNTRIES)


class VideoAdsConnection(Base):
    """Encrypted OAuth connection and hard guardrails for Google Ads automation (single row id=1).

    Separate from `video_youtube_connections` because Ads automation runs on its own paid-billing
    GCP project (`mokaair-ads-automation`) and MCC (`588-517-4047`) covering all brand channels,
    while `video_youtube_connections` serves the single-channel upload pipeline.
    """

    __tablename__ = "video_ads_connections"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_video_ads_connection_single"),
        CheckConstraint(
            "daily_total_hard_cap_twd >= 0", name="ck_video_ads_daily_cap_nonnegative"
        ),
        CheckConstraint(
            "single_campaign_max_daily_twd >= 0", name="ck_video_ads_single_cap_nonnegative"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    client_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    secret_config_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    scope: Mapped[str | None] = mapped_column(Text, nullable=True)
    account_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    mcc_customer_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    gcp_project_number: Mapped[str | None] = mapped_column(String(32), nullable=True)
    autopilot_enabled: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false")
    )
    daily_total_hard_cap_twd: Mapped[int] = mapped_column(
        Integer,
        default=DEFAULT_DAILY_TOTAL_HARD_CAP_TWD,
        server_default=text(str(DEFAULT_DAILY_TOTAL_HARD_CAP_TWD)),
    )
    single_campaign_max_daily_twd: Mapped[int] = mapped_column(
        Integer,
        default=DEFAULT_SINGLE_CAMPAIGN_MAX_DAILY_TWD,
        server_default=text(str(DEFAULT_SINGLE_CAMPAIGN_MAX_DAILY_TWD)),
    )
    allowed_countries: Mapped[list[str]] = mapped_column(JSON, default=default_allowed_countries)
    min_video_publish_date: Mapped[date] = mapped_column(
        Date, default=DEFAULT_MIN_VIDEO_PUBLISH_DATE
    )
    linked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    linked_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    problem: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class VideoAdsAuditLog(Base):
    """Immutable audit log of every Google Ads automation action or dry-run."""

    __tablename__ = "video_ads_audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )
    token_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("video_tool_tokens.id", ondelete="SET NULL"), nullable=True
    )
    token_label: Mapped[str] = mapped_column(String(100))
    action: Mapped[str] = mapped_column(String(80), index=True)
    customer_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    target_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    dry_run: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    before_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    after_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(String(32))
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)


class VideoAdsSnapshot(Base):
    """Latest live Google Ads campaign snapshot pushed by the hourly Script Cloud Bridge."""

    __tablename__ = "video_ads_snapshots"

    customer_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    account_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    currency_code: Mapped[str] = mapped_column(
        String(16), default="TWD", server_default=text("'TWD'")
    )
    time_zone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    today_total_cost: Mapped[float] = mapped_column(
        Float, default=0.0, server_default=text("0")
    )
    campaigns_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    summary_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class VideoAdsCommand(Base):
    """Server-guardrail-validated campaign mutation queued for the hourly Google Ads Script."""

    __tablename__ = "video_ads_commands"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'applied', 'failed', 'cancelled')",
            name="ck_video_ads_commands_status",
        ),
        CheckConstraint(
            "action IN ('set_status', 'set_budget', 'set_end_date')",
            name="ck_video_ads_commands_action",
        ),
        Index("ix_video_ads_commands_customer_status", "customer_id", "status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
    token_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("video_tool_tokens.id", ondelete="SET NULL"), nullable=True
    )
    token_label: Mapped[str] = mapped_column(String(100))
    customer_id: Mapped[str] = mapped_column(String(32))
    campaign_id: Mapped[str] = mapped_column(String(64))
    campaign_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    action: Mapped[str] = mapped_column(String(32))
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(24), default="pending", server_default=text("'pending'")
    )
    executed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    result_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
