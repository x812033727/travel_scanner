from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Literal, Self, get_args
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    Field,
    ValidationInfo,
    field_validator,
    model_validator,
)

from app.video_automation.anime_policy import LONG_ANIME_POLICY, AnimeRuntimeSpec
from app.video_shorts.schemas import (
    SHORTS_SERIES_PATTERN,
    SLUG_PATTERN,
    ShortsLine,
    ShortsState,
)

# look and storyboard belong to the drama format (docs/videos/DRAMA.md): the character sheets
# the owner picks from, one review per character, and the keyframes before any clip is made.
# script is an episode's screenplay, read before any image or clip is paid for
# (docs/videos/SERIES.md). dubs was a batch of finished dub tracks (docs/videos/DUBS.md); since
# 2026-09-27 languages carries the whole batch of what the owner chose for a video, descriptions,
# captions and dub tracks (docs/videos/LANGUAGES.md): the site approves a batch with no dub
# track on arrival, one with a dub track waits for the owner to upload it in YouTube Studio.
Gate = Literal[
    "outline", "script", "look", "storyboard", "audio", "final", "publish", "dubs", "languages"
]
SERIES_SLUG_PATTERN = r"^[a-z0-9][a-z0-9-]{1,39}$"
# The previews, the dub tracks (docs/videos/DUBS.md: m4a, mp3 or wav), and since HANDS-OFF.md the
# whole upload package the owner downloads from the "ready to upload" list: the captions (.srt),
# the descriptions (.txt) and metadata.json.
ContentType = Literal[
    "video/mp4",
    "audio/mp4",
    "audio/mpeg",
    "audio/wav",
    "image/png",
    "image/jpeg",
    "application/x-subrip",
    "text/vtt",
    "text/plain",
    "application/json",
]
YOUTUBE_VIDEO_ID_PATTERN = r"^[A-Za-z0-9_-]{11}$"
# The languages a video can be made in besides zh-TW, in the order the page lists them
# (docs/videos/LANGUAGES.md). The owner decided on 2026-10-09 that a video's languages are
# zh-TW narration plus en, ja and ko; the site keeps its five locales, the videos do not. These
# three are also the ones a video can be narrated in (tools/video/core/schema.mjs
# NARRATION_LOCALES), so a package's narration language is zh-TW or one of them.
NarrationLocale = Literal["en", "ja", "ko"]
NARRATION_LOCALES: tuple[NarrationLocale, ...] = get_args(NarrationLocale)
# On 2026-10-18 the owner added Latin-American Spanish, Brazilian Portuguese, Indonesian,
# Vietnamese and Thai, first for 種田娶妻打天下, an imported series made outside the pipeline.
# On 2026-10-20 they opened them to every video: the worker makes their titles, descriptions
# and captions (tools/video/core/schema.mjs TARGET_LOCALES), and, since phase two of
# tasks/open/2026-10-19-worker-video-languages-five.md, their dubs (DUB_TARGET_LOCALES). They
# are never a narration language. YouTube gets each under its own tag
# (app/video_youtube/requests.py YOUTUBE_LANGUAGES).
AddedLocale = Literal["es", "pt", "id", "vi", "th"]
ADDED_LOCALES: tuple[AddedLocale, ...] = get_args(AddedLocale)
# Every language a video may add, whatever of it is made: the panel's rows, a stored choice's
# keys and a languages batch's locales.
DubLocale = Literal[NarrationLocale, AddedLocale]
DUB_LOCALES: tuple[DubLocale, ...] = (*NARRATION_LOCALES, *ADDED_LOCALES)
# What the worker makes titles, descriptions and captions in: all of them, for every category
# (``admin_service.locale_options``); and what it dubs: all of them too, wherever a dub is
# allowed at all (``admin_service._apply_locales``: no drama whose characters speak).
WORKER_CAPTION_LOCALES: tuple[DubLocale, ...] = DUB_LOCALES
WORKER_DUB_LOCALES: tuple[DubLocale, ...] = DUB_LOCALES


def _worker_caption_locales() -> list[DubLocale]:
    return [*WORKER_CAPTION_LOCALES]


# Languages a video could be made in before (zh-CN until 2026-10-09). A stored choice or an
# approved languages batch may still name one; it is ignored rather than refused, so the video's
# other languages keep working (``without_retired_locales``).
RETIRED_LOCALES: frozenset[str] = frozenset({"zh-CN"})
# What a language is made of (docs/videos/LANGUAGES.md): the title, description and tags, the
# captions, and a dub track; a dub needs the captions, since it reads their translation.
LocalePart = Literal["metadata", "captions", "dub"]
LOCALE_PARTS: tuple[LocalePart, ...] = get_args(LocalePart)
# Where a chosen part stands: not made yet, made (in a languages review), given up with a reason,
# or, a dub track, uploaded by the owner (its languages review approved).
LanguageState = Literal["working", "ready", "skipped", "uploaded"]
# Where the owner's request to make a skipped dub again stands (docs/videos/DUBS.md §再做一次;
# migration 0131): asked, taken by the worker, then made, skipped again or refused. "expired"
# is a request nobody took for a day; it is read from the request's time and never stored.
DubRetryStatus = Literal["requested", "taken", "made", "skipped", "refused", "expired"]
# Why a skipped dub cannot be asked for again right now, shown in place of the button. The web
# catalog's ``videoReviews.dubRetryBlocked`` keys are these codes, spelled the same.
DubRetryBlocker = Literal[
    "narration", "tidied", "publish_pending", "not_adopted", "blocked", "stopped"
]
# Persisted main-worker registration, not a process heartbeat or media/readiness verdict.
WorkerState = Literal[
    "not_adopted", "registered", "blocked", "stopped", "done", "dropped", "unavailable"
]
MAX_PAYLOAD_BYTES = 256 * 1024
MAX_ANIME_SCRIPT_BYTES = 1024 * 1024
SHA256_PATTERN = r"^[0-9a-f]{64}$"
# One gate can hold several pending reviews when each names a subject: a look review per
# character. The subject is a character id, or "style" for the style frames.
SUBJECT_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,39}$"
# A storyboard carries a keyframe per shot; an outline or a final cut a handful of files.
MAX_REVIEW_FILES = 48


class ChecklistItem(BaseModel):
    key: str = Field(min_length=1, max_length=40)
    label: str = Field(min_length=1, max_length=120)
    done: bool


# "shorts" is the card pipeline of a Short (docs/videos/SHORTS.md). A vertical drama short
# keeps "drama": what makes a video a Short is its ``shorts_line``, not its format.
VideoFormat = Literal["slides", "drama", "shorts"]
# What kind of video a tutorial is (app.models.VIDEO_CATEGORIES; migrations 0116, 0118), the review
# page's first filter. ``none`` in a filter means the videos nobody filed yet.
VideoCategory = Literal[
    "ai-terms",
    "ai-news",
    "tutorial",
    "comparison",
    "explainer",
    "story",
    "drama",
    "long-drama",
    "anime",
    "travel",
    "other",
]
VIDEO_CATEGORY_CODES: tuple[VideoCategory, ...] = get_args(VideoCategory)
CategoryFilter = VideoCategory | Literal["none"]
# The catalog's first row (migration 0147): the two explainer shows that stand on their own,
# then every category and ``none``. A category here leaves the two shows out, so ``explainer``
# is the other explainers (app/video_reviews/shelf.py).
VideoShow = Literal["curio", "sothatswhy"]
VIDEO_SHOW_CODES: tuple[VideoShow, ...] = get_args(VideoShow)
# The Shorts are a shelf of their own, listed apart from every long video (owner, 2026-12-24:
# the Shorts tab went, so the catalog is where a Short is found).
SHORTS_SHELF: Literal["shorts"] = "shorts"
ShelfFilter = VideoShow | CategoryFilter | Literal["shorts"]
# Where a tutorial stands, for the review page's second filter: still being made, on
# YouTube, or dropped by the owner. Not the Shorts tab's ShortsState.
BrowseState = Literal["working", "published", "dropped"]
BROWSE_STATES: tuple[BrowseState, ...] = get_args(BrowseState)


class ProjectIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    stage: str = Field(min_length=1, max_length=40)
    checklist: list[ChecklistItem] = Field(default_factory=list, max_length=30)
    # Left out (or null), the stored one stays: the owner records it on /admin/videos before the
    # worker reads it back into video.json (docs/videos/HANDS-OFF.md).
    youtube_video_id: str | None = Field(default=None, pattern=YOUTUBE_VIDEO_ID_PATTERN)
    # The article's slug. Left out, the stored one stays: older tools do not send it.
    source_guide: str | None = Field(default=None, pattern=r"^[a-z0-9][a-z0-9-]{0,118}[a-z0-9]$")
    # video.json's category. Left out, the stored one stays; sent, it fills only a video
    # nobody filed yet, because the worker reports at every stage and the owner's choice on
    # the page must not be undone a round later (admin_service.set_category).
    category: VideoCategory | None = None
    # Slides or the AI drama route (docs/videos/DRAMA.md). Left out, the stored one stays.
    format: VideoFormat | None = None
    # An episode of a long series (docs/videos/SERIES.md). Left out, the stored ones stay.
    series_slug: str | None = Field(default=None, pattern=SERIES_SLUG_PATTERN)
    episode_number: int | None = Field(default=None, ge=1, le=10_000)
    # The worker echoes the request it consumed. Older workers leave it out.
    retry_acknowledged_id: UUID | None = None
    # A Short (docs/videos/SHORTS.md): its content line, its series within the line, and the
    # video a highlight or a vertical short was cut from. Left out, the stored ones stay.
    shorts_line: ShortsLine | None = None
    shorts_series: str | None = Field(default=None, pattern=SHORTS_SERIES_PATTERN)
    source_slug: str | None = Field(default=None, pattern=SLUG_PATTERN)
    # The worker's word on the owner's dub retry requests (migration 0131):
    # {"ja": {"id": "<uuid>", "status": "taken"}} or {"id", "status": "refused", "reason"}.
    # Read leniently (dub_retry.apply_worker): what is not understood is ignored, never a 422.
    dub_retries: dict[str, Any] | None = None
    # The sender has reported this video before and heard back (auto.json's on_site). When its
    # row is then gone, the owner deleted it, and the report does not bring it back. A first
    # report, or a tool that has no such record, leaves it out and may register the slug anew.
    on_site: bool = False

    @field_validator("dub_retries", mode="before")
    @classmethod
    def _an_object_or_nothing(cls, value: Any) -> Any:
        # A report is the worker's whole word on a video: a malformed echo must not refuse it.
        return value if isinstance(value, dict) else None


class ReviewFile(BaseModel):
    # What the file is to the page: preview, narration, contact_sheet, thumbnail; a drama's
    # storyboard names its keyframes shot_01, shot_02 and its look candidates candidate_a. The
    # upload package names a locale's files captions_zh-TW and description_zh-TW (HANDS-OFF.md).
    role: str = Field(pattern=r"^[a-z][A-Za-z0-9_-]{0,39}$")
    sha256: str = Field(pattern=SHA256_PATTERN)
    size: int = Field(gt=0)
    content_type: ContentType


class ReviewIn(BaseModel):
    gate: Gate
    content_sha256: str = Field(pattern=SHA256_PATTERN)
    summary: str = Field(min_length=1, max_length=500)
    payload: dict[str, Any] = Field(default_factory=dict)
    files: list[ReviewFile] = Field(default_factory=list, max_length=MAX_REVIEW_FILES)
    subject: str | None = Field(default=None, pattern=SUBJECT_PATTERN)

    @field_validator("payload")
    @classmethod
    def _small(cls, value: dict[str, Any], info: ValidationInfo) -> dict[str, Any]:
        limit = MAX_PAYLOAD_BYTES
        context = value.get("runtime_context")
        if (
            info.data.get("gate") == "script"
            and value.get("production_policy") == LONG_ANIME_POLICY
            and isinstance(context, dict)
            and context.get("kind") == "series"
            and context.get("genre") == "custom"
            and context.get("lead") == "ensemble"
        ):
            # The service also checks this declaration against the actual project/series.
            # A bounded long screenplay may exceed the ordinary review envelope.
            try:
                AnimeRuntimeSpec.model_validate(value.get("runtime_spec"))
            except ValueError:
                pass
            else:
                limit = MAX_ANIME_SCRIPT_BYTES
        if len(json.dumps(value, ensure_ascii=False).encode()) > limit:
            raise ValueError(f"payload is larger than {limit} bytes")
        return value


class ReviewOut(BaseModel):
    id: UUID
    gate: Gate
    subject: str | None = None
    content_sha256: str
    summary: str
    payload: dict[str, Any]
    files: list[ReviewFile]
    status: Literal["pending", "approved", "rejected", "superseded"]
    choice: str | None
    note: str | None
    decided_at: datetime | None
    created_at: datetime


class FinalRenewalState(BaseModel):
    version: str
    final_review_id: UUID
    final_sha256: str


class FinalRenewalIn(BaseModel):
    expected_version: str = Field(pattern=SHA256_PATTERN)
    expected_final_review_id: UUID
    expected_final_sha256: str = Field(pattern=SHA256_PATTERN)
    reason: str = Field(min_length=1, max_length=2000)
    review: ReviewIn

    @model_validator(mode="after")
    def _final_only(self) -> Self:
        if self.review.gate != "final" or self.review.subject is not None:
            raise ValueError("renewal requires a final review without a subject")
        if not self.reason.strip():
            raise ValueError("renewal requires a reason")
        return self


class LocaleChoice(BaseModel):
    """What the owner chose of one language; a dub track brings the captions with it."""

    metadata: bool = False
    captions: bool = False
    dub: bool = False

    @model_validator(mode="after")
    def _dub_needs_captions(self) -> Self:
        if self.dub:
            self.captions = True
        return self

    def chosen(self) -> list[LocalePart]:
        return [part for part in LOCALE_PARTS if getattr(self, part)]


class LocalesIn(BaseModel):
    """The owner's choice on the language panel: each language with the parts to make of it.

    An empty choice is the decision too ("only Traditional Chinese"); a language with nothing
    ticked is dropped, and the languages are kept in the page's order whatever order they came
    in, so the worker and the audit trail always see one shape for one choice.
    """

    locales: dict[DubLocale, LocaleChoice] = Field(default_factory=dict)

    @field_validator("locales")
    @classmethod
    def _in_page_order_without_empties(
        cls, value: dict[DubLocale, LocaleChoice]
    ) -> dict[DubLocale, LocaleChoice]:
        return {
            locale: value[locale]
            for locale in DUB_LOCALES
            if locale in value and value[locale].chosen()
        }


def without_retired_locales(raw: Any) -> Any:
    """``raw`` without the keys of languages a video is no longer made in, when it is a dict."""
    if not isinstance(raw, dict):
        return raw
    return {locale: value for locale, value in raw.items() if locale not in RETIRED_LOCALES}


class LanguagePartOut(BaseModel):
    state: LanguageState
    reason: str | None = None


class DubRetryOut(BaseModel):
    """The owner's latest request to make one locale's skipped dub again, as the page and the
    worker read it (docs/videos/DUBS.md §再做一次)."""

    id: UUID
    # The effective status: "expired" is derived, the stored one stays "requested".
    status: DubRetryStatus
    # Requested and not expired, or taken: the worker may still act on it.
    open: bool = False
    # Open, and requested more than 30 minutes ago or taken more than 2 hours ago.
    stalled: bool = False
    requested_at: datetime
    taken_at: datetime | None = None
    finished_at: datetime | None = None
    # skipped: the new skip reason; refused: the worker's sentence, or the site's.
    reason: str | None = None
    # The skip reason at the click.
    replaced_reason: str | None = None


class ProjectSummary(BaseModel):
    slug: str
    title: str
    format: VideoFormat = "slides"
    stage: str
    checklist: list[ChecklistItem]
    youtube_video_id: str | None
    # When the owner set it to go public on YouTube (docs/videos/HANDS-OFF.md §YouTube API).
    youtube_publish_at: datetime | None = None
    # When the upload confirmation was approved: with no youtube_video_id yet, the video is
    # "ready to upload" and the page lists it second, after what needs the owner.
    publish_approved_at: datetime | None = None
    last_synced_at: datetime
    pending: int
    source_guide: str | None = None
    # One of VIDEO_CATEGORY_CODES, or None while nobody filed the video (migration 0116).
    category: VideoCategory | None = None
    dropped_at: datetime | None = None
    dropped_note: str | None = None
    retry_request_id: UUID | None = None
    retry_acknowledged_id: UUID | None = None
    # What the drama route's generations have cost so far, from the media jobs (any month).
    media_usd: float = 0.0
    clip_seconds: int = 0
    # The languages the owner chose and what of each, empty until they decide (brand stories
    # may preselect before the final cut); when they first decided; where each chosen part stands;
    # and whether the video may be scheduled: its upload confirmation approved, its languages
    # decided and every chosen part ready, skipped or uploaded, and no YouTube id yet
    # (docs/videos/LANGUAGES.md).
    locales: dict[DubLocale, LocaleChoice] = Field(default_factory=dict)
    locales_decided_at: datetime | None = None
    languages: dict[DubLocale, dict[LocalePart, LanguagePartOut]] = Field(default_factory=dict)
    ready_to_upload: bool = False
    # The languages the panel offers this video, in its order: all eight for every video
    # (WORKER_CAPTION_LOCALES), each with its dub (WORKER_DUB_LOCALES) wherever a dub is allowed.
    locale_options: list[DubLocale] = Field(default_factory=_worker_caption_locales)
    # The owner's requests to make a skipped dub again (migration 0131): the latest per locale,
    # only for a dub that is chosen now; and, for a chosen dub that reads skipped with no open
    # request, why it cannot be asked for again. Both empty for a Short.
    dub_retries: dict[DubLocale, DubRetryOut] = Field(default_factory=dict)
    dub_retry_blocked: dict[DubLocale, DubRetryBlocker] = Field(default_factory=dict)
    # Read from the worker volume; null for Shorts, whose producer is independent.
    worker_state: WorkerState | None = None
    # The languages with a dub track chosen, for a page from before the language panel.
    dub_locales: list[DubLocale] = Field(default_factory=list)
    # The series this video is an episode of, if any (docs/videos/SERIES.md).
    series_slug: str | None = None
    episode_number: int | None = None
    # The show or drama the catalog files it under and an explainer show's topic (migration 0147).
    series_key: str | None = None
    topic: str | None = None
    # Its Google Drive backup's folder and final.mp4, once the worker read their ids
    # (app/video_backup/drive_links.py); None until then.
    drive_folder_url: str | None = None
    drive_final_url: str | None = None
    # A compilation of a binge series (docs/videos/BINGE.md): its 1080p cut is too big for
    # the review store and is downloaded from the worker's volume when it is there.
    compilation: bool = False
    download_available: bool = False
    # What the site last sent this video's YouTube side through the linked channel, step by step
    # (app/video_youtube/state.py public_state), or None when it never did.
    youtube_sync: dict[str, Any] | None = None
    # A Short (docs/videos/SHORTS.md): its line, series and source; where it stands, one of the
    # eight states the Shorts tab groups by; and when the slot it holds goes public. All None
    # for a video that is not a Short.
    shorts_line: ShortsLine | None = None
    shorts_series: str | None = None
    source_slug: str | None = None
    shorts_state: ShortsState | None = None
    slot_at: datetime | None = None
    # When the site found the video gone from YouTube, or private again.
    youtube_removed_at: datetime | None = None


class ProjectOut(ProjectSummary):
    reviews: list[ReviewOut]
    # Whether the current cut may start dub production. A story needs an approved final with
    # switchable-caption QA bound to its hash; saved intent alone never grants this.
    dub_allowed: bool = False
    # A brand story can save the owner's dub choice before that final is ready. Distinct from
    # dub_allowed so an older client or worker cannot confuse preselection with permission to buy.
    story_dub_preselectable: bool = False
    # Set only in the answer to a pasted YouTube address without a publish time: why the
    # linked channel gave none (still private, not in the channel, not linked...), or None
    # when it gave one or the owner typed one (admin_service.link_youtube).
    youtube_publish_note: str | None = None


class CategoryIn(BaseModel):
    """The owner's choice on the page: a category, or null to file the video under none."""

    category: VideoCategory | None


class FacetCount(BaseModel):
    code: str
    count: int
    # A series' name, from the server (a drama's title, a show's Drive folder name); None for
    # the codes the page has its own words for.
    label: str | None = None


class ProjectFacets(BaseModel):
    """How many videos each filter value would list, with the other filters applied: every
    category (and ``none``) and every state is present, with 0 when nothing matches.

    ``shelf`` is the first row: the two shows, then every category and ``none``, each without
    the two shows, then ``shorts``, the only value that counts the Shorts. ``series`` and
    ``topic`` are listed only for a picked shelf and only the values that list something, a
    series' name in its label; ``none`` is the rest."""

    category: list[FacetCount]
    state: list[FacetCount]
    shelf: list[FacetCount] = Field(default_factory=list)
    series: list[FacetCount] = Field(default_factory=list)
    topic: list[FacetCount] = Field(default_factory=list)


class ProjectPage(BaseModel):
    """One page of the review tab's catalog (GET /admin/videos/browse)."""

    items: list[ProjectSummary]
    total: int
    page: int
    pages: int
    facets: ProjectFacets


class DecisionIn(BaseModel):
    decision: Literal["approve", "reject"]
    choice: str | None = Field(default=None, min_length=1, max_length=40)
    note: str | None = Field(default=None, max_length=2000)


class DropIn(BaseModel):
    note: str = Field(min_length=1, max_length=2000)


class ProjectDeletedOut(BaseModel):
    """What went with a deleted video, and the YouTube upload the site left where it is."""

    slug: str
    youtube_video_id: str | None
    reviews_deleted: int
    metrics_deleted: int


class DubLocalesIn(BaseModel):
    """The owner's choice of languages to dub one video in, from /admin/videos."""

    locales: list[DubLocale] = Field(max_length=len(DUB_LOCALES))

    @field_validator("locales")
    @classmethod
    def _each_once_in_page_order(cls, value: list[DubLocale]) -> list[DubLocale]:
        if len(set(value)) != len(value):
            raise ValueError("locales must not repeat")
        # Stored in the page's order whatever order they were ticked in, so the worker and the
        # audit trail always see one shape for one choice.
        return [locale for locale in DUB_LOCALES if locale in value]


class PartOut(BaseModel):
    received: list[int]
    complete: bool


class YoutubeIn(BaseModel):
    """What the owner pastes after uploading the final cut in YouTube Studio themselves.

    ``url`` is any address that names the video (youtu.be, watch?v=, shorts, Studio) or the bare
    eleven-character id; ``publish_at`` is when it goes public, timezone-aware, or null while
    the owner has not decided (docs/videos/HANDS-OFF.md §YouTube API 第一步).
    """

    url: str = Field(min_length=1, max_length=500)
    publish_at: AwareDatetime | None = None
    # The pending-imported-final entry asks the backend to verify Studio privacy before linking.
    # The ordinary manual-link form keeps its historical publication-time behavior.
    private_only: bool = False
