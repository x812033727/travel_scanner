from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

# Register the additive community tables with the same metadata as the monolith.
# Community models depend only on Base; Timestamped is defined in that module.
from app.community import models as community_models  # noqa: F401
from app.community import pet_models  # noqa: F401
from app.db import Base
from app.deployments import models as deployment_models  # noqa: F401
from app.guides import models as guide_models  # noqa: F401
from app.video_ads import models as video_ads_models  # noqa: F401
from app.video_budget import models as video_budget_models  # noqa: F401
from app.video_runpod import models as video_runpod_models  # noqa: F401
from app.video_youtube import models as video_youtube_models  # noqa: F401


def utcnow() -> datetime:
    return datetime.now(UTC)


class Timestamped:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class User(Timestamped, Base):
    __tablename__ = "users"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    auth_version: Mapped[int] = mapped_column(Integer, default=1)
    preferred_locale: Mapped[str] = mapped_column(String(16), default="zh-TW")
    preferred_currency: Mapped[str] = mapped_column(String(3), default="TWD", server_default="TWD")
    email_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    suspended_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    suspended_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    suspension_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)


ADMIN_ROLES = (
    "viewer",
    "support",
    "content",
    "operations",
    "database_operator",
    "deployer",
    "owner",
)


class AdminRoleAssignment(Timestamped, Base):
    __tablename__ = "admin_role_assignments"
    __table_args__ = (
        UniqueConstraint("user_id", "role", name="uq_admin_role_assignment_user_role"),
        CheckConstraint(
            "role IN (" + ", ".join(f"'{role}'" for role in ADMIN_ROLES) + ")",
            name="ck_admin_role_assignment_role",
        ),
        CheckConstraint(
            "source IN ('manual', 'legacy_backfill')",
            name="ck_admin_role_assignment_source",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(32), index=True)
    granted_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    source: Mapped[str] = mapped_column(String(32), default="manual")
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class UserAuthIdentity(Timestamped, Base):
    __tablename__ = "user_auth_identities"
    __table_args__ = (
        UniqueConstraint("provider", "subject", name="uq_user_auth_identity_provider_subject"),
        CheckConstraint(
            "provider IN ('google', 'line', 'apple')",
            name="ck_user_auth_identity_provider",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(16), index=True)
    subject: Mapped[str] = mapped_column(String(255))
    provider_email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    refresh_token_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revocation_pending: Mapped[bool] = mapped_column(Boolean, default=False)


class UsagePackage(Timestamped, Base):
    __tablename__ = "usage_packages"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    code: Mapped[str] = mapped_column(String(32), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    localized_names: Mapped[dict[str, str]] = mapped_column(JSON, default=dict, server_default="{}")
    uses: Mapped[int] = mapped_column(Integer)
    price_twd: Mapped[int] = mapped_column(Integer, default=0)
    display_order: Mapped[int] = mapped_column(Integer, default=100, server_default="100")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_featured: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    purchasable: Mapped[bool] = mapped_column(Boolean, default=False)


class UsageOperationCost(Timestamped, Base):
    __tablename__ = "usage_operation_costs"
    __table_args__ = (
        CheckConstraint("uses >= 0 AND uses <= 100", name="ck_usage_operation_cost_range"),
    )
    operation: Mapped[str] = mapped_column(String(64), primary_key=True)
    uses: Mapped[int] = mapped_column(Integer, default=1)
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )


class UsageAccount(Timestamped, Base):
    __tablename__ = "usage_accounts"
    __table_args__ = (
        UniqueConstraint("user_id", name="uq_usage_account_user"),
        CheckConstraint("remaining_uses >= 0", name="ck_usage_account_remaining_nonnegative"),
        CheckConstraint("reserved_uses >= 0", name="ck_usage_account_reserved_nonnegative"),
        CheckConstraint(
            "reserved_uses <= remaining_uses", name="ck_usage_account_reserved_within_balance"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    remaining_uses: Mapped[int] = mapped_column(Integer, default=0)
    reserved_uses: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(32), default="active")


class UsageLedger(Base):
    __tablename__ = "usage_ledger"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "reference", "entry_type", name="uq_ledger_user_reference_type"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    account_id: Mapped[UUID] = mapped_column(ForeignKey("usage_accounts.id"), index=True)
    package_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("usage_packages.id"), nullable=True, index=True
    )
    entry_type: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(32))
    amount: Mapped[int] = mapped_column(Integer)
    balance_after: Mapped[int] = mapped_column(Integer)
    reference: Mapped[str] = mapped_column(String(255), index=True)
    operation: Mapped[str | None] = mapped_column(String(64), nullable=True)
    summary: Mapped[str] = mapped_column(String(255))
    resource_id: Mapped[UUID | None] = mapped_column(nullable=True, index=True)
    unit: Mapped[str] = mapped_column(String(32), default="use")
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class UsageReservation(Timestamped, Base):
    __tablename__ = "usage_reservations"
    __table_args__ = (UniqueConstraint("user_id", "idempotency_key", name="uq_usage_idempotency"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    account_id: Mapped[UUID] = mapped_column(ForeignKey("usage_accounts.id"), index=True)
    idempotency_key: Mapped[str] = mapped_column(String(255))
    operation: Mapped[str] = mapped_column(String(64))
    summary: Mapped[str] = mapped_column(String(255))
    uses: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(32), default="reserved")
    resource_id: Mapped[UUID | None] = mapped_column(nullable=True)


class SearchRequest(Timestamped, Base):
    __tablename__ = "search_requests"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    status: Mapped[str] = mapped_column(String(32), default="processing", index=True)
    progress: Mapped[int] = mapped_column(Integer, default=0)
    operation: Mapped[str] = mapped_column(String(64))
    request_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    warnings_json: Mapped[list[str]] = mapped_column(JSON, default=list)


class FlightStatusLookup(Timestamped, Base):
    __tablename__ = "flight_status_lookups"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    reservation_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("usage_reservations.id"), nullable=True, index=True
    )
    provider: Mapped[str] = mapped_column(String(64), default="flightaware")
    query_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    cache_hit: Mapped[bool] = mapped_column(Boolean, default=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class SearchConstraint(Base):
    __tablename__ = "search_constraints"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    search_id: Mapped[UUID] = mapped_column(
        ForeignKey("search_requests.id", ondelete="CASCADE"), index=True
    )
    key: Mapped[str] = mapped_column(String(64))
    value: Mapped[Any] = mapped_column(JSON)


class SearchJob(Timestamped, Base):
    __tablename__ = "search_jobs"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    search_id: Mapped[UUID] = mapped_column(
        ForeignKey("search_requests.id", ondelete="CASCADE"), index=True
    )
    queue_job_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="queued")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)


class ProviderRequest(Timestamped, Base):
    __tablename__ = "provider_requests"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    search_id: Mapped[UUID] = mapped_column(
        ForeignKey("search_requests.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(64))
    module: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(32), default="started")
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)


class ProviderResponse(Base):
    __tablename__ = "provider_responses"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    provider_request_id: Mapped[UUID] = mapped_column(
        ForeignKey("provider_requests.id", ondelete="CASCADE"), index=True
    )
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class AffiliateClick(Base):
    __tablename__ = "affiliate_clicks"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID | None] = mapped_column(nullable=True, index=True)
    brand: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    service_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    placement: Mapped[str | None] = mapped_column(String(24), nullable=True)
    destination_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # The guide article that placed the button, for clicks that came from one. Our own
    # column: ``sub_id`` is what the partners see, capped at 64 characters and fail-closed
    # on anything but catalog labels, so a slug cannot ride there.
    article_slug: Mapped[str | None] = mapped_column(String(120), nullable=True, index=True)
    search_id: Mapped[UUID | None] = mapped_column(nullable=True, index=True)
    trip_id: Mapped[UUID | None] = mapped_column(nullable=True, index=True)
    offer_id: Mapped[UUID | None] = mapped_column(nullable=True, index=True)
    partner: Mapped[str] = mapped_column(String(64), index=True)
    module: Mapped[str] = mapped_column(String(32), index=True)
    sub_id: Mapped[str] = mapped_column(String(64), index=True)
    destination_summary: Mapped[str] = mapped_column(String(128))
    target_host: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(32), default="redirected")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class TravelServiceProduct(Timestamped, Base):
    __tablename__ = "travel_service_products"
    __table_args__ = (
        CheckConstraint("kind IN ('hotel','transfer','tour','esim')", name="ck_service_kind"),
        CheckConstraint("status IN ('pending','approved','disabled')", name="ck_service_status"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    source_key: Mapped[str] = mapped_column(String(255), unique=True)
    kind: Mapped[str] = mapped_column(String(16), index=True)
    destination_id: Mapped[str] = mapped_column(String(64), index=True)
    title: Mapped[str] = mapped_column(String(255))
    names_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    facts: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    source_url: Mapped[str] = mapped_column(String(2048))
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    hotel_options: Mapped[list[HotelBookingOption]] = relationship(
        lazy="selectin", cascade="all, delete-orphan", passive_deletes=True
    )

    def __init__(self, **kwargs: Any) -> None:
        # Newly-created instances can be returned by Session.get without a SELECT.
        # Initialize the collection so synchronous compatibility projections never lazy-load.
        kwargs.setdefault("hotel_options", [])
        super().__init__(**kwargs)


class HotelBookingOption(Timestamped, Base):
    __tablename__ = "hotel_booking_options"
    __table_args__ = (
        UniqueConstraint("product_id", "provider", name="uq_hotel_option_provider"),
        UniqueConstraint("provider", "url", name="uq_hotel_option_url"),
        UniqueConstraint("provider", "property_id", name="uq_hotel_option_identity"),
        CheckConstraint(
            "status IN ('pending','approved','disabled')", name="ck_hotel_option_status"
        ),
        CheckConstraint(
            "discovery_status IN ('found','not_found','unconfirmed')",
            name="ck_hotel_option_discovery",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    product_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_service_products.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(32))
    url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    property_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    evidence_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    identity_note: Mapped[str] = mapped_column(String(1000), default="")
    discovery_status: Mapped[str] = mapped_column(String(16), default="found")
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    health_status: Mapped[str] = mapped_column(String(16), default="unchecked")
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HotelBookingClick(Base):
    __tablename__ = "hotel_booking_clicks"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    option_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("hotel_booking_options.id", ondelete="SET NULL"), nullable=True
    )
    provider: Mapped[str] = mapped_column(String(32))
    destination_id: Mapped[str] = mapped_column(String(64))
    mode: Mapped[str] = mapped_column(String(16))
    fallback: Mapped[bool] = mapped_column(Boolean, default=False)
    placement: Mapped[str] = mapped_column(String(24))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )


class TravelServiceBrand(Timestamped, Base):
    __tablename__ = "travel_service_brands"
    __table_args__ = (
        UniqueConstraint("channel", "project_id", "code", name="uq_service_brand_channel_project"),
        CheckConstraint(
            "channel IN ('travelpayouts','klook_direct')", name="ck_service_brand_channel"
        ),
        CheckConstraint(
            "channel != 'klook_direct' OR code = 'klook'", name="ck_service_brand_direct_klook"
        ),
        CheckConstraint(
            "approval IN ('unknown','pending','approved','rejected')", name="ck_brand_approval"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    channel: Mapped[str] = mapped_column(
        String(24), default="travelpayouts", server_default="travelpayouts"
    )
    project_id: Mapped[str] = mapped_column(String(32), index=True)
    code: Mapped[str] = mapped_column(String(64))
    approval: Mapped[str] = mapped_column(String(16), default="unknown")
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    version: Mapped[int] = mapped_column(Integer, default=1)
    evidence_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TravelServiceOffer(Timestamped, Base):
    __tablename__ = "travel_service_offers"
    __table_args__ = (
        UniqueConstraint("brand_id", "target_url", name="uq_service_offer_target"),
        CheckConstraint(
            "status IN ('pending','approved','disabled')", name="ck_service_offer_status"
        ),
        CheckConstraint("scope IN ('product','destination')", name="ck_service_offer_scope"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    product_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_service_products.id", ondelete="CASCADE"), index=True
    )
    brand_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_service_brands.id", ondelete="CASCADE"), index=True
    )
    target_url: Mapped[str] = mapped_column(String(2048))
    static_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    verification_context: Mapped[str | None] = mapped_column(String(64), nullable=True)
    scope: Mapped[str] = mapped_column(String(16), default="product")
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class DestinationAffiliateOffer(Timestamped, Base):
    __tablename__ = "destination_affiliate_offers"
    __table_args__ = (
        UniqueConstraint(
            "brand_id",
            "destination_id",
            "module",
            name="uq_destination_affiliate_offer",
        ),
        CheckConstraint(
            "module IN ('flight','hotel','activities','transport','connectivity')",
            name="ck_destination_affiliate_module",
        ),
        CheckConstraint(
            "status IN ('pending','approved','disabled')",
            name="ck_destination_affiliate_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    brand_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_service_brands.id", ondelete="CASCADE"), index=True
    )
    destination_id: Mapped[str] = mapped_column(String(64), index=True)
    module: Mapped[str] = mapped_column(String(32), index=True)
    target_url: Mapped[str] = mapped_column(String(2048))
    static_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    verification_context: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TripServiceSelection(Timestamped, Base):
    __tablename__ = "trip_service_selections"
    __table_args__ = (
        UniqueConstraint("trip_id", "idempotency_key", name="uq_trip_service_operation"),
        UniqueConstraint("trip_id", "product_id", name="uq_trip_service_product"),
        CheckConstraint("status IN ('planned','booked','cancelled')", name="ck_selection_status"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    product_id: Mapped[UUID] = mapped_column(ForeignKey("travel_service_products.id"), index=True)
    item_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("trip_plan_items.id", ondelete="SET NULL"), nullable=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(128))
    request_hash: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16), default="planned")
    details: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class TravelServiceFavorite(Timestamped, Base):
    __tablename__ = "travel_service_favorites"
    __table_args__ = (UniqueConstraint("user_id", "product_id", name="uq_service_favorite"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    product_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_service_products.id", ondelete="CASCADE"), index=True
    )


class TravelServiceConfig(Timestamped, Base):
    __tablename__ = "travel_service_config"
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    version: Mapped[int] = mapped_column(Integer, default=1)


class TravelServiceImport(Timestamped, Base):
    __tablename__ = "travel_service_imports"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    actor_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    source: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default="preview")
    rows_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class AnalyticsEvent(Base):
    __tablename__ = "analytics_events"
    # The vocabulary is validated in app.analytics.service.EVENT_NAMES, not by a CHECK
    # here. As a constraint it made every new event a migration, and it put the deploy
    # in an order that could only break: an API sending a name the database has not
    # been taught yet writes nothing at all (0055_analytics_event_names).
    __table_args__ = (UniqueConstraint("event_id", name="uq_analytics_event_id"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(index=True)
    event_name: Mapped[str] = mapped_column(String(32), index=True)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )
    normalized_path: Mapped[str] = mapped_column(String(128), index=True)
    locale: Mapped[str] = mapped_column(String(16), index=True)
    session_hash: Mapped[str] = mapped_column(String(64), index=True)
    visitor_day_hash: Mapped[str] = mapped_column(String(64), index=True)
    country_code: Mapped[str | None] = mapped_column(String(2), nullable=True, index=True)
    device_type: Mapped[str] = mapped_column(String(16), default="unknown", index=True)
    browser_family: Mapped[str] = mapped_column(String(32), default="unknown")
    os_family: Mapped[str] = mapped_column(String(32), default="unknown")
    referrer_type: Mapped[str] = mapped_column(String(16), default="direct", index=True)
    referrer_host: Mapped[str | None] = mapped_column(String(255), nullable=True)
    utm_source: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    utm_medium: Mapped[str | None] = mapped_column(String(100), nullable=True)
    utm_campaign: Mapped[str | None] = mapped_column(String(100), nullable=True)
    is_authenticated: Mapped[bool] = mapped_column(Boolean, default=False)
    is_bot: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    environment: Mapped[str] = mapped_column(String(16), default="production", index=True)
    properties_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class AnalyticsDailyRollup(Timestamped, Base):
    __tablename__ = "analytics_daily_rollups"
    __table_args__ = (
        UniqueConstraint(
            "day",
            "environment",
            "is_bot",
            "metric",
            "dimension",
            "dimension_value",
            name="uq_analytics_daily_rollup_key",
        ),
        CheckConstraint("value >= 0", name="ck_analytics_daily_rollup_value"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    day: Mapped[date] = mapped_column(Date, index=True)
    environment: Mapped[str] = mapped_column(String(16), default="production", index=True)
    is_bot: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    metric: Mapped[str] = mapped_column(String(32), index=True)
    dimension: Mapped[str] = mapped_column(String(32), index=True)
    dimension_value: Mapped[str] = mapped_column(String(128))
    value: Mapped[int] = mapped_column(Integer, default=0)


class FlightOfferRecord(Timestamped, Base):
    __tablename__ = "flight_offers"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    search_id: Mapped[UUID] = mapped_column(
        ForeignKey("search_requests.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(64))
    provider_offer_id: Mapped[str] = mapped_column(String(128))
    public_offer_id: Mapped[UUID | None] = mapped_column(nullable=True, index=True)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    total_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class FlightSegment(Base):
    __tablename__ = "flight_segments"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    flight_offer_id: Mapped[UUID] = mapped_column(
        ForeignKey("flight_offers.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)


class HotelProperty(Timestamped, Base):
    __tablename__ = "hotel_properties"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    provider: Mapped[str] = mapped_column(String(64))
    provider_hotel_id: Mapped[str] = mapped_column(String(128))
    name: Mapped[str] = mapped_column(String(255))
    data: Mapped[dict[str, Any]] = mapped_column(JSON)


class HotelOfferRecord(Timestamped, Base):
    __tablename__ = "hotel_offers"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    search_id: Mapped[UUID] = mapped_column(
        ForeignKey("search_requests.id", ondelete="CASCADE"), index=True
    )
    hotel_property_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("hotel_properties.id"), nullable=True
    )
    provider: Mapped[str] = mapped_column(String(64))
    provider_offer_id: Mapped[str] = mapped_column(String(128))
    public_offer_id: Mapped[UUID | None] = mapped_column(nullable=True, index=True)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    total_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ActivityOfferRecord(Timestamped, Base):
    __tablename__ = "activity_offers"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    search_id: Mapped[UUID] = mapped_column(
        ForeignKey("search_requests.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(64))
    provider_offer_id: Mapped[str] = mapped_column(String(128))
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class TransportOfferRecord(Timestamped, Base):
    __tablename__ = "transport_offers"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    search_id: Mapped[UUID] = mapped_column(
        ForeignKey("search_requests.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(64))
    provider_offer_id: Mapped[str] = mapped_column(String(128))
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CatalogReviewRun(Timestamped, Base):
    """An administrator's bounded Gemini assessment/discovery snapshot."""

    __tablename__ = "catalog_review_runs"
    __table_args__ = (
        UniqueConstraint("actor_user_id", "idempotency_key", name="uq_catalog_run_idempotency"),
        CheckConstraint(
            "mode IN ('review_pending', 'discover_new', 'enrich_merchants')",
            name="ck_catalog_run_mode",
        ),
        CheckConstraint(
            "status IN ('queued', 'running', 'completed', 'partial', 'failed', 'cancelled')",
            name="ck_catalog_run_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)
    idempotency_key: Mapped[str] = mapped_column(String(128))
    request_hash: Mapped[str] = mapped_column(String(64))
    request_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    mode: Mapped[str] = mapped_column(String(24))
    phase: Mapped[str] = mapped_column(String(32), default="review_pending")
    status: Mapped[str] = mapped_column(String(24), default="queued", index=True)
    model: Mapped[str] = mapped_column(String(128))
    version: Mapped[int] = mapped_column(Integer, default=1)
    usage_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    error_code: Mapped[str | None] = mapped_column(String(100), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    lease_token: Mapped[str | None] = mapped_column(String(64), nullable=True)
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CatalogReviewItem(Timestamped, Base):
    __tablename__ = "catalog_review_items"
    __table_args__ = (
        UniqueConstraint("run_id", "kind", "entity_id", name="uq_catalog_review_entity"),
        CheckConstraint("kind IN ('hotspot', 'food', 'merchant')", name="ck_catalog_review_kind"),
        CheckConstraint(
            "status IN ('pending', 'assessed', 'error', 'applied', 'stale')",
            name="ck_catalog_review_item_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        ForeignKey("catalog_review_runs.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(16))
    entity_id: Mapped[UUID] = mapped_column(index=True)
    phase: Mapped[str] = mapped_column(String(24), default="review_pending")
    name: Mapped[str] = mapped_column(String(255))
    destination_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    snapshot_hash: Mapped[str] = mapped_column(String(64))
    snapshot_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    assessment_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    evidence_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    gaps_json: Mapped[list[str]] = mapped_column(JSON, default=list)
    decision: Mapped[str | None] = mapped_column(String(24), nullable=True)
    reason: Mapped[str] = mapped_column(Text, default="")
    applied_action: Mapped[str | None] = mapped_column(String(24), nullable=True)
    assessed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TravelHotspot(Timestamped, Base):
    __tablename__ = "travel_hotspots"
    __table_args__ = (
        # Three rows once held the literal string 'approved', quotes included, written
        # by a script that did not validate; 0044 repaired them and added this so the
        # column can only hold the vocabulary every filter compares against.
        CheckConstraint(
            "review_status IN ('pending', 'approved', 'rejected', 'disabled')",
            name="ck_travel_hotspot_review_status",
        ),
        CheckConstraint(
            "map_match_status IN ('unverified', 'verified', 'ambiguous', 'disabled')",
            name="ck_travel_hotspot_map_match_status",
        ),
        CheckConstraint(
            "(latitude IS NULL) = (longitude IS NULL)",
            name="ck_travel_hotspot_coordinate_pair",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(255), index=True)
    city_code: Mapped[str] = mapped_column(String(8), index=True)
    destination_id: Mapped[str] = mapped_column(String(64), index=True, default="unknown")
    city_name: Mapped[str] = mapped_column(String(100))
    country_code: Mapped[str] = mapped_column(String(2), index=True)
    country_name: Mapped[str] = mapped_column(String(100))
    category: Mapped[str] = mapped_column(String(32), index=True)
    search_text: Mapped[str] = mapped_column(Text)
    latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    coordinate_source_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    coordinate_source_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    coordinate_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    wikipedia_project: Mapped[str | None] = mapped_column(String(64), nullable=True)
    wikipedia_title: Mapped[str | None] = mapped_column(String(255), nullable=True)
    google_place_id: Mapped[str | None] = mapped_column(
        String(255), nullable=True, unique=True, index=True
    )
    naver_map_url: Mapped[str | None] = mapped_column(String(2048), nullable=True, unique=True)
    map_match_status: Mapped[str] = mapped_column(String(24), default="unverified", index=True)
    map_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    map_verified_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    wikidata_item_id: Mapped[str | None] = mapped_column(
        String(32), nullable=True, unique=True, index=True
    )
    origin: Mapped[str] = mapped_column(String(32), default="curated", index=True)
    review_status: Mapped[str] = mapped_column(String(24), default="approved", index=True)
    review_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    discovery_distance_km: Mapped[Decimal | None] = mapped_column(Numeric(8, 2), nullable=True)
    discovered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    source_urls: Mapped[list[str]] = mapped_column(JSON, default=list)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    is_deep_travel: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    depth_kind: Mapped[str | None] = mapped_column(String(24), nullable=True)
    depth_score: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    # Derived from the coordinates by app.hotspots.areas; recomputed on every collect run.
    area_code: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)


class HotspotFavorite(Timestamped, Base):
    __tablename__ = "hotspot_favorites"
    __table_args__ = (UniqueConstraint("user_id", "hotspot_id", name="uq_hotspot_favorite"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )


class HotspotTheme(Timestamped, Base):
    """Orthogonal tag on a hotspot: a season (賞櫻, 賞楓 …) or a shop type (藥妝, 電器 …).

    ``names_json`` holds one label per site locale. ``months_json`` is the default
    month list of a season theme (empty for a shop type); a link may override it.
    """

    __tablename__ = "hotspot_themes"
    __table_args__ = (
        CheckConstraint("kind IN ('season', 'shop')", name="ck_hotspot_theme_kind"),
        CheckConstraint("source IN ('seed', 'admin')", name="ck_hotspot_theme_source"),
        Index("ix_hotspot_themes_kind_active", "kind", "is_active"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    kind: Mapped[str] = mapped_column(String(16))
    names_json: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    months_json: Mapped[list[int]] = mapped_column(JSON, default=list)
    display_order: Mapped[int] = mapped_column(Integer, default=100)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    source: Mapped[str] = mapped_column(String(16), default="admin")


class HotspotThemeLink(Timestamped, Base):
    """One theme on one hotspot. ``source`` says who put it there; see app.hotspots.themes."""

    __tablename__ = "hotspot_theme_links"
    __table_args__ = (
        UniqueConstraint("hotspot_id", "theme_id", name="uq_hotspot_theme_link"),
        CheckConstraint("source IN ('seed', 'admin', 'ai')", name="ck_hotspot_theme_link_source"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    theme_id: Mapped[UUID] = mapped_column(
        ForeignKey("hotspot_themes.id", ondelete="CASCADE"), index=True
    )
    # Per-hotspot month override (Sapporo's sakura is May, not March); NULL = theme default.
    months_json: Mapped[list[int] | None] = mapped_column(JSON, nullable=True)
    source: Mapped[str] = mapped_column(String(16), default="admin")
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # False is an administrator's tombstone: the seed sync sees the pair exists and
    # leaves it, so a removed seed assignment does not come back on the next run.
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)


class HotspotIntro(Timestamped, Base):
    """First-party introduction paragraph, one per hotspot per locale.

    Readers only ever see ``approved`` rows, in their own locale (zh-CN and zh-TW
    cover each other). The table ships with the themes migration so both features
    take one migration number; the drafting, review and rendering code follows in
    its own change (see docs/hotspot-themes.md).
    """

    __tablename__ = "hotspot_intros"
    __table_args__ = (
        UniqueConstraint("hotspot_id", "locale", name="uq_hotspot_intro_locale"),
        CheckConstraint(
            "locale IN ('en', 'ja', 'ko', 'zh-TW', 'zh-CN')", name="ck_hotspot_intro_locale"
        ),
        CheckConstraint(
            "review_status IN ('pending', 'approved', 'rejected', 'disabled')",
            name="ck_hotspot_intro_review_status",
        ),
        CheckConstraint("source IN ('ai', 'manual')", name="ck_hotspot_intro_source"),
        Index("ix_hotspot_intros_status_locale", "review_status", "locale"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    locale: Mapped[str] = mapped_column(String(16), index=True)
    body: Mapped[str] = mapped_column(Text)
    review_status: Mapped[str] = mapped_column(String(24), default="pending", index=True)
    review_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String(16), default="manual", index=True)
    ai_provider: Mapped[str | None] = mapped_column(String(32), nullable=True)
    ai_model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    generated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class HotspotIntroRun(Timestamped, Base):
    """One AI drafting job for a hotspot's intros; the shape of HotspotGuideAISearchRun
    without the search-only columns, and with Gemini allowed."""

    __tablename__ = "hotspot_intro_runs"
    __table_args__ = (
        UniqueConstraint(
            "actor_user_id", "idempotency_key", name="uq_hotspot_intro_run_idempotency"
        ),
        CheckConstraint(
            "provider IN ('minimax', 'openai', 'anthropic', 'gemini')",
            name="ck_hotspot_intro_run_provider",
        ),
        CheckConstraint(
            "status IN ('queued', 'running', 'partial', 'completed', 'failed')",
            name="ck_hotspot_intro_run_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    actor_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(255))
    requested_locales: Mapped[list[str]] = mapped_column(JSON, default=list)
    provider: Mapped[str] = mapped_column(String(16), index=True)
    model: Mapped[str] = mapped_column(String(128))
    # Replace approved intros too; by default an approved paragraph is left alone.
    force: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    progress: Mapped[int] = mapped_column(Integer, default=0)
    progress_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    usage_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    queue_job_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HotspotPlaceProfile(Timestamped, Base):
    __tablename__ = "hotspot_place_profiles"
    __table_args__ = (
        CheckConstraint(
            "match_status IN ('unmatched', 'pending', 'auto_approved', 'approved', "
            "'rejected', 'failed')",
            name="ck_hotspot_place_profile_match_status",
        ),
        CheckConstraint(
            "place_id_source IN ('none', 'legacy', 'automatic', 'manual')",
            name="ck_hotspot_place_profile_place_id_source",
        ),
        CheckConstraint(
            "website_review_status IN ('none', 'pending', 'auto_approved', 'approved', 'rejected')",
            name="ck_hotspot_place_profile_website_review_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), unique=True, index=True
    )
    place_id_source: Mapped[str] = mapped_column(String(16), default="none")
    match_status: Mapped[str] = mapped_column(String(24), default="unmatched", index=True)
    match_confidence: Mapped[Decimal | None] = mapped_column(Numeric(5, 4), nullable=True)
    match_evidence_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    candidate_place_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    candidate_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    candidate_address: Mapped[str | None] = mapped_column(Text, nullable=True)
    candidate_latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    candidate_longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    manual_official_website_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    manual_official_website_source_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    website_review_status: Mapped[str] = mapped_column(String(24), default="none", index=True)
    google_maps_uri: Mapped[str | None] = mapped_column(Text, nullable=True)
    formatted_address: Mapped[str | None] = mapped_column(Text, nullable=True)
    google_latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    google_longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    opening_hours_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    provider_website_uri: Mapped[str | None] = mapped_column(Text, nullable=True)
    provider_locale: Mapped[str | None] = mapped_column(String(16), nullable=True)
    provider_attributions_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    provider_fetched_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    provider_refresh_after: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    provider_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    review_reason: Mapped[str | None] = mapped_column(Text, nullable=True)


class HotspotPlaceEnrichmentRun(Timestamped, Base):
    __tablename__ = "hotspot_place_enrichment_runs"
    __table_args__ = (
        UniqueConstraint(
            "actor_user_id", "idempotency_key", name="uq_hotspot_place_enrichment_idempotency"
        ),
        CheckConstraint(
            "status IN ('queued', 'running', 'partial', 'completed', 'failed')",
            name="ck_hotspot_place_enrichment_status",
        ),
        CheckConstraint(
            "mode IN ('missing_or_expired', 'force')",
            name="ck_hotspot_place_enrichment_mode",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    actor_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(255))
    mode: Mapped[str] = mapped_column(String(32), default="missing_or_expired")
    scope_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    total_count: Mapped[int] = mapped_column(Integer, default=0)
    processed_count: Mapped[int] = mapped_column(Integer, default=0)
    published_count: Mapped[int] = mapped_column(Integer, default=0)
    pending_count: Mapped[int] = mapped_column(Integer, default=0)
    unmatched_count: Mapped[int] = mapped_column(Integer, default=0)
    failed_count: Mapped[int] = mapped_column(Integer, default=0)
    estimated_google_calls: Mapped[int] = mapped_column(Integer, default=0)
    actual_google_calls: Mapped[int] = mapped_column(Integer, default=0)
    progress_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    error_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TravelFood(Timestamped, Base):
    __tablename__ = "travel_foods"
    __table_args__ = (
        CheckConstraint(
            "food_kind IN ('main', 'noodle_soup', 'street_food', 'dessert', 'drink')",
            name="ck_travel_food_kind",
        ),
        CheckConstraint(
            "review_status IN ('pending', 'approved', 'rejected', 'disabled')",
            name="ck_travel_food_review_status",
        ),
        CheckConstraint("source IN ('seed', 'admin')", name="ck_travel_food_source"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    country_code: Mapped[str] = mapped_column(String(2), index=True)
    local_name: Mapped[str] = mapped_column(String(255))
    romanized_name: Mapped[str] = mapped_column(String(255))
    food_kind: Mapped[str] = mapped_column(String(24), index=True)
    meal_types: Mapped[list[str]] = mapped_column(JSON, default=list)
    ingredient_tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    dietary_notes: Mapped[list[str]] = mapped_column(JSON, default=list)
    search_text: Mapped[str] = mapped_column(Text)
    source_urls: Mapped[list[str]] = mapped_column(JSON, default=list)
    review_status: Mapped[str] = mapped_column(String(24), default="approved", index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    display_order: Mapped[int] = mapped_column(Integer, default=100)
    # Who owns the descriptive fields: ``seed`` rows are kept in step with the catalog by
    # seed-foods, ``admin`` rows belong to whoever edited them and are never rewritten.
    source: Mapped[str] = mapped_column(String(16), default="seed", server_default="seed")


class FoodFavorite(Timestamped, Base):
    __tablename__ = "food_favorites"
    __table_args__ = (UniqueConstraint("user_id", "food_id", name="uq_food_favorite"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_foods.id", ondelete="CASCADE"), index=True
    )


class FoodLocalization(Timestamped, Base):
    __tablename__ = "food_localizations"
    __table_args__ = (
        UniqueConstraint("food_id", "locale", name="uq_food_localization_locale"),
        CheckConstraint(
            "locale IN ('en', 'ja', 'ko', 'zh-TW', 'zh-CN')",
            name="ck_food_localization_locale",
        ),
        CheckConstraint("source IN ('seed', 'admin')", name="ck_food_localization_source"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_foods.id", ondelete="CASCADE"), index=True
    )
    locale: Mapped[str] = mapped_column(String(16), index=True)
    name: Mapped[str] = mapped_column(String(255))
    summary: Mapped[str] = mapped_column(Text)
    # Same ownership rule as the dish row, per (dish, locale): a name an administrator
    # corrected stays corrected, a name the seed wrote follows the seed.
    source: Mapped[str] = mapped_column(String(16), default="seed", server_default="seed")


class FoodDestination(Base):
    __tablename__ = "food_destinations"
    __table_args__ = (UniqueConstraint("food_id", "destination_id", name="uq_food_destination"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_foods.id", ondelete="CASCADE"), index=True
    )
    destination_id: Mapped[str] = mapped_column(String(64), index=True)
    display_order: Mapped[int] = mapped_column(Integer, default=100)


class FoodHotspot(Base):
    __tablename__ = "food_hotspots"
    __table_args__ = (UniqueConstraint("food_id", "hotspot_id", name="uq_food_hotspot"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_foods.id", ondelete="CASCADE"), index=True
    )
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    display_order: Mapped[int] = mapped_column(Integer, default=100)


class FoodMerchant(Timestamped, Base):
    __tablename__ = "food_merchants"
    __table_args__ = (
        CheckConstraint(
            "review_status IN ('pending', 'approved', 'rejected', 'disabled')",
            name="ck_food_merchant_review_status",
        ),
        CheckConstraint(
            "map_match_status IN ('unverified', 'verified', 'ambiguous', 'disabled')",
            name="ck_food_merchant_map_match_status",
        ),
        CheckConstraint(
            "(latitude IS NULL) = (longitude IS NULL)",
            name="ck_food_merchant_coordinate_pair",
        ),
        CheckConstraint(
            "area_source IS NULL OR area_source IN ('seed', 'admin')",
            name="ck_food_merchant_area_source",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    destination_id: Mapped[str] = mapped_column(String(64), index=True)
    country_code: Mapped[str] = mapped_column(String(2), index=True)
    name: Mapped[str] = mapped_column(String(255), index=True)
    local_name: Mapped[str] = mapped_column(String(255))
    # One label per site locale plus the original script (app.localized_names);
    # ``name`` stays the canonical fallback and ``local_name`` the original text.
    names_json: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    address: Mapped[str | None] = mapped_column(Text, nullable=True)
    latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    coordinate_source_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    coordinate_source_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    coordinate_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    google_place_id: Mapped[str | None] = mapped_column(
        String(255), nullable=True, unique=True, index=True
    )
    naver_map_url: Mapped[str | None] = mapped_column(String(2048), nullable=True, unique=True)
    official_website_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    map_identity_metadata: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    official_website_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    map_match_status: Mapped[str] = mapped_column(String(24), default="unverified", index=True)
    review_status: Mapped[str] = mapped_column(String(24), default="pending", index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    verified_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    display_order: Mapped[int] = mapped_column(Integer, default=100)
    # Browsing taxonomy: the sub-city area this merchant sits in, and who set it.
    # ``area_source`` becomes ``admin`` as soon as an administrator touches the area
    # (including clearing it) so the seeder never overrides a deliberate choice.
    area_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("food_areas.id", ondelete="SET NULL"), nullable=True, index=True
    )
    area_source: Mapped[str | None] = mapped_column(String(16), nullable=True)


class FoodMerchantPlatformLink(Timestamped, Base):
    """A manually reviewed, merchant-specific page on a reservation platform."""

    __tablename__ = "food_merchant_platform_links"
    __table_args__ = (
        UniqueConstraint("merchant_id", "provider", name="uq_food_merchant_platform_provider"),
        UniqueConstraint("provider", "canonical_url", name="uq_food_merchant_platform_url"),
        CheckConstraint(
            "status IN ('verified', 'not_found', 'ambiguous', 'disabled')",
            name="ck_food_merchant_platform_status",
        ),
        CheckConstraint(
            "status != 'verified' OR canonical_url IS NOT NULL",
            name="ck_food_merchant_platform_verified_url",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    merchant_id: Mapped[UUID] = mapped_column(
        ForeignKey("food_merchants.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(32), index=True)
    canonical_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    localized_urls_json: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(16), index=True)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    checked_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    review_note: Mapped[str | None] = mapped_column(String(1000), nullable=True)


class FoodMerchantStyle(Timestamped, Base):
    """Editorial style labels, independent of cuisine and merchant publication."""

    __tablename__ = "food_merchant_styles"
    __table_args__ = (
        UniqueConstraint("merchant_id", "style", name="uq_food_merchant_style"),
        CheckConstraint("style IN ('instagrammable', 'artsy')", name="ck_merchant_style"),
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')", name="ck_merchant_style_status"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    merchant_id: Mapped[UUID] = mapped_column(
        ForeignKey("food_merchants.id", ondelete="CASCADE"), index=True
    )
    style: Mapped[str] = mapped_column(String(24))
    status: Mapped[str] = mapped_column(String(16), default="pending")
    evidence_url: Mapped[str] = mapped_column(String(2048))
    evidence_title: Mapped[str] = mapped_column(String(255))
    rationale: Mapped[str] = mapped_column(String(1000))
    checked_on: Mapped[date] = mapped_column(Date)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )


class FoodMerchantFood(Base):
    __tablename__ = "food_merchant_foods"
    __table_args__ = (UniqueConstraint("merchant_id", "food_id", name="uq_food_merchant_food"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    merchant_id: Mapped[UUID] = mapped_column(
        ForeignKey("food_merchants.id", ondelete="CASCADE"), index=True
    )
    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_foods.id", ondelete="CASCADE"), index=True
    )
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    display_order: Mapped[int] = mapped_column(Integer, default=100)


class FoodMerchantSource(Timestamped, Base):
    __tablename__ = "food_merchant_sources"
    __table_args__ = (
        UniqueConstraint(
            "merchant_id", "source_url", "edition_year", name="uq_food_merchant_source"
        ),
        CheckConstraint(
            "source_type IN ('official_tourism', 'merchant_official', 'michelin_licensed', "
            "'merchant_platform')",
            name="ck_food_merchant_source_type",
        ),
        CheckConstraint(
            "source_scope IN ('destination_context', 'merchant_listing', "
            "'merchant_website', 'coordinates')",
            name="ck_food_merchant_source_scope",
        ),
        CheckConstraint(
            "distinction IS NULL OR distinction IN "
            "('three_star', 'two_star', 'one_star', 'green_star', "
            "'bib_gourmand', 'selected')",
            name="ck_food_merchant_distinction",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    merchant_id: Mapped[UUID] = mapped_column(
        ForeignKey("food_merchants.id", ondelete="CASCADE"), index=True
    )
    source_type: Mapped[str] = mapped_column(String(32), index=True)
    source_scope: Mapped[str] = mapped_column(String(32), default="destination_context", index=True)
    source_title: Mapped[str] = mapped_column(String(255))
    source_url: Mapped[str] = mapped_column(String(2048))
    claims_json: Mapped[list[str]] = mapped_column(JSON, default=list)
    edition_year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    distinction: Mapped[str | None] = mapped_column(String(24), nullable=True)
    is_current: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    last_verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class FoodCategory(Timestamped, Base):
    """Site-wide cuisine category with one label per site locale in ``names_json``."""

    __tablename__ = "food_categories"
    __table_args__ = (
        CheckConstraint("source IN ('seed', 'admin')", name="ck_food_category_source"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    names_json: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    display_order: Mapped[int] = mapped_column(Integer, default=100)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    source: Mapped[str] = mapped_column(String(16), default="admin")


class FoodArea(Timestamped, Base):
    """Sub-city area (商圈) used to browse merchants; distinct from food-district hotspots."""

    __tablename__ = "food_areas"
    __table_args__ = (
        CheckConstraint(
            "(latitude IS NULL) = (longitude IS NULL)",
            name="ck_food_area_coordinate_pair",
        ),
        CheckConstraint("source IN ('seed', 'admin')", name="ck_food_area_source"),
        Index("ix_food_areas_destination_active", "destination_id", "is_active"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    destination_id: Mapped[str] = mapped_column(String(64), index=True)
    country_code: Mapped[str] = mapped_column(String(2), index=True)
    names_json: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    match_terms_json: Mapped[list[str]] = mapped_column(JSON, default=list)
    latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    display_order: Mapped[int] = mapped_column(Integer, default=100)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    source: Mapped[str] = mapped_column(String(16), default="admin")


class FoodMerchantCategory(Base):
    __tablename__ = "food_merchant_categories"
    __table_args__ = (
        UniqueConstraint("merchant_id", "category_id", name="uq_food_merchant_category"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    merchant_id: Mapped[UUID] = mapped_column(
        ForeignKey("food_merchants.id", ondelete="CASCADE"), index=True
    )
    category_id: Mapped[UUID] = mapped_column(
        ForeignKey("food_categories.id", ondelete="CASCADE"), index=True
    )
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    display_order: Mapped[int] = mapped_column(Integer, default=100)
    source: Mapped[str] = mapped_column(String(16), default="admin")


class FoodMerchantFavorite(Timestamped, Base):
    __tablename__ = "food_merchant_favorites"
    __table_args__ = (UniqueConstraint("user_id", "merchant_id", name="uq_food_merchant_favorite"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    merchant_id: Mapped[UUID] = mapped_column(
        ForeignKey("food_merchants.id", ondelete="CASCADE"), index=True
    )


class RestaurantPlace(Timestamped, Base):
    """Durable restaurant identity.

    Google Place IDs are the only provider content kept indefinitely. The Maps
    URL is an app-generated value derived from that ID, not a provider response.
    Display fields such as the name, rating and opening hours are fetched live
    and are intentionally absent from this table.
    """

    __tablename__ = "restaurant_places"
    __table_args__ = (
        CheckConstraint(
            "identity_status IN ('unknown', 'active', 'moved', 'not_found')",
            name="ck_restaurant_place_identity_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    google_place_id: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    generated_maps_url: Mapped[str] = mapped_column(String(2048))
    identity_status: Mapped[str] = mapped_column(String(24), default="unknown", index=True)
    successor_place_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    identity_checked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    identity_error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    is_suppressed: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    suppression_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    suppressed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    suppressed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )


class RestaurantFavorite(Timestamped, Base):
    __tablename__ = "restaurant_favorites"
    __table_args__ = (
        UniqueConstraint("user_id", "restaurant_place_id", name="uq_restaurant_favorite"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    restaurant_place_id: Mapped[UUID] = mapped_column(
        ForeignKey("restaurant_places.id", ondelete="CASCADE"), index=True
    )


class RestaurantEditorialProfile(Timestamped, Base):
    """Independently sourced restaurant data owned by Mokaair."""

    __tablename__ = "restaurant_editorial_profiles"
    __table_args__ = (
        CheckConstraint(
            "review_status IN ('pending', 'approved', 'rejected', 'disabled')",
            name="ck_restaurant_editorial_review_status",
        ),
        CheckConstraint(
            "(ride_latitude IS NULL) = (ride_longitude IS NULL)",
            name="ck_restaurant_editorial_coordinate_pair",
        ),
        UniqueConstraint("restaurant_place_id", name="uq_restaurant_editorial_place"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    restaurant_place_id: Mapped[UUID] = mapped_column(
        ForeignKey("restaurant_places.id", ondelete="CASCADE"), index=True
    )
    display_name: Mapped[str] = mapped_column(String(255), index=True)
    local_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    address: Mapped[str | None] = mapped_column(Text, nullable=True)
    official_website_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    ride_latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    ride_longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    review_status: Mapped[str] = mapped_column(String(24), default="pending", index=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    verified_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )


class RestaurantEditorialSource(Timestamped, Base):
    __tablename__ = "restaurant_editorial_sources"
    __table_args__ = (
        CheckConstraint(
            "source_type IN ('merchant_official', 'official_tourism')",
            name="ck_restaurant_editorial_source_type",
        ),
        UniqueConstraint("profile_id", "source_url", name="uq_restaurant_editorial_source_url"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("restaurant_editorial_profiles.id", ondelete="CASCADE"), index=True
    )
    source_type: Mapped[str] = mapped_column(String(32), index=True)
    source_title: Mapped[str] = mapped_column(String(255))
    source_url: Mapped[str] = mapped_column(String(2048))
    claims_json: Mapped[list[str]] = mapped_column(JSON, default=list)
    last_verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class RestaurantScanRun(Timestamped, Base):
    __tablename__ = "restaurant_scan_runs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'partial', 'completed', 'failed', 'quota_paused')",
            name="ck_restaurant_scan_status",
        ),
        CheckConstraint("radius_meters IN (5000, 10000)", name="ck_restaurant_scan_radius"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    actor_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(255), unique=True)
    status: Mapped[str] = mapped_column(String(24), default="queued", index=True)
    radius_meters: Mapped[int] = mapped_column(Integer, default=10_000)
    cells_total: Mapped[int] = mapped_column(Integer, default=1)
    cells_completed: Mapped[int] = mapped_column(Integer, default=0)
    candidate_count: Mapped[int] = mapped_column(Integer, default=0)
    aggregate_calls: Mapped[int] = mapped_column(Integer, default=0)
    details_calls: Mapped[int] = mapped_column(Integer, default=0)
    failure_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    failure_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class RestaurantScanCell(Timestamped, Base):
    __tablename__ = "restaurant_scan_cells"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'split', 'completed', 'partial', 'failed')",
            name="ck_restaurant_scan_cell_status",
        ),
        UniqueConstraint(
            "run_id",
            "center_latitude",
            "center_longitude",
            "radius_meters",
            "depth",
            name="uq_restaurant_scan_cell_geometry",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        ForeignKey("restaurant_scan_runs.id", ondelete="CASCADE"), index=True
    )
    parent_cell_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("restaurant_scan_cells.id", ondelete="CASCADE"), nullable=True, index=True
    )
    status: Mapped[str] = mapped_column(String(24), default="queued", index=True)
    center_latitude: Mapped[Decimal] = mapped_column(Numeric(9, 6))
    center_longitude: Mapped[Decimal] = mapped_column(Numeric(9, 6))
    radius_meters: Mapped[int] = mapped_column(Integer)
    depth: Mapped[int] = mapped_column(Integer, default=0)
    provider_place_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    details_cursor: Mapped[int] = mapped_column(Integer, default=0)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)


class HotspotRestaurantCandidate(Timestamped, Base):
    __tablename__ = "hotspot_restaurant_candidates"
    __table_args__ = (
        UniqueConstraint(
            "hotspot_id", "restaurant_place_id", name="uq_hotspot_restaurant_candidate"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    restaurant_place_id: Mapped[UUID] = mapped_column(
        ForeignKey("restaurant_places.id", ondelete="CASCADE"), index=True
    )
    scan_run_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("restaurant_scan_runs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    discovery_radius_meters: Mapped[int] = mapped_column(Integer, default=10_000)


class HotspotLocalization(Timestamped, Base):
    __tablename__ = "hotspot_localizations"
    __table_args__ = (
        UniqueConstraint("hotspot_id", "locale", name="uq_hotspot_localization_locale"),
        CheckConstraint(
            "locale IN ('en', 'ja', 'ko', 'zh-TW', 'zh-CN')",
            name="ck_hotspot_localization_locale",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    locale: Mapped[str] = mapped_column(String(16), index=True)
    name: Mapped[str] = mapped_column(String(255))
    aliases: Mapped[list[str]] = mapped_column(JSON, default=list)
    search_terms: Mapped[list[str]] = mapped_column(JSON, default=list)


class HotspotGuide(Timestamped, Base):
    __tablename__ = "hotspot_guides"
    __table_args__ = (
        UniqueConstraint("hotspot_id", "canonical_url", name="uq_hotspot_guide_canonical_url"),
        CheckConstraint(
            "content_type IN ('article', 'video')", name="ck_hotspot_guide_content_type"
        ),
        CheckConstraint(
            "locale IN ('en', 'ja', 'ko', 'zh-TW', 'zh-CN')",
            name="ck_hotspot_guide_locale",
        ),
        CheckConstraint(
            "review_status IN ('pending', 'approved', 'rejected', 'disabled')",
            name="ck_hotspot_guide_review_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    content_type: Mapped[str] = mapped_column(String(16), index=True)
    provider: Mapped[str] = mapped_column(String(32), index=True)
    locale: Mapped[str] = mapped_column(String(16), index=True)
    title: Mapped[str] = mapped_column(String(500))
    creator_name: Mapped[str] = mapped_column(String(255))
    canonical_url: Mapped[str] = mapped_column(Text)
    provider_content_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    thumbnail_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    duration_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    view_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    language_confidence: Mapped[Decimal] = mapped_column(Numeric(4, 3), default=1)
    discovery_rank: Mapped[int | None] = mapped_column(Integer, nullable=True)
    review_status: Mapped[str] = mapped_column(String(24), default="pending", index=True)
    review_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    last_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    metadata_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class HotspotGuideClickDaily(Base):
    __tablename__ = "hotspot_guide_click_daily"
    __table_args__ = (
        UniqueConstraint("guide_id", "observed_on", name="uq_hotspot_guide_click_day"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    guide_id: Mapped[UUID] = mapped_column(
        ForeignKey("hotspot_guides.id", ondelete="CASCADE"), index=True
    )
    observed_on: Mapped[date] = mapped_column(Date, index=True)
    unique_opens: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class HotspotGuideBackfillAttempt(Base):
    """One row per (hotspot, locale) the automatic guide backfill has searched.

    ``hotspot_guides`` records what was found; this records what was looked for, so a
    place with genuinely no coverage in a language is not searched again every run.
    """

    __tablename__ = "hotspot_guide_backfill_attempts"
    __table_args__ = (
        UniqueConstraint("hotspot_id", "locale", name="uq_hotspot_guide_backfill_attempt"),
        CheckConstraint(
            "locale IN ('en', 'ja', 'ko', 'zh-TW', 'zh-CN')",
            name="ck_hotspot_guide_backfill_attempt_locale",
        ),
        CheckConstraint(
            "outcome IN ('found', 'nothing')",
            name="ck_hotspot_guide_backfill_attempt_outcome",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    locale: Mapped[str] = mapped_column(String(16), index=True)
    outcome: Mapped[str] = mapped_column(String(16))
    created_count: Mapped[int] = mapped_column(Integer, default=0)
    attempted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class HotspotGuideAISearchRun(Timestamped, Base):
    __tablename__ = "hotspot_guide_ai_search_runs"
    __table_args__ = (
        UniqueConstraint(
            "actor_user_id", "idempotency_key", name="uq_hotspot_guide_ai_search_idempotency"
        ),
        CheckConstraint(
            "provider IN ('minimax', 'openai', 'anthropic', 'gemini')",
            name="ck_hotspot_guide_ai_search_provider",
        ),
        CheckConstraint(
            "depth IN ('economy', 'balanced', 'deep')",
            name="ck_hotspot_guide_ai_search_depth",
        ),
        CheckConstraint(
            "status IN ('queued', 'running', 'partial', 'completed', 'failed')",
            name="ck_hotspot_guide_ai_search_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    actor_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(255))
    requested_locales: Mapped[list[str]] = mapped_column(JSON, default=list)
    content_types: Mapped[list[str]] = mapped_column(JSON, default=list)
    provider: Mapped[str] = mapped_column(String(16), index=True)
    model: Mapped[str] = mapped_column(String(128))
    depth: Mapped[str] = mapped_column(String(16))
    only_missing: Mapped[bool] = mapped_column(Boolean, default=True)
    custom_instructions: Mapped[str | None] = mapped_column(String(500), nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    progress: Mapped[int] = mapped_column(Integer, default=0)
    progress_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    query_plan_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    usage_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    queue_job_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HotspotSignal(Base):
    __tablename__ = "hotspot_signals"
    __table_args__ = (
        UniqueConstraint(
            "hotspot_id",
            "source",
            "metric",
            "observed_on",
            name="uq_hotspot_signal_observation",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    source: Mapped[str] = mapped_column(String(64), index=True)
    metric: Mapped[str] = mapped_column(String(64), index=True)
    value: Mapped[Decimal] = mapped_column(Numeric(18, 4))
    observed_on: Mapped[date] = mapped_column(Date, index=True)
    window_days: Mapped[int] = mapped_column(Integer, default=30)
    source_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_estimate: Mapped[bool] = mapped_column(Boolean, default=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class HotspotRanking(Base):
    __tablename__ = "hotspot_rankings"
    __table_args__ = (
        UniqueConstraint(
            "hotspot_id",
            "scope",
            "scope_key",
            "window_days",
            "observed_on",
            name="uq_hotspot_ranking_snapshot",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    hotspot_id: Mapped[UUID] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="CASCADE"), index=True
    )
    scope: Mapped[str] = mapped_column(String(16), index=True)
    scope_key: Mapped[str] = mapped_column(String(32), index=True)
    window_days: Mapped[int] = mapped_column(Integer, default=30)
    rank: Mapped[int] = mapped_column(Integer)
    score: Mapped[Decimal] = mapped_column(Numeric(6, 2))
    interest_score: Mapped[Decimal] = mapped_column(Numeric(6, 2))
    growth_score: Mapped[Decimal] = mapped_column(Numeric(6, 2))
    quality_score: Mapped[Decimal] = mapped_column(Numeric(6, 2))
    confidence_score: Mapped[Decimal] = mapped_column(Numeric(6, 2))
    observed_on: Mapped[date] = mapped_column(Date, index=True)
    explanation: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    computed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class TripPlan(Timestamped, Base):
    __tablename__ = "trip_plans"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    search_id: Mapped[UUID | None] = mapped_column(ForeignKey("search_requests.id"), nullable=True)
    name: Mapped[str] = mapped_column(String(255))
    # Lifecycle values {planning, ready, travelling, closed} are enforced in
    # Pydantic, not a CHECK, so adding one later is not a migration.
    status: Mapped[str] = mapped_column(
        String(16), default="planning", server_default="planning", index=True
    )
    cover_image_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    mode: Mapped[str] = mapped_column(String(32))
    total_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    version: Mapped[int] = mapped_column(Integer, default=1)
    destination_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    destination_place_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    start_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    timezone: Mapped[str] = mapped_column(String(64), default="UTC")
    route_preference: Mapped[str] = mapped_column(String(32), default="FEWER_TRANSFERS")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The ledger's own budget and currency. total_price stays what it always
    # was: the snapshot of a price search, recomputed by re-pricing and never
    # by hand — mixing the two would make both unexplainable.
    budget_amount: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    cost_currency: Mapped[str] = mapped_column(String(3), default="TWD", server_default="TWD")


class TripPlanItem(Base):
    __tablename__ = "trip_plan_items"
    __table_args__ = (
        CheckConstraint(
            "system_role IS NULL OR system_role IN "
            "('outbound_flight', 'hotel_start', 'lunch', 'dinner', "
            "'hotel_end', 'return_flight')",
            name="ck_trip_plan_item_system_role",
        ),
        UniqueConstraint(
            "trip_plan_id",
            "day_date",
            "system_role",
            name="uq_trip_plan_item_system_role",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    item_type: Mapped[str] = mapped_column(String(32))
    offer_id: Mapped[UUID | None] = mapped_column(nullable=True)
    day_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    position: Mapped[int] = mapped_column(Integer, default=0)
    title: Mapped[str | None] = mapped_column(String(255), nullable=True)
    location_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # {"title": {...}, "location_name": {...}}: five site locales plus the
    # original script for stops copied from the attraction and food catalogs,
    # so the plan re-labels itself when the traveller switches language.
    # Empty for free-text rows; a manual rename drops the map for that field.
    names_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    start_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    end_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    coordinate_source_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    coordinate_source_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    coordinate_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    locked: Mapped[bool] = mapped_column(Boolean, default=False)
    is_estimated: Mapped[bool] = mapped_column(Boolean, default=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    provider_place_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    location_source: Mapped[str | None] = mapped_column(String(32), nullable=True)
    duration_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    fixed_time: Mapped[bool] = mapped_column(Boolean, default=False)
    system_role: Mapped[str | None] = mapped_column(String(24), nullable=True)
    is_skipped: Mapped[bool] = mapped_column(Boolean, default=False)


class TripExpense(Timestamped, Base):
    """One line of a trip's day-by-day ledger.

    Deliberately carries no currency of its own: per-row currencies would make
    the daily and trip totals meaningless without live conversion, and the only
    FX helper here converts *to* TWD only. The whole ledger is denominated in
    TripPlan.cost_currency.
    """

    __tablename__ = "trip_expenses"
    __table_args__ = (
        # Postgres treats NULLs as distinct, so hand-typed rows (source_key
        # NULL) are unconstrained while each seeded source lands exactly once.
        UniqueConstraint("trip_plan_id", "source_key", name="uq_trip_expense_source"),
        CheckConstraint(
            "category IN ('flight', 'lodging', 'transport', 'food', "
            "'activity', 'shopping', 'other')",
            name="ck_trip_expense_category",
        ),
        CheckConstraint("source IN ('manual', 'seeded')", name="ck_trip_expense_source"),
        CheckConstraint("amount >= 0", name="ck_trip_expense_amount"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    day_date: Mapped[date] = mapped_column(Date, index=True)
    label: Mapped[str] = mapped_column(String(120))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    category: Mapped[str] = mapped_column(String(24), default="other")
    source: Mapped[str] = mapped_column(String(16), default="manual")
    source_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    position: Mapped[int] = mapped_column(Integer, default=0)


class TripDayNote(Timestamped, Base):
    """One free-text note per (trip, day).

    Shaped after TripRouteDaySetting: the day grid is the natural key, and a
    day that has never been annotated simply has no row.
    """

    __tablename__ = "trip_day_notes"
    __table_args__ = (UniqueConstraint("trip_plan_id", "day_date", name="uq_trip_day_note"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    day_date: Mapped[date] = mapped_column(Date, index=True)
    notes: Mapped[str] = mapped_column(Text)


class TripPlaceCandidate(Timestamped, Base):
    """A place the traveller pasted in, waiting to be dropped into a day.

    Pasting is not planning: a link lands here until someone decides which day it belongs
    to. When the resolved Place ID matches a hotspot in the catalogue, ``hotspot_id``
    points at it and the row carries the catalogue's names instead of the pasted text.
    """

    __tablename__ = "trip_place_candidates"
    __table_args__ = (
        CheckConstraint(
            "status in ('inbox', 'used', 'dismissed')",
            name="ck_trip_place_candidate_status",
        ),
        Index("ix_trip_place_candidates_trip_status", "trip_plan_id", "status"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    hotspot_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("travel_hotspots.id", ondelete="SET NULL"), nullable=True
    )
    raw_input: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(16), default="text")
    status: Mapped[str] = mapped_column(String(16), default="inbox")
    title: Mapped[str] = mapped_column(String(255))
    location_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    google_place_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    maps_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    latitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    longitude: Mapped[Decimal | None] = mapped_column(Numeric(9, 6), nullable=True)
    names_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class TripRouteDaySetting(Timestamped, Base):
    __tablename__ = "trip_route_day_settings"
    __table_args__ = (
        UniqueConstraint("trip_plan_id", "day_date", name="uq_trip_route_day_setting"),
        CheckConstraint(
            "default_travel_mode IN ('transit', 'walk', 'drive')",
            name="ck_trip_route_day_mode",
        ),
        CheckConstraint(
            "default_buffer_minutes >= 0 AND default_buffer_minutes <= 180",
            name="ck_trip_route_day_buffer",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    day_date: Mapped[date] = mapped_column(Date, index=True)
    default_travel_mode: Mapped[str] = mapped_column(String(16), default="transit")
    default_buffer_minutes: Mapped[int] = mapped_column(Integer, default=10)
    route_preference: Mapped[str] = mapped_column(String(32), default="FEWER_TRANSFERS")
    auto_compute: Mapped[bool] = mapped_column(Boolean, default=True)


class TripRouteSegment(Timestamped, Base):
    __tablename__ = "trip_route_segments"
    __table_args__ = (
        UniqueConstraint(
            "trip_plan_id",
            "from_item_id",
            "to_item_id",
            name="uq_trip_route_segment_pair",
        ),
        CheckConstraint(
            "travel_mode IN ('transit', 'walk', 'drive')",
            name="ck_trip_route_segment_mode",
        ),
        CheckConstraint(
            "buffer_minutes >= 0 AND buffer_minutes <= 180",
            name="ck_trip_route_segment_buffer",
        ),
        CheckConstraint("duration_minutes > 0", name="ck_trip_route_segment_duration"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    day_date: Mapped[date] = mapped_column(Date, index=True)
    from_item_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plan_items.id", ondelete="CASCADE"), index=True
    )
    to_item_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plan_items.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[str] = mapped_column(String(24), default="resolved")
    travel_mode: Mapped[str] = mapped_column(String(16), default="transit")
    is_override: Mapped[bool] = mapped_column(Boolean, default=False)
    provider: Mapped[str] = mapped_column(String(64))
    attribution: Mapped[str] = mapped_column(String(255))
    preference: Mapped[str] = mapped_column(String(32), default="FEWER_TRANSFERS")
    schedule_mode: Mapped[str] = mapped_column(String(24), default="scheduled")
    requested_departure_time: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    departure_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    arrival_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ready_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    duration_minutes: Mapped[int] = mapped_column(Integer)
    buffer_minutes: Mapped[int] = mapped_column(Integer, default=10)
    distance_meters: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fare: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    encoded_polyline: Mapped[str | None] = mapped_column(Text, nullable=True)
    maps_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    provider_route_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    route_option_rank: Mapped[int | None] = mapped_column(Integer, nullable=True)
    steps: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    details_available: Mapped[list[str]] = mapped_column(JSON, default=list)
    warnings: Mapped[list[str]] = mapped_column(JSON, default=list)
    manual_note: Mapped[str | None] = mapped_column(String(255), nullable=True)
    generated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TripShare(Timestamped, Base):
    __tablename__ = "trip_shares"
    __table_args__ = (UniqueConstraint("trip_plan_id", name="uq_trip_share_trip"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class OptimizationScoreRecord(Base):
    __tablename__ = "optimization_scores"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    profile: Mapped[str] = mapped_column(String(32))
    total_score: Mapped[Decimal] = mapped_column(Numeric(8, 4))
    components: Mapped[dict[str, Any]] = mapped_column(JSON)


class PriceComponentRecord(Base):
    __tablename__ = "price_components"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    trip_plan_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_plans.id", ondelete="CASCADE"), index=True
    )
    category: Mapped[str] = mapped_column(String(64))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    confidence: Mapped[str] = mapped_column(String(16))


class PriceSnapshot(Base):
    __tablename__ = "price_snapshots"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    resource_type: Mapped[str] = mapped_column(String(32))
    resource_id: Mapped[UUID] = mapped_column(index=True)
    price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class PriceAlert(Timestamped, Base):
    __tablename__ = "price_alerts"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "resource_type", "resource_id", name="uq_price_alert_user_resource"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    resource_type: Mapped[str] = mapped_column(String(32))
    resource_id: Mapped[UUID] = mapped_column(index=True)
    target_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    provider: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    monitoring_mode: Mapped[str] = mapped_column(String(24), default="manual_only", index=True)
    monitoring_status: Mapped[str] = mapped_column(String(32), default="manual_only", index=True)
    monitor_key: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    baseline_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    last_observed_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    last_notified_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    next_check_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    armed: Mapped[bool] = mapped_column(Boolean, default=True)
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LineConnection(Timestamped, Base):
    __tablename__ = "line_connections"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), unique=True, index=True
    )
    line_user_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(255))
    friend_status: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    linked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_delivery_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_delivery_error: Mapped[str | None] = mapped_column(Text, nullable=True)


class PriceAlertCheck(Base):
    __tablename__ = "price_alert_checks"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    alert_id: Mapped[UUID] = mapped_column(
        ForeignKey("price_alerts.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[str] = mapped_column(String(32), index=True)
    previous_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    observed_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    currency: Mapped[str] = mapped_column(String(3), default="TWD")
    provider: Mapped[str | None] = mapped_column(String(64), nullable=True)
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    checked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )


class AlertNotificationDelivery(Base):
    __tablename__ = "alert_notification_deliveries"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    alert_id: Mapped[UUID] = mapped_column(
        ForeignKey("price_alerts.id", ondelete="CASCADE"), index=True
    )
    line_connection_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("line_connections.id", ondelete="SET NULL"), nullable=True, index=True
    )
    dedupe_key: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    event_type: Mapped[str] = mapped_column(String(32))
    observed_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    status: Mapped[str] = mapped_column(String(24), default="pending", index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ProviderHealth(Timestamped, Base):
    __tablename__ = "provider_health"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    provider: Mapped[str] = mapped_column(String(64), unique=True)
    status: Mapped[str] = mapped_column(String(32), default="healthy")
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0)
    circuit_open_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class ProviderConfig(Timestamped, Base):
    __tablename__ = "provider_configs"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    provider: Mapped[str] = mapped_column(String(64), unique=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    priority: Mapped[int] = mapped_column(Integer, default=100)
    config: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    secret_config_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    last_tested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_test_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    last_test_message: Mapped[str | None] = mapped_column(Text, nullable=True)


class VideoToolToken(Timestamped, Base):
    """A credential the local video pipeline presents to synthesize narration, and nothing else.

    Only the SHA-256 of the token is stored; the owner sees the token once, when it is made.
    """

    __tablename__ = "video_tool_tokens"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(80))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    # The first characters of the token, so the list can tell tokens apart.
    token_prefix: Mapped[str] = mapped_column(String(16))
    created_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Migration 0142: may this token also fetch a Colab account's CLI credentials from
    # /admin/ai-accounts (for a cloud session generating video on Colab)? Off unless a pairing
    # asked for it and the owner allowed it, or the owner set it when making the token.
    colab_access: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    # Migration 0144: may this token ask the site to start and stop RunPod GPU pods
    # (app.video_runpod)? Off unless a pairing asked for it and the owner allowed it, or the owner
    # set it when making the token. The RunPod key itself never leaves the server.
    runpod_access: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false")
    )
    # Migration 0148: may this token call the host Google Flow & Flow Music MCP gateway
    # (app.video_flow_mcp)? Off unless a pairing asked for it and the owner allowed it, or the
    # owner checked the box when making the token.
    flow_access: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false")
    )
    # Migration 0149: may this token call Google Ads automation read/operate proxy endpoints
    # (app.video_ads)? Off unless the owner explicitly checks the box when creating the token.
    ads_read_access: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false")
    )
    ads_operate_access: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false")
    )


# What kind of video a tutorial is, for the list's filters (migration 0116): the pipeline
# reports it from video.json, the owner changes it on /admin/videos; NULL is "uncategorized".
# Migration 0118 added "anime".
VIDEO_CATEGORIES: tuple[str, ...] = (
    "ai-terms",
    "ai-news",
    "tutorial",
    "comparison",
    "explainer",
    "story",
    # The AI dramas (docs/videos/DRAMA.md, SERIES.md: three-minute episodes) and the long-form
    # dramas planned next (episodes of forty to sixty minutes, forty to fifty of them).
    "drama",
    "long-drama",
    "anime",
    "travel",
    "other",
)
VIDEO_CATEGORY_CHECK = "category IS NULL OR category IN ({})".format(
    ", ".join(f"'{code}'" for code in VIDEO_CATEGORIES)
)


class VideoProject(Timestamped, Base):
    """One video the local pipeline is making, as the owner sees it on /admin/videos.

    The pipeline's own state stays in its work directory; this row is what it last reported:
    the title, where it is, and the checklist its `status` command prints.
    """

    __tablename__ = "video_projects"
    __table_args__ = (
        # "shorts" is the card pipeline of a Short (docs/videos/SHORTS.md; migration 0109
        # recreates the constraint under the same name).
        CheckConstraint("format IN ('slides', 'drama', 'shorts')", name="ck_video_project_format"),
        # A YouTube video id is eleven characters (migration 0100 adds this NOT VALID); length()
        # rather than char_length() so the SQLite-backed tests can build the table too.
        CheckConstraint(
            "youtube_video_id IS NULL OR length(youtube_video_id) = 11",
            name="ck_video_project_youtube_id",
        ),
        CheckConstraint(
            "shorts_line IS NULL OR shorts_line IN ('lab', 'cut', 'drama')",
            name="ck_video_project_shorts_line",
        ),
        CheckConstraint(VIDEO_CATEGORY_CHECK, name="ck_video_project_category"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(80), unique=True, index=True)
    title: Mapped[str] = mapped_column(String(200))
    # Which pipeline makes it: "slides", the AI drama route (docs/videos/DRAMA.md; 0097), or
    # "shorts", the card pipeline of a Short.
    format: Mapped[str] = mapped_column(String(8), default="slides", server_default="slides")
    # A Short (docs/videos/SHORTS.md; migration 0109) is a video whose content line is set:
    # "lab" (an experiment), "cut" (a highlight of a tutorial) or "drama" (a vertical short of
    # a drama, which keeps format "drama"). ``shorts_series`` is the series within the line,
    # ``source_slug`` the video a highlight or a vertical short was cut from.
    shorts_line: Mapped[str | None] = mapped_column(String(8), nullable=True)
    shorts_series: Mapped[str | None] = mapped_column(String(40), nullable=True)
    source_slug: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # An episode of a long drama series (docs/videos/SERIES.md): the series' slug and the
    # episode's number, so the drama tab lists a series' episodes together. Migration 0099.
    series_slug: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    episode_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    stage: Mapped[str] = mapped_column(String(40))
    checklist: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    youtube_video_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # When the owner chose to publish it, from the "ready to upload" list
    # (docs/videos/HANDS-OFF.md; migration 0100). The site schedules it on YouTube.
    youtube_publish_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # The article the video retells, so the next automatic draft does not pick it again.
    source_guide: Mapped[str | None] = mapped_column(String(120), nullable=True)
    # One of VIDEO_CATEGORIES, or None while nobody filed it. A report fills it only while it
    # is empty; the owner's choice on the page sticks (admin_service.set_category).
    category: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # The show or drama the catalog files it under, and an explainer show's topic: ``curio`` and
    # ``H-歷史懸案``, ``tai-nainai`` and None (migration 0147). Worked out from the slug, the
    # category and series_slug by app/video_reviews/shelf.py on every write of those, by the same
    # rules Google Drive backup files it by; None for a Short or a video of no series.
    series_key: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    topic: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # The owner stopped this video on /admin/videos; the pipeline leaves it, its topic stays taken.
    dropped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dropped_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    dropped_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # A blocked video's one-shot retry. The worker acknowledges this exact request in its
    # next report; until then repeated clicks must not mint another request (migration 0104).
    retry_request_id: Mapped[UUID | None] = mapped_column(nullable=True)
    retry_acknowledged_id: Mapped[UUID | None] = mapped_column(nullable=True)
    # Superseded by ``locales`` on 2026-09-27 (docs/videos/LANGUAGES.md; migration 0106 copied it
    # over). Neither read nor written any more; the column stays so no migration has to drop it.
    dub_locales: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    # The languages the owner chose for this video after its final cut, and what of each:
    # {"en": {"metadata": true, "captions": true, "dub": false}}, only the languages chosen,
    # empty until they decide (docs/videos/LANGUAGES.md; migration 0106). The worker makes only
    # those parts; ``locales_decided_at`` is the first save, "only Traditional Chinese" included,
    # and null while the video waits for the owner's decision.
    locales: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default=text("'{}'"))
    locales_decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # The owner's "make this skipped dub again" requests, one record per locale: the latest
    # request and how it ended (docs/videos/DUBS.md §再做一次; migration 0131). The worker reads
    # it on its list row and answers in its report; app/video_reviews/dub_retry.py owns the
    # transitions.
    dub_retries: Mapped[dict[str, Any]] = mapped_column(
        JSON, default=dict, server_default=text("'{}'")
    )
    # What the site last sent this video's YouTube side through the linked channel, step by step
    # (app/video_youtube/state.py; migration 0102): the owner's request, each step's result, and
    # whether a run is going. None until the owner first sends it from /admin/videos.
    youtube_sync: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    # The resumable upload session YouTube opened for this video's mp4, kept so a retry resumes
    # where the last run stopped instead of uploading a second copy. A capability URL: it never
    # leaves the server, and it is cleared once the upload finishes.
    youtube_upload_session: Mapped[str | None] = mapped_column(Text, nullable=True)
    # When the site found the video gone from YouTube, or private again after it was public
    # (the check the developer policies ask for at least every thirty days; migration 0109).
    # Its numbers are no longer read and it leaves the lists of what is public.
    youtube_removed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # What the worker last reported about this video's copy in the owner's Google Drive
    # (docs/videos/BACKUP.md; migration 0135): state, folder, tier, size, hash and what is
    # missing. None until the worker first queues it; app/video_backup/admin_status.py owns it.
    backup: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)


class VideoYoutubeConnection(Timestamped, Base):
    """The one YouTube channel the site publishes to, and the OAuth client it signs in with.

    docs/videos/HANDS-OFF.md §YouTube API; migration 0102. The owner pastes the client of their
    Google Cloud project on the settings tab of /admin/videos and grants access in the browser.
    The client secret and the refresh token are encrypted together in ``secret_config_encrypted``
    the way the provider settings are, and never go back to a browser. A single row, id 1.
    """

    __tablename__ = "video_youtube_connections"
    __table_args__ = (CheckConstraint("id = 1", name="ck_video_youtube_connection_single"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    client_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    secret_config_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The channel the grant speaks for, read back with channels.list at every verification.
    channel_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    channel_title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    scope: Mapped[str | None] = mapped_column(Text, nullable=True)
    linked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    linked_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # The last time channels.list answered with the grant (Developer Policies III.E.4 asks for a
    # check at least every 30 days), and why the grant stopped working when it did.
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    problem: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The owner's word that the project passed YouTube's API audit: until then an mp4 the site
    # uploads with videos.insert is locked private, so the upload asks for an explicit yes.
    audited: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )


class VideoReview(Timestamped, Base):
    """Something the owner must decide on for one video: an outline, the narration, the final cut,
    or whether it may be uploaded. Bound to the SHA-256 of what was reviewed, so the pipeline
    records an approval only for the exact file the owner saw."""

    __tablename__ = "video_reviews"
    __table_args__ = (
        # One review per gate, subject, hash and revision (migration 0124). Every character's
        # look review is bound to the same manifest, so the subject keeps them apart; a NULL
        # never equals another, so the gates without a subject keep their own index.
        Index(
            "uq_video_review_no_subject",
            "project_id",
            "gate",
            "content_sha256",
            "revision",
            unique=True,
            postgresql_where=text("subject IS NULL"),
            sqlite_where=text("subject IS NULL"),
        ),
        Index(
            "uq_video_review_subject",
            "project_id",
            "gate",
            "subject",
            "content_sha256",
            "revision",
            unique=True,
            postgresql_where=text("subject IS NOT NULL"),
            sqlite_where=text("subject IS NOT NULL"),
        ),
        CheckConstraint("revision >= 0", name="ck_video_review_revision"),
        # look and storyboard are the drama format's gates (docs/videos/DRAMA.md; migration 0095);
        # script is an episode's screenplay before any image or clip is paid for
        # (docs/videos/SERIES.md; migration 0099); dubs is a batch of finished dub tracks the
        # owner uploads (docs/videos/DUBS.md; migration 0101); languages is a batch of the parts
        # the owner chose for a video, descriptions, captions and dub tracks
        # (docs/videos/LANGUAGES.md; migration 0106).
        CheckConstraint(
            "gate IN ('outline', 'script', 'look', 'storyboard', 'audio', 'final', "
            "'publish', 'dubs', 'languages')",
            name="ck_video_review_gate",
        ),
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'superseded')",
            name="ck_video_review_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    project_id: Mapped[UUID] = mapped_column(
        ForeignKey("video_projects.id", ondelete="CASCADE"), index=True
    )
    gate: Mapped[str] = mapped_column(String(20))
    # Which of a gate's several reviews this is (a look review per character); None for the rest.
    subject: Mapped[str | None] = mapped_column(String(40), nullable=True)
    content_sha256: Mapped[str] = mapped_column(String(64))
    # A new decision about changed evidence can retain the same media bytes and their hash.
    revision: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    summary: Mapped[str] = mapped_column(String(500))
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # [{role, sha256, size, content_type}], each a file in the review store.
    files: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(20), default="pending")
    choice: Mapped[str | None] = mapped_column(String(40), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decided_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    submitted_by_token_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("video_tool_tokens.id", ondelete="SET NULL"), nullable=True
    )


class SitePage(Timestamped, Base):
    __tablename__ = "site_pages"
    __table_args__ = (
        UniqueConstraint("slug", "locale", name="uq_site_page_slug_locale"),
        CheckConstraint(
            "slug IN ('privacy', 'terms', 'about', 'contact')", name="ck_site_page_slug"
        ),
        CheckConstraint(
            "locale IN ('en', 'ja', 'ko', 'zh-TW', 'zh-CN')", name="ck_site_page_locale"
        ),
        CheckConstraint("version >= 1", name="ck_site_page_version"),
        CheckConstraint(
            "published_version IS NULL OR "
            "(published_version >= 1 AND published_version <= version)",
            name="ck_site_page_published_version",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(16))
    locale: Mapped[str] = mapped_column(String(16))
    version: Mapped[int] = mapped_column(Integer, default=1)
    draft_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    # Read by (page_id, version), never by version alone. Avoids a circular FK
    # and keeps a fresh metadata.create_all and an existing-db upgrade equivalent.
    published_version: Mapped[int | None] = mapped_column(Integer, nullable=True)


class SitePageRevision(Base):
    __tablename__ = "site_page_revisions"
    __table_args__ = (
        UniqueConstraint("page_id", "version", name="uq_site_page_revision_version"),
        CheckConstraint("version >= 1", name="ck_site_page_revision_version"),
        CheckConstraint(
            "action IN ('initialized', 'draft_saved', 'published', 'restored')",
            name="ck_site_page_revision_action",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    page_id: Mapped[UUID] = mapped_column(ForeignKey("site_pages.id"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    action: Mapped[str] = mapped_column(String(32))
    document_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class UiTextOverride(Timestamped, Base):
    """One administrator-edited sentence of web UI copy, per namespace, key and locale.

    The JSON catalogs in ``apps/web/messages`` remain the defaults. A row here replaces
    exactly one of their leaves for one locale; ``default_snapshot`` is the catalog text
    the value was validated against, so the editor can tell when the default has moved.
    """

    __tablename__ = "ui_text_overrides"
    __table_args__ = (
        UniqueConstraint("namespace", "key", "locale", name="uq_ui_text_override_key_locale"),
        CheckConstraint(
            "locale IN ('en', 'ja', 'ko', 'zh-TW', 'zh-CN')", name="ck_ui_text_override_locale"
        ),
        # legacy-ui-localizer.tsx substitutes DOM text by literal zh-TW string, so an
        # override in that namespace would rewrite API data on screen.
        CheckConstraint("namespace <> 'legacy'", name="ck_ui_text_override_namespace_not_legacy"),
        CheckConstraint("length(value) > 0", name="ck_ui_text_override_value_not_empty"),
        Index("ix_ui_text_overrides_locale", "locale"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    namespace: Mapped[str] = mapped_column(String(64))
    key: Mapped[str] = mapped_column(String(200))
    locale: Mapped[str] = mapped_column(String(16))
    value: Mapped[str] = mapped_column(Text)
    default_snapshot: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )


class AdminAuditLog(Base):
    __tablename__ = "admin_audit_logs"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    actor_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    action: Mapped[str] = mapped_column(String(64), index=True)
    target: Mapped[str] = mapped_column(String(128), index=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


DATABASE_OPERATION_STATUSES = ("queued", "running", "succeeded", "failed")
ACTIVE_DATABASE_OPERATION_STATUSES = DATABASE_OPERATION_STATUSES[:2]


class DatabaseOperationRun(Timestamped, Base):
    __tablename__ = "database_operation_runs"
    __table_args__ = (
        UniqueConstraint(
            "requested_by_user_id",
            "idempotency_key",
            name="uq_database_operation_request_idempotency",
        ),
        CheckConstraint(
            "operation_type IN ('backup', 'analyze')",
            name="ck_database_operation_type",
        ),
        CheckConstraint(
            "status IN ("
            + ", ".join(f"'{status}'" for status in DATABASE_OPERATION_STATUSES)
            + ")",
            name="ck_database_operation_status",
        ),
        Index(
            "uq_database_operation_one_active",
            text("(1)"),
            unique=True,
            postgresql_where=text("status IN ('queued', 'running')"),
            sqlite_where=text("status IN ('queued', 'running')"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    requested_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(255))
    operation_type: Mapped[str] = mapped_column(String(32), index=True)
    status: Mapped[str] = mapped_column(String(32), default="queued", index=True)
    agent_job_id: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)
    backup_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    checksum_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    schema_revision: Mapped[str | None] = mapped_column(String(64), nullable=True)
    release_sha: Mapped[str | None] = mapped_column(String(40), nullable=True)
    failure_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    failure_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


ACCOUNT_ERASURE_STATUSES = ("scheduled", "processing", "cancelled", "completed", "failed")


class AccountErasureRequest(Timestamped, Base):
    __tablename__ = "account_erasure_requests"
    __table_args__ = (
        UniqueConstraint(
            "requested_by_user_id",
            "idempotency_key",
            name="uq_account_erasure_request_idempotency",
        ),
        CheckConstraint(
            "status IN (" + ", ".join(f"'{status}'" for status in ACCOUNT_ERASURE_STATUSES) + ")",
            name="ck_account_erasure_request_status",
        ),
        Index(
            "uq_account_erasure_one_active",
            "user_id",
            unique=True,
            postgresql_where=text("status IN ('scheduled', 'processing')"),
            sqlite_where=text("status IN ('scheduled', 'processing')"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    requested_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(32), default="scheduled", index=True)
    reason: Mapped[str] = mapped_column(String(255))
    scheduled_for: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    failure_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    failure_detail: Mapped[str | None] = mapped_column(Text, nullable=True)


DEPLOYMENT_STATUSES = (
    "queued",
    "preflight",
    "building",
    "backing_up",
    "migrating",
    "activating",
    "verifying",
    "rolling_back",
    "succeeded",
    "failed",
    "rolled_back",
    "manual_intervention_required",
)
ACTIVE_DEPLOYMENT_STATUSES = DEPLOYMENT_STATUSES[:8]


class DeploymentRun(Timestamped, Base):
    __tablename__ = "deployment_runs"
    __table_args__ = (
        UniqueConstraint(
            "requested_by_user_id",
            "idempotency_key",
            name="uq_deployment_request_idempotency",
        ),
        CheckConstraint(
            "status IN (" + ", ".join(f"'{status}'" for status in DEPLOYMENT_STATUSES) + ")",
            name="ck_deployment_run_status",
        ),
        Index(
            "uq_deployment_one_active",
            text("(1)"),
            unique=True,
            postgresql_where=text(
                "status IN ("
                + ", ".join(f"'{status}'" for status in ACTIVE_DEPLOYMENT_STATUSES)
                + ")"
            ),
            sqlite_where=text(
                "status IN ("
                + ", ".join(f"'{status}'" for status in ACTIVE_DEPLOYMENT_STATUSES)
                + ")"
            ),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    requested_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(255))
    agent_job_id: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)
    status: Mapped[str] = mapped_column(String(32), default="queued", index=True)
    stage: Mapped[str] = mapped_column(String(32), default="queued")
    previous_sha: Mapped[str | None] = mapped_column(String(40), nullable=True)
    target_sha: Mapped[str] = mapped_column(String(40), index=True)
    target_commit_subject: Mapped[str | None] = mapped_column(String(255), nullable=True)
    ci_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    backup_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    rollback_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    failure_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    failure_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class DeploymentEvent(Base):
    __tablename__ = "deployment_events"
    __table_args__ = (UniqueConstraint("run_id", "sequence", name="uq_deployment_event_sequence"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        ForeignKey("deployment_runs.id", ondelete="CASCADE"), index=True
    )
    sequence: Mapped[int] = mapped_column(Integer)
    stage: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(32))
    message: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
