from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal, Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.ai.catalog import ModelStatus, valid_model_id
from app.guides.schemas import GuideDocument, Kind
from app.i18n import Locale
from app.news_automation.provider_schema import ProviderReply
from app.news_automation.typography import normalize_generated_document

Vertical = Literal["ai", "tech", "crypto"]
SourceVertical = Literal["ai", "tech", "crypto", "mixed"]
SourceFormat = Literal["rss", "atom", "json", "api", "html"]
SourceRole = Literal["evidence", "lead_only"]
CandidateStatus = Literal[
    "discovered",
    "drafting",
    "verifying",
    "locale_review",
    "jev_review",
    "shadow_review",
    "manual_review",
    "needs_evidence",
    "needs_redraft",
    "published",
    "duplicate",
    "rejected",
    "failed",
]
ProviderName = Literal["openai", "anthropic", "minimax", "gemini"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def https_source(value: str) -> str:
    parsed = urlsplit(value.strip())
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("news sources must be credential-free HTTPS URLs")
    _ = parsed.port
    return value.strip()


def clean_hosts(values: list[str]) -> list[str]:
    cleaned: list[str] = []
    for value in values:
        host = value.strip().casefold().rstrip(".")
        if not host or "/" in host or ":" in host or host.startswith("."):
            raise ValueError("redirect allow-list entries must be host names")
        if host not in cleaned:
            cleaned.append(host)
    return cleaned


class SourceWrite(StrictModel):
    name: str = Field(min_length=1, max_length=160)
    url: str = Field(min_length=1, max_length=2048)
    format: SourceFormat
    role: SourceRole
    vertical: SourceVertical
    is_first_party: bool = False
    enabled: bool = False
    scan_interval_minutes: int = Field(default=60, ge=15, le=1440)
    allowed_redirect_hosts: list[str] = Field(default_factory=list, max_length=20)
    config: dict[str, Any] = Field(default_factory=dict)

    @field_validator("url")
    @classmethod
    def valid_url(cls, value: str) -> str:
        return https_source(value)

    @field_validator("allowed_redirect_hosts")
    @classmethod
    def valid_hosts(cls, values: list[str]) -> list[str]:
        return clean_hosts(values)

    @model_validator(mode="after")
    def first_party_is_evidence(self) -> Self:
        if self.is_first_party and self.role != "evidence":
            raise ValueError("a first-party source must have the evidence role")
        return self


class SourcePatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    url: str | None = Field(default=None, min_length=1, max_length=2048)
    format: SourceFormat | None = None
    role: SourceRole | None = None
    vertical: SourceVertical | None = None
    is_first_party: bool | None = None
    enabled: bool | None = None
    scan_interval_minutes: int | None = Field(default=None, ge=15, le=1440)
    allowed_redirect_hosts: list[str] | None = Field(default=None, max_length=20)
    config: dict[str, Any] | None = None

    @field_validator("url")
    @classmethod
    def valid_url(cls, value: str | None) -> str | None:
        return https_source(value) if value is not None else None

    @field_validator("allowed_redirect_hosts")
    @classmethod
    def valid_hosts(cls, values: list[str] | None) -> list[str] | None:
        return clean_hosts(values) if values is not None else None


class SourceView(SourceWrite):
    id: UUID
    etag: str | None
    last_modified: str | None
    last_scanned_at: datetime | None
    next_scan_at: datetime
    last_status: str
    last_error: str | None
    consecutive_failures: int
    created_at: datetime
    updated_at: datetime


def _clean_model_id(value: str | None) -> str | None:
    # A Gemini model id is interpolated into the request path (security audit R2-25),
    # so a stored id is held to the same pattern as the admin AI settings.
    cleaned = (value or "").strip()
    if not cleaned:
        return None
    if not valid_model_id(cleaned):
        raise ValueError("model ids may contain letters, digits, dot, underscore, colon and -")
    return cleaned


_MODEL_KEYS = (
    "writer_provider",
    "writer_model",
    "verifier_provider",
    "verifier_model",
    "editor_provider",
    "editor_model",
    "judge_provider",
    "judge_model",
)


class ModelsWrite(StrictModel):
    """The writer, verifier, final editor and judge models, chosen on the AI settings page."""

    writer_provider: ProviderName
    writer_model: str | None = Field(default=None, max_length=128)
    verifier_provider: ProviderName
    verifier_model: str | None = Field(default=None, max_length=128)
    editor_provider: ProviderName
    editor_model: str | None = Field(default=None, max_length=128)
    # A page loaded before the judge existed sends the three roles above. Without a judge
    # vendor the save leaves the stored judge alone, model included.
    judge_provider: ProviderName | None = None
    judge_model: str | None = Field(default=None, max_length=128)

    @field_validator("writer_model", "verifier_model", "editor_model", "judge_model")
    @classmethod
    def model_id(cls, value: str | None) -> str | None:
        return _clean_model_id(value)

    @model_validator(mode="after")
    def judge_vendor_named_when_sent(self) -> Self:
        if "judge_provider" in self.model_fields_set and self.judge_provider is None:
            raise ValueError("judge_provider cannot be empty")
        return self


class SettingsWrite(StrictModel):
    enabled: bool
    mode: Literal["shadow", "automatic"] = "shadow"
    # The models are chosen on the AI settings page (PUT /settings/models). A settings
    # save that leaves them out keeps the stored choice, so the news page cannot put
    # back a model it loaded before the owner changed it there.
    writer_provider: ProviderName | None = None
    writer_model: str | None = Field(default=None, max_length=128)
    verifier_provider: ProviderName | None = None
    verifier_model: str | None = Field(default=None, max_length=128)
    # The editor keeps #763's defaults for callers that build settings from scratch (the
    # settings CLI); a save still keeps the stored editor unless it sends one.
    editor_provider: ProviderName | None = "anthropic"
    editor_model: str | None = Field(default="claude-opus-5-5", max_length=128)
    # The judge's switch is on the news page and its model on the AI settings page. A save
    # that leaves any of the three out keeps what is stored, so a tab opened before the
    # judge existed cannot switch it off or empty its model.
    judge_enabled: bool | None = None
    judge_provider: ProviderName | None = None
    judge_model: str | None = Field(default=None, max_length=128)
    # Deep stories (tiering.py). Left out, each keeps what is stored, so a page loaded
    # before the tiers existed cannot switch them off or change an allowance.
    deep_enabled: bool | None = None
    deep_daily_ai: int | None = Field(default=None, ge=0, le=10)
    deep_daily_tech: int | None = Field(default=None, ge=0, le=10)
    deep_daily_crypto: int | None = Field(default=None, ge=0, le=10)
    global_concurrency: int = Field(ge=1, le=8)
    per_vertical_concurrency: int = Field(ge=1, le=4)
    min_shadow_days: int = Field(ge=1, le=90)
    min_shadow_candidates: int = Field(ge=1, le=500)
    min_human_agreement: float = Field(ge=0, le=1)
    jev_act_confidence: float = Field(ge=0, le=1)
    auto_publish_ai: bool = False
    auto_publish_tech: bool = False
    auto_publish_crypto: bool = False
    prompt_version: str = Field(min_length=1, max_length=32)
    policy_version: str = Field(min_length=1, max_length=32)

    @field_validator("writer_model", "verifier_model", "editor_model", "judge_model")
    @classmethod
    def model_id(cls, value: str | None) -> str | None:
        return _clean_model_id(value)

    @model_validator(mode="after")
    def concurrency_order(self) -> Self:
        if self.per_vertical_concurrency > self.global_concurrency:
            raise ValueError("per-vertical concurrency cannot exceed global concurrency")
        for key in ("writer_provider", "verifier_provider", "editor_provider", "judge_provider"):
            if key in self.model_fields_set and getattr(self, key) is None:
                raise ValueError(f"{key} cannot be empty")
        return self

    def sent_models(self) -> set[str]:
        return {key for key in _MODEL_KEYS if key in self.model_fields_set}


class GateView(StrictModel):
    vertical: Vertical
    days: int
    labelled_candidates: int
    agreements: int
    agreement_rate: float
    serious_false_positives: int
    eligible: bool
    reasons: list[str]


class ModelOptionView(StrictModel):
    value: str
    label: str
    description: str | None
    status: ModelStatus


class SettingsView(SettingsWrite):
    writer_provider: ProviderName
    verifier_provider: ProviderName
    editor_provider: ProviderName
    judge_enabled: bool
    judge_provider: ProviderName
    deep_enabled: bool
    deep_daily_ai: int
    deep_daily_tech: int
    deep_daily_crypto: int
    gates: dict[Vertical, GateView]
    # The admin model dropdowns: catalog models each vendor's news adapter can drive,
    # and the model an empty choice falls back to.
    model_options: dict[ProviderName, list[ModelOptionView]]
    default_models: dict[ProviderName, str]
    updated_at: datetime


class EvidenceView(StrictModel):
    id: UUID
    role: SourceRole
    is_first_party: bool
    url: str
    title: str
    retrieved_at: datetime
    source_date: date | None
    content_hash: str
    excerpt: str


class AssessmentView(StrictModel):
    id: UUID
    assessment_type: str
    locale: Locale | None
    verdict: str
    confidence: float | None
    provider: str | None
    model: str | None
    reasons: list[str]
    details: dict[str, Any]
    created_at: datetime


class RunView(StrictModel):
    id: UUID
    stage: str
    status: str
    attempt: int
    provider: str | None
    model: str | None
    input_tokens: int
    output_tokens: int
    error_code: str | None
    error_detail: str | None
    metadata: dict[str, Any]
    started_at: datetime
    finished_at: datetime | None


class CandidateSummary(StrictModel):
    id: UUID
    vertical: Vertical
    status: CandidateStatus
    source_title: str
    canonical_url: str
    event_date: date | None
    would_publish: bool | None
    human_decision: Literal["publish", "reject"] | None
    # The judge's latest answer to the hold the row is in; None when it has not answered.
    judge_decision: Literal["publish", "reject", "manual", "duplicate"] | None = None
    error_code: str | None
    error_detail: str | None
    guide_article_id: UUID | None
    created_at: datetime
    updated_at: datetime


class CandidatePage(StrictModel):
    candidates: list[CandidateSummary]
    total: int
    page: int
    pages: int


class CandidateDetail(CandidateSummary):
    evidence: list[EvidenceView]
    assessments: list[AssessmentView]
    runs: list[RunView]
    documents: dict[Locale, GuideDocument]
    claim_ledger: list[dict[str, Any]]
    lint: dict[str, Any]
    human_reason: str | None
    human_major_error: bool
    # Filled only while the semantic duplicate check is waiting for an editor: the known
    # titles closest to this one, so "not a duplicate" can be answered by eye.
    similar_titles: list[str] = Field(default_factory=list)
    # The saved article's address, so the review page can link a published story to the
    # public page it lives on. Whether that page is public is the candidate's status: the
    # article exists from the first draft, its locales are published only on approval.
    article_slug: str | None = None
    article_kind: Kind | None = None


class CandidateAction(StrictModel):
    reason: str = Field(min_length=1, max_length=1000)
    major_error: bool = False


class Claim(StrictModel):
    claim: str = Field(min_length=1, max_length=800)
    source_urls: list[str] = Field(min_length=1, max_length=4)


class NewsProviderReply(ProviderReply):
    """Generated prose is normalized before the pipeline reviews or fingerprints it."""

    @model_validator(mode="after")
    def normalize_generated_prose(self) -> Self:
        for field in self.document_fields:
            document = getattr(self, field)
            if isinstance(document, GuideDocument):
                setattr(self, field, normalize_generated_document(document))
        return self


class EditorialDraft(NewsProviderReply):
    document_fields = ("document",)

    eligible: bool
    exclusion_reason: str = Field(default="", max_length=1000)
    vertical: Vertical
    event_date: date
    slug: str = Field(pattern=r"^(?:ai|tech|crypto)-news-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{8}$")
    topics: list[str] = Field(min_length=1, max_length=6)
    # A deep story (tiering.py) carries about twice a brief's claims.
    claims: list[Claim] = Field(min_length=1, max_length=80)
    document: GuideDocument


class VerificationResult(NewsProviderReply):
    document_fields = ("corrected_document",)

    verdict: Literal["pass", "revise", "manual"]
    issues: list[str] = Field(default_factory=list, max_length=30)
    corrected_document: GuideDocument | None = None

    @model_validator(mode="after")
    def correction_matches_verdict(self) -> Self:
        if self.verdict == "revise" and self.corrected_document is None:
            raise ValueError("revise requires a corrected document")
        return self


class LocalizedDocument(NewsProviderReply):
    document_fields = ("document",)

    # One locale per call: four documents in one reply outran the request timeout, and
    # a keyed map has no schema a strict provider accepts.
    document: GuideDocument


class LocaleReviewResult(NewsProviderReply):
    document_fields = ("corrected_document",)

    verdict: Literal["pass", "revise", "manual"]
    issues: list[str] = Field(default_factory=list, max_length=30)
    corrected_document: GuideDocument | None = None


# The judge's three replies carry no bound on purpose: a strict provider only reads a bound
# as a description, and one that failed validation here would cost the repair round. The
# code that stores the reasons cuts them to size.
class ReviewJudgement(NewsProviderReply):
    """The judge on a story in the review queue: a verified draft or a finished article."""

    decision: Literal["publish", "reject", "manual"]
    reasons: list[str] = Field(default_factory=list)


class DuplicateJudgement(NewsProviderReply):
    """The judge on a duplicate check Jev could not settle."""

    decision: Literal["distinct", "duplicate", "manual"]
    reasons: list[str] = Field(default_factory=list)


class RedraftJudgement(NewsProviderReply):
    """The judge on a draft a check stopped; the reasons of a rewrite go to the writer."""

    decision: Literal["rewrite", "reject", "manual"]
    reasons: list[str] = Field(default_factory=list)


class Entry(StrictModel):
    title: str = Field(min_length=1, max_length=500)
    url: str = Field(min_length=1, max_length=2048)
    summary: str = Field(default="", max_length=20_000)
    published_at: datetime | None = None


class FetchResult(StrictModel):
    url: str
    status_code: int
    content_type: str
    body: bytes
    etag: str | None = None
    last_modified: str | None = None
    not_modified: bool = False


class StatsView(StrictModel):
    pending_review: int
    failed: int
    published: int
    queue_by_status: dict[str, int]
    # Rows in the redraft list the judge looked at and handed back to the owner.
    judge_handed_back: int = 0
    pipeline_runs: int = 0
    pipeline_failures: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
