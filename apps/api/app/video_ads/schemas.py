"""Pydantic schemas for Google Ads automation admin & tool APIs."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

CLIENT_ID_PATTERN = r"^[0-9]{6,20}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com$"
CUSTOMER_ID_PATTERN = r"^[0-9]{3}-[0-9]{3}-[0-9]{4}$|^[0-9]{10}$"
PROJECT_NUMBER_PATTERN = r"^[0-9]{6,20}$"
COUNTRY_PATTERN = r"^[A-Z]{2}$"


def normalize_customer_id(value: str | None) -> str | None:
    if value is None:
        return None
    digits = "".join(ch for ch in value.strip() if ch.isdigit())
    if not digits:
        return None
    if len(digits) == 10:
        return f"{digits[:3]}-{digits[3:6]}-{digits[6:]}"
    return value.strip()


class AdsConnectionView(BaseModel):
    """Admin settings view. Secrets and refresh tokens are never returned."""

    client_id: str | None
    client_secret_set: bool
    developer_token_set: bool
    redirect_uri: str
    scope: str
    configured: bool
    linked: bool
    account_email: str | None
    mcc_customer_id: str | None
    gcp_project_number: str | None
    autopilot_enabled: bool
    daily_total_hard_cap_twd: int
    single_campaign_max_daily_twd: int
    allowed_countries: list[str]
    min_video_publish_date: date
    linked_at: datetime | None
    verified_at: datetime | None
    problem: str | None
    adwords_granted: bool
    youtube_granted: bool
    analytics_granted: bool


class AdsConnectionSaveIn(BaseModel):
    """Save OAuth client + MCC/GCP metadata + server-side guardrails.

    Passing null for `client_secret` or `developer_token` keeps the existing encrypted value.
    """

    model_config = ConfigDict(extra="forbid")

    client_id: str | None = Field(default=None, pattern=CLIENT_ID_PATTERN, max_length=255)
    client_secret: str | None = Field(default=None, min_length=8, max_length=200, pattern=r"^\S+$")
    developer_token: str | None = Field(
        default=None, min_length=8, max_length=200, pattern=r"^\S+$"
    )
    mcc_customer_id: str | None = Field(default=None, pattern=CUSTOMER_ID_PATTERN, max_length=32)
    gcp_project_number: str | None = Field(
        default=None, pattern=PROJECT_NUMBER_PATTERN, max_length=32
    )
    autopilot_enabled: bool | None = None
    daily_total_hard_cap_twd: int | None = Field(default=None, ge=0, le=100_000)
    single_campaign_max_daily_twd: int | None = Field(default=None, ge=0, le=50_000)
    allowed_countries: list[str] | None = Field(default=None, min_length=1, max_length=30)
    min_video_publish_date: date | None = None

    @field_validator("allowed_countries")
    @classmethod
    def _clean_countries(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        cleaned: list[str] = []
        for raw in value:
            code = raw.strip().upper()
            if len(code) != 2 or not code.isalpha():
                raise ValueError(f"無效的兩碼國家代碼：{raw}")
            if code not in cleaned:
                cleaned.append(code)
        if not cleaned:
            raise ValueError("國家白名單至少需包含一個國家")
        return cleaned

    @field_validator("mcc_customer_id")
    @classmethod
    def _clean_mcc(cls, value: str | None) -> str | None:
        return normalize_customer_id(value)


class AdsOAuthStartIn(BaseModel):
    browser_binding: str = Field(min_length=32, max_length=200)


class AdsOAuthStartOut(BaseModel):
    authorization_url: str
    flow_id: str
    state: str
    expires_in: int


class AdsOAuthExchangeIn(BaseModel):
    flow_id: str = Field(min_length=16, max_length=200)
    state: str = Field(min_length=16, max_length=200)
    code: str = Field(min_length=1, max_length=2000)
    browser_binding: str = Field(min_length=32, max_length=200)


class AdsUnlinkOut(BaseModel):
    revoked: bool
    connection: AdsConnectionView


class AdsGuardrailsSummary(BaseModel):
    autopilot_enabled: bool
    daily_total_hard_cap_twd: int
    single_campaign_max_daily_twd: int
    allowed_countries: list[str]
    min_video_publish_date: date


class AdsHealthOut(BaseModel):
    configured: bool
    linked: bool
    token_valid: bool
    account_email: str | None
    mcc_customer_id: str | None
    gcp_project_number: str | None
    adwords_granted: bool
    youtube_granted: bool
    analytics_granted: bool
    verified_at: datetime | None
    problem: str | None
    guardrails: AdsGuardrailsSummary
    token_scopes: list[str]


class AdsChannelPickItem(BaseModel):
    channel_id: str
    channel_title: str
    video_id: str
    title: str
    published_at: datetime
    age_hours: float
    duration_seconds: int | None
    views: int
    likes: int
    comments: int
    analytics_views: int | None = None
    estimated_minutes_watched: float | None = None
    average_view_duration_seconds: float | None = None
    average_view_percentage: float | None = None
    subscribers_gained: int | None = None
    score: float


class AdsChannelSummary(BaseModel):
    channel_id: str
    title: str
    subscriber_count: int | None = None
    video_count: int | None = None
    analytics_available: bool = False
    analytics_error: str | None = None


class AdsChannelPicksOut(BaseModel):
    generated_at: datetime
    min_video_publish_date: date
    min_age_hours: int
    max_age_days: int
    channels: list[AdsChannelSummary]
    picks: list[AdsChannelPickItem]


class AdsAuditLogOut(BaseModel):
    id: int
    created_at: datetime
    token_label: str
    action: str
    customer_id: str | None
    target_id: str | None
    dry_run: bool
    reason: str | None
    before_json: dict[str, Any] | None
    after_json: dict[str, Any] | None
    status: str
    error_message: str | None
