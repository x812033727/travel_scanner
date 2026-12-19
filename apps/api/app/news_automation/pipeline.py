from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal, cast
from uuid import UUID, uuid4

from redis.asyncio import Redis
from sqlalchemy import and_, func, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.subscription import WAIT_CODES
from app.config import Settings
from app.guides.models import (
    GuideArticle,
    GuideArticleLocale,
    GuideArticleRevision,
    GuideArticleTopic,
    GuideTopic,
)
from app.guides.schemas import GuideDocument, SourceRef
from app.i18n import Locale
from app.models import User
from app.news_automation import ai
from app.news_automation import service as news_service
from app.news_automation.assets import ensure_assets
from app.news_automation.duplicates import (
    DUPLICATE_UNCERTAIN,
    cleared_by_editor,
    has_cjk_title,
    known_stories,
)
from app.news_automation.models import (
    LOCALES,
    NewsAssessment,
    NewsAutomationSettings,
    NewsCandidate,
    NewsEvidence,
    NewsPipelineRun,
    NewsSource,
)
from app.news_automation.policy import (
    EVIDENCE_REFRESH_MARKER,
    FINAL_EDIT_HOLD,
    JEV_FINAL_HOLD,
    READY_TO_PUBLISH,
    ZH_DRAFT_READY,
    auto_evidence_ok,
    document_fingerprint,
    event_date_problems,
    evidence_fingerprint,
    evidence_present,
    evidence_site_count,
    hard_policy_problems,
    site_additions_removed,
    trusted_alone_sites,
    with_crypto_disclaimer,
)
from app.news_automation.related import gather_related
from app.news_automation.schemas import EditorialDraft, LocaleReviewResult, Vertical
from app.news_automation.service import audit, settings_row
from app.news_automation.tiering import Tier, choose_tier, daily_allowance, draft_shortfalls
from app.problems import AppError
from app.site_pages.schemas import LinkBlock

ACTIVE_STATUSES = ("drafting", "verifying", "locale_review", "jev_review")
# Set by an administrator's re-verify. It stays on the candidate until the run reaches an
# outcome, so a rerun after a crash or a stalled worker re-verifies the edited drafts
# instead of drafting new ones over them.
REVERIFY_MARKER = "news_reverify_requested"
# Both run the saved article through the checks again instead of drafting anew.
REVERIFY_MARKERS = frozenset({REVERIFY_MARKER, EVIDENCE_REFRESH_MARKER})
# Set by ``backfill_cli --resume-saved-bundles``: the five locales stored on the candidate
# go through the checks that follow the final editor, without a new draft or translation.
RESUME_MARKER = "news_resume_saved_bundle"
# Set by the review judge (judge.py) when it answers in the owner's place. An approved
# Traditional Chinese draft goes on to translation and publication without being drafted
# again; a redraft is written with the judge's directions in front of the writer.
JUDGE_APPROVED_MARKER = "news_judge_approved"
JUDGE_REDRAFT_MARKER = "news_judge_redraft"
# Kept until the run reaches an outcome, so a rerun after a crash or a stalled worker
# continues from the stored text instead of drafting over it.
KEPT_MARKERS = REVERIFY_MARKERS | {RESUME_MARKER, JUDGE_APPROVED_MARKER, JUDGE_REDRAFT_MARKER}
# What a candidate says while it waits for a Claude subscription account to free up.
SUBSCRIPTION_PAUSED = "news_subscription_paused"
# What a candidate says while Jev's daily call budget, counted per UTC day
# (app.ai.jev.consume_jev_call), is spent. The orphan sweep leaves it until that day ends.
JEV_QUOTA_PAUSED = "news_jev_quota_paused"
SUBSCRIPTION_WAITS = WAIT_CODES
ClaimOutcome = Literal["claimed", "disabled", "skipped", "deferred"]
# RQ kills a candidate job after 60 minutes; nothing legitimate is still in flight after 70.
STALE_AFTER = timedelta(minutes=70)
STALE_RECOVERY_STAGE = "stale-recovery"
MAX_AUTOMATIC_RECOVERIES = 2
# A discovered candidate this old with the switch on was never picked up: the switch was
# off when its job ran, or the enqueue after the scan failed.
ORPHAN_AFTER = timedelta(hours=2)
TOPIC_BY_VERTICAL = {"ai": "ai-news", "tech": "tech-news", "crypto": "crypto"}
# Runs that record how a story's tier was decided and a draft rewritten for depth.
TIER_STAGE = "tier"
DEPTH_REWRITE_STAGE = "draft-depth"
TARGET_LOCALES: tuple[Locale, ...] = ("zh-CN", "en", "ja", "ko")
TOPIC_LINK_TEXT: dict[Locale, str] = {
    "zh-TW": "查看同分類最新消息",
    "zh-CN": "查看同分类最新消息",
    "en": "Browse the latest news in this topic",
    "ja": "このトピックの最新ニュースを見る",
    "ko": "이 주제의 최신 뉴스 보기",
}


async def _start_run(
    session: AsyncSession,
    candidate: NewsCandidate,
    stage: str,
    *,
    provider: str | None = None,
    model: str | None = None,
) -> NewsPipelineRun:
    attempt = (
        int(
            await session.scalar(
                select(func.count())
                .select_from(NewsPipelineRun)
                .where(
                    NewsPipelineRun.candidate_id == candidate.id,
                    NewsPipelineRun.stage == stage,
                )
            )
            or 0
        )
        + 1
    )
    run = NewsPipelineRun(
        candidate_id=candidate.id,
        stage=stage,
        attempt=attempt,
        idempotency_key=f"{candidate.id}:{stage}:{attempt}",
        provider=provider,
        model=model,
    )
    session.add(run)
    await session.commit()
    return run


async def _finish_run(
    session: AsyncSession,
    run: NewsPipelineRun,
    *,
    usage: dict[str, int] | None = None,
    model: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    run.status = "succeeded"
    run.finished_at = datetime.now(UTC)
    run.model = model or run.model
    run.input_tokens = int((usage or {}).get("input_tokens", 0))
    run.output_tokens = int((usage or {}).get("output_tokens", 0))
    run.metadata_json = metadata or {}
    await session.commit()


async def _manual(session: AsyncSession, candidate: NewsCandidate, code: str, detail: str) -> None:
    await _hold(session, candidate, "manual_review", code, detail)


async def _needs_redraft(
    session: AsyncSession, candidate: NewsCandidate, code: str, detail: str
) -> None:
    """Stop before the five-locale article exists: an editor has nothing to publish or
    fix here, only a new draft or a rejection, so it stays out of manual review.

    A re-verified candidate already has its article, which the editor can fix in the
    guide editor and verify again, so that one still goes to manual review."""

    # A confirmed draft stopped in stage two keeps the owner's confirmation: the same
    # action runs the translations again instead of drafting anew.
    kept = candidate.guide_article_id is not None or candidate.human_decision == "publish"
    status = "manual_review" if kept else "needs_redraft"
    await _hold(session, candidate, status, code, detail)


async def _hold(
    session: AsyncSession, candidate: NewsCandidate, status: str, code: str, detail: str
) -> None:
    candidate.status = status
    candidate.error_code = code
    candidate.error_detail = detail[:4000]
    await session.commit()


async def _claim_capacity(
    session: AsyncSession, candidate: NewsCandidate
) -> tuple[ClaimOutcome, NewsAutomationSettings | None]:
    # Re-read the candidate under a row lock: a retry, a sweep or a deferral for the same
    # candidate must see the status the first job committed, not the one it loaded.
    # Candidate before settings is the order report_major_error takes the same locks in.
    await session.refresh(candidate, with_for_update=True)
    # A sweep or an already-queued judge may arrive after the ingestion's last RQ read.
    # Preserve its reviewed Guide until a genuine native reverify/refresh hands it off.
    if candidate.status in {"discovered", "failed"} and await news_service._held_ingestion_pending(
        session, candidate
    ):
        await session.rollback()
        return "skipped", None
    settings = await settings_row(session, lock=True)
    if not settings.enabled:
        await session.rollback()
        return "disabled", None
    if candidate.status not in {"discovered", "failed"}:
        await session.rollback()
        return "skipped", None
    global_active = int(
        await session.scalar(
            select(func.count())
            .select_from(NewsCandidate)
            .where(NewsCandidate.status.in_(ACTIVE_STATUSES), NewsCandidate.id != candidate.id)
        )
        or 0
    )
    vertical_active = int(
        await session.scalar(
            select(func.count())
            .select_from(NewsCandidate)
            .where(
                NewsCandidate.status.in_(ACTIVE_STATUSES),
                NewsCandidate.vertical == candidate.vertical,
                NewsCandidate.id != candidate.id,
            )
        )
        or 0
    )
    if (
        global_active >= settings.global_concurrency
        or vertical_active >= settings.per_vertical_concurrency
    ):
        await session.rollback()
        return "deferred", None
    candidate.status = "drafting"
    candidate.processing_started_at = datetime.now(UTC)
    if candidate.error_code not in KEPT_MARKERS:
        candidate.error_code = None
    candidate.error_detail = None
    # The judge answers one hold. A run leaves that hold behind, so whatever stops this
    # run is a new one the judge has not seen. Every rerun passes here and nothing else
    # clears the two.
    candidate.judge_decision = None
    candidate.judge_hold = None
    candidate.prompt_version = settings.prompt_version
    candidate.policy_version = settings.policy_version
    await session.commit()
    return "claimed", settings


def _clear_reverify_marker(candidate: NewsCandidate) -> None:
    if candidate.error_code in KEPT_MARKERS:
        candidate.error_code = None


@dataclass(frozen=True)
class Switches:
    """The owner's switches for one vertical, as the database had them when they were read."""

    enabled: bool
    automatic: bool
    vertical_on: bool
    judge_enabled: bool

    @property
    def auto_publish(self) -> bool:
        """A story of this vertical may go out without a person."""
        return self.enabled and self.automatic and self.vertical_on

    @property
    def judge(self) -> bool:
        """The judge may act on this vertical: only where a story may go out on its own."""
        return self.auto_publish and self.judge_enabled


async def current_switches(session: AsyncSession, vertical: str) -> Switches:
    """Read the switches at the moment a decision depends on them.

    A run has held the settings row since it claimed its candidate, and selecting the row
    again hands back that object with the values it had then (expire_on_commit=False). The
    switches are read as columns, so an owner who turned one off meanwhile is obeyed.
    """
    switches = (
        await session.execute(
            select(
                NewsAutomationSettings.enabled,
                NewsAutomationSettings.mode,
                getattr(NewsAutomationSettings, f"auto_publish_{vertical}"),
                NewsAutomationSettings.judge_enabled,
            ).where(NewsAutomationSettings.id == 1)
        )
    ).one_or_none()
    if switches is None:
        return Switches(enabled=False, automatic=False, vertical_on=False, judge_enabled=False)
    enabled, mode, vertical_on, judge_enabled = switches
    return Switches(
        enabled=bool(enabled),
        automatic=mode == "automatic",
        vertical_on=bool(vertical_on),
        judge_enabled=bool(judge_enabled),
    )


async def _judge_row(session: AsyncSession, candidate: NewsCandidate) -> NewsAssessment | None:
    """The judge's newest verdict on this candidate, whatever it answered."""

    return await session.scalar(
        select(NewsAssessment)
        .where(
            NewsAssessment.candidate_id == candidate.id,
            NewsAssessment.assessment_type == "judge",
        )
        .order_by(NewsAssessment.created_at.desc())
        .limit(1)
    )


async def _judge_verdict(
    session: AsyncSession, candidate: NewsCandidate, verdict: str, stage: str
) -> NewsAssessment | None:
    """The judge's newest verdict, when it is this one and was given on the current evidence.

    A marker on the candidate only says the judge asked for something. The row is what it
    said and about which evidence; a newer verdict, or one on other evidence, takes it back.
    """

    row = await _judge_row(session, candidate)
    if (
        row is None
        or row.verdict != verdict
        or (row.details_json or {}).get("stage") != stage
        or row.evidence_hash != candidate.evidence_hash
    ):
        return None
    return row


async def redraft_directions(
    session: AsyncSession, candidate: NewsCandidate
) -> NewsAssessment | None:
    """The rewrite the judge ordered on the current evidence, while it still stands.

    Usually that is the judge's newest verdict. A rewrite's own run asks Jev about duplicates
    again, and an uncertain answer holds the story before anything is drafted; the judge's
    "not a duplicate" on that hold is then newer than the directions and does not take them
    back. Any other newer verdict does.
    """

    rows = await session.scalars(
        select(NewsAssessment)
        .where(
            NewsAssessment.candidate_id == candidate.id,
            NewsAssessment.assessment_type == "judge",
        )
        .order_by(NewsAssessment.created_at.desc())
    )
    for row in rows:
        stage = (row.details_json or {}).get("stage")
        if stage == "duplicate" and row.verdict == "pass":
            continue
        if (
            row.verdict == "revise"
            and stage == "redraft"
            and row.evidence_hash == candidate.evidence_hash
            and row.reasons_json
        ):
            return row
        return None
    return None


def judge_publish_reason(reasons: list[str]) -> str:
    """The reason recorded with a publication the judge approved: what the judge wrote."""

    written = " ".join(reason.strip() for reason in reasons if reason.strip())
    return written or "The review judge approved this story for publication."


async def _auto_publishable(
    session: AsyncSession, candidate: NewsCandidate, usable: list[NewsEvidence]
) -> bool:
    """Whether this story may go out without a person: the switches, Jev and the evidence.

    No shadow gate any more (owner decision, 2026-09-25): the final editor and Jev's last
    call on all five locales guard what goes out on its own.
    """
    switches = await current_switches(session, candidate.vertical)
    if not (switches.auto_publish and candidate.would_publish):
        return False
    sources = await session.scalars(select(NewsSource).where(NewsSource.enabled.is_(True)))
    # Two websites, the company's own announcement, or a newsroom the owner trusts to stand
    # alone; anything else waits for a person.
    return auto_evidence_ok(usable, trusted_alone_sites(sources))


def _source_locked(document: GuideDocument, evidence: list[NewsEvidence]) -> GuideDocument:
    encoded = document.model_dump(mode="json")
    encoded["sources"] = [
        SourceRef(title=row.title, url=row.url, checked_on=row.retrieved_at.date()).model_dump(
            mode="json"
        )
        for row in evidence
        if row.role == "evidence"
    ]
    return GuideDocument.model_validate(encoded)


def _topic_linked(document: GuideDocument, vertical: str, locale: Locale) -> GuideDocument:
    encoded = document.model_dump(mode="json")
    topic = TOPIC_BY_VERTICAL[vertical]
    target = f"https://mokaair.com/{locale}/life/topics/{topic}"
    if not any(
        isinstance(block, dict) and block.get("type") == "link" and block.get("url") == target
        for block in encoded["blocks"]
    ):
        encoded["blocks"].append(
            LinkBlock(type="link", text=TOPIC_LINK_TEXT[locale], url=target).model_dump(mode="json")
        )
    return GuideDocument.model_validate(encoded)


async def _save_guide_bundle(
    session: AsyncSession,
    candidate: NewsCandidate,
    slug: str,
    event_date: Any,
    documents: dict[Locale, GuideDocument],
    *,
    actor: User | None = None,
    provenance: dict[str, Any] | None = None,
    commit: bool = True,
) -> tuple[GuideArticle, dict[Locale, int]]:
    """Save native revisions; an editor's caller can own the whole transaction.

    The automatic pipeline retains its original system actor and commit behavior.
    ``commit=False`` never commits part of an ingestion before its audit is written.
    """
    now = datetime.now(UTC)
    topic = await session.scalar(
        select(GuideTopic).where(
            GuideTopic.slug == TOPIC_BY_VERTICAL[candidate.vertical],
            GuideTopic.section == "life",
            GuideTopic.is_active.is_(True),
        )
    )
    if topic is None:
        raise AppError(503, "news_topic_unavailable", "新聞主題尚未建立")

    article = (
        await session.get(GuideArticle, candidate.guide_article_id)
        if candidate.guide_article_id
        else None
    )
    if article is None:
        collision = await session.scalar(select(GuideArticle).where(GuideArticle.slug == slug))
        if collision is not None:
            raise AppError(409, "news_slug_conflict", "新聞網址代稱已被使用")
        article = GuideArticle(
            id=uuid4(),
            slug=slug,
            kind="life",
            news_date=event_date,
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        session.add(article)
        session.add(GuideArticleTopic(article_id=article.id, topic_id=topic.id))
        candidate.guide_article_id = article.id

    versions: dict[Locale, int] = {}
    existing = {
        cast(Locale, row.locale): row
        for row in await session.scalars(
            select(GuideArticleLocale).where(GuideArticleLocale.article_id == article.id)
        )
    }
    for locale in LOCALES:
        typed_locale = cast(Locale, locale)
        encoded = documents[typed_locale].model_dump(mode="json")
        row = existing.get(typed_locale)
        if row is None:
            row = GuideArticleLocale(
                id=uuid4(),
                article_id=article.id,
                locale=locale,
                version=1,
                draft_json=encoded,
                created_at=now,
                updated_at=now,
            )
            session.add(row)
            version = 1
            action = "created"
        else:
            if row.published_version is not None:
                raise AppError(409, "news_article_already_published", "文章已有公開版本")
            version = row.version + 1
            row.version = version
            row.draft_json = encoded
            row.updated_at = now
            action = "draft_saved"
        session.add(
            GuideArticleRevision(
                article_locale_id=row.id,
                version=version,
                action=action,
                document_json=encoded,
                created_by_user_id=actor.id if actor else None,
                created_at=now,
            )
        )
        versions[typed_locale] = version
    audit(
        session,
        actor,
        "news_draft_bundle_saved",
        f"news-candidate:{candidate.id}",
        candidate_id=str(candidate.id),
        article_id=str(article.id),
        prompt_version=candidate.prompt_version,
        policy_version=candidate.policy_version,
        evidence_sha256=candidate.evidence_hash,
        **({"owner_bundle_provenance": provenance} if provenance is not None else {}),
    )
    if commit:
        await session.commit()
    else:
        await session.flush()
    return article, versions


class _Runs:
    """The pipeline run in progress, so a failure can be recorded against it."""

    def __init__(self, session: AsyncSession, candidate: NewsCandidate) -> None:
        self.session = session
        self.candidate = candidate
        self.active: NewsPipelineRun | None = None

    async def start(self, stage: str, *, provider: str | None, model: str | None) -> None:
        self.active = await _start_run(
            self.session, self.candidate, stage, provider=provider, model=model
        )

    async def finish(
        self,
        *,
        usage: dict[str, int] | None = None,
        model: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        assert self.active is not None
        await _finish_run(self.session, self.active, usage=usage, model=model, metadata=metadata)
        self.active = None


async def process_candidate(
    session: AsyncSession,
    redis: Redis,
    environment: Settings,
    candidate_id: UUID,
) -> str:
    """Run one candidate as far as it can go without a person.

    Stage one (owner decision, 2026-09-25): any source's article that is not a duplicate is
    drafted in Traditional Chinese, fact-checked against its evidence and assessed by Jev,
    then waits for the owner as ``news_zh_draft_ready``. Stage two runs once the owner has
    confirmed publication, or the review judge has approved the draft in the owner's place:
    the other four locales are translated and reviewed, the article is checked, saved and
    published. A re-verification of edited drafts runs the checks of both stages on the
    editor's text.
    """

    candidate = await session.get(NewsCandidate, candidate_id)
    if candidate is None:
        raise AppError(404, "news_candidate_not_found", "找不到新聞候選")
    outcome, settings = await _claim_capacity(session, candidate)
    if settings is None:
        return outcome

    runs = _Runs(session, candidate)
    try:
        evidence = list(
            await session.scalars(
                select(NewsEvidence)
                .where(NewsEvidence.candidate_id == candidate.id)
                .order_by(NewsEvidence.is_first_party.desc(), NewsEvidence.retrieved_at)
            )
        )
        if candidate.tier is None and _first_run(candidate):
            evidence = await _decide_tier(session, settings, candidate, evidence, runs)
        usable = [row for row in evidence if row.role == "evidence"]
        candidate.evidence_hash = evidence_fingerprint(
            [{"url": row.url, "content_hash": row.content_hash} for row in evidence]
        )
        if not evidence_present(usable):
            # Only lead-only pages: nothing a draft could cite.
            candidate.status = "needs_evidence"
            candidate.error_code = "news_evidence_insufficient"
            candidate.error_detail = "No evidence page from an evidence source was found."
            await session.commit()
            return "needs_evidence"

        reverify_requested = candidate.error_code in REVERIFY_MARKERS
        refreshed = candidate.error_code == EVIDENCE_REFRESH_MARKER
        resume_requested = candidate.error_code == RESUME_MARKER
        if (
            not reverify_requested
            and not resume_requested
            and candidate.human_decision == "publish"
            and "zh-TW" in candidate.draft_bundle_json
        ):
            # Stage two: the owner confirmed this verified Traditional Chinese draft.
            confirmed = GuideDocument.model_validate(candidate.draft_bundle_json["zh-TW"])
            if candidate.event_date is None:
                raise AppError(409, "news_draft_unavailable", "候選草稿資料不完整")
            return await _second_stage(
                session,
                redis,
                environment,
                settings,
                candidate,
                evidence,
                usable,
                runs,
                document=confirmed,
                slug=await _drafted_slug(session, candidate),
                event_date=candidate.event_date,
                localized=None,
                automatic=False,
            )
        if candidate.error_code == JUDGE_APPROVED_MARKER:
            # Stage two in the owner's place: the judge approved this verified draft. The
            # approval counts only while it is the judge's newest word, on this evidence,
            # about a draft whose verification still matches the stored text.
            approved = (
                await news_service.verified_zh_draft(session, candidate)
                if await _judge_verdict(session, candidate, "publish", "zh_draft") is not None
                else None
            )
            if approved is not None and candidate.event_date is not None:
                return await _second_stage(
                    session,
                    redis,
                    environment,
                    settings,
                    candidate,
                    evidence,
                    usable,
                    runs,
                    document=approved,
                    slug=await _drafted_slug(session, candidate),
                    event_date=candidate.event_date,
                    localized=None,
                    automatic=False,
                    judged=True,
                )
            # Nothing stands behind the marker any more: an ordinary new draft, which meets
            # every check again.
            candidate.error_code = None
            await session.commit()

        cross_category_review = False
        if await cleared_by_editor(session, candidate):
            # An editor, or the judge, already answered an uncertain check for this evidence.
            duplicate = "distinct"
        else:
            known = await known_stories(session, candidate)
            duplicate, confidence, duplicate_reasons = await ai.jev_duplicate_check(
                redis,
                environment,
                candidate.source_title,
                "\n".join(row.excerpt for row in evidence),
                known.titles,
            )
            if duplicate == "manual" and duplicate_reasons == ["quota_unavailable"]:
                # Jev's budget for the UTC day is spent, which says nothing about the story:
                # it waits for tomorrow's budget, not for an editor. On 2026-09-26 a backfill
                # held 207 of 243 candidates as uncertain duplicates for this reason alone.
                candidate.status = "discovered"
                if candidate.error_code not in KEPT_MARKERS:
                    candidate.error_code = JEV_QUOTA_PAUSED
                candidate.error_detail = (
                    "Jev's daily call budget is spent; the candidate runs again after 00:00 UTC."
                )
                await session.commit()
                return "jev_paused"
            semantic_verdict = duplicate
            cjk_cross_match = bool(known.cross_category_matches) and (
                has_cjk_title(candidate.source_title)
                or any(has_cjk_title(match.title) for match in known.cross_category_matches)
            )
            cross_category_review = bool(known.cross_category_matches) and (
                duplicate == "duplicate" or (duplicate == "distinct" and cjk_cross_match)
            )
            if cross_category_review:
                # Jev cannot name which title it matched. A cross-category lexical match
                # may be a separate development, so a high score cannot close it unseen.
                # Its CJK autopilot is disabled; a CJK "distinct" cannot clear the hit.
                duplicate = "manual"
                duplicate_reasons = [
                    *duplicate_reasons,
                    "cross_category_cjk_requires_review"
                    if semantic_verdict == "distinct"
                    else "cross_category_match_requires_review",
                ]
            # An uncertain answer holds the story and the hold replaces the marker. Should
            # the judge then call it distinct, this is how it knows a rewrite it ordered was
            # still waiting to be written (judge._rewrite_still_owed).
            interrupted = duplicate == "manual" and candidate.error_code == JUDGE_REDRAFT_MARKER
            details: dict[str, Any] = (
                {"interrupted": JUDGE_REDRAFT_MARKER} if interrupted else {}
            )
            if known.cross_category_matches:
                details["cross_category_matches"] = [
                    match.audit_json() for match in known.cross_category_matches
                ]
                details["semantic_verdict"] = semantic_verdict
            session.add(
                NewsAssessment(
                    candidate_id=candidate.id,
                    assessment_type="duplicate",
                    verdict="duplicate"
                    if duplicate == "duplicate"
                    else "manual"
                    if duplicate == "manual"
                    else "pass",
                    confidence=confidence,
                    provider="jev",
                    model=environment.jev_model,
                    reasons_json=duplicate_reasons,
                    details_json=details,
                    evidence_hash=candidate.evidence_hash,
                    prompt_version=candidate.prompt_version,
                )
            )
        if duplicate == "duplicate":
            candidate.status = "duplicate"
            _clear_reverify_marker(candidate)
            await session.commit()
            return "duplicate"
        if duplicate == "manual":
            await _manual(
                session,
                candidate,
                DUPLICATE_UNCERTAIN,
                "Cross-category duplicate needs review."
                if cross_category_review
                else "Semantic duplicate check was uncertain.",
            )
            return "manual_review"
        await session.commit()

        if resume_requested:
            return await _resume_saved_bundle(
                session, redis, environment, settings, candidate, usable, runs
            )

        reverify_documents: dict[Locale, GuideDocument] | None = None
        if reverify_requested:
            reverify_documents = {
                cast(Locale, locale): GuideDocument.model_validate(encoded)
                for locale, encoded in candidate.draft_bundle_json.items()
            }
            if set(reverify_documents) != set(LOCALES):
                raise AppError(422, "news_locale_bundle_incomplete", "五個語言版本必須完整")
            document = _source_locked(reverify_documents["zh-TW"], evidence)
            if candidate.guide_article_id is None:
                raise AppError(409, "news_draft_unavailable", "候選尚未建立可編輯草稿")
            article_for_slug = await session.get(GuideArticle, candidate.guide_article_id)
            if article_for_slug is None or candidate.event_date is None:
                raise AppError(409, "news_draft_unavailable", "候選草稿資料不完整")
            draft_slug = article_for_slug.slug
            draft_event_date = candidate.event_date
        else:
            directions: NewsAssessment | None = None
            if candidate.error_code == JUDGE_REDRAFT_MARKER:
                directions = await redraft_directions(session, candidate)
                if directions is None:
                    # No directions for this evidence stand behind the marker: an ordinary
                    # draft, and the row stops saying the judge steered it.
                    candidate.error_code = None
            # Which verdict steered this draft, for whoever reads the run afterwards.
            steered: dict[str, Any] = (
                {} if directions is None else {"judge_notes": str(directions.id)}
            )
            tier = cast(Tier, candidate.tier or "brief")
            notes: list[str] | None = None if directions is None else directions.reasons_json
            first: EditorialDraft | None = None
            shortfalls: list[str] = []
            # A draft that falls short of its tier is written once more with what it lacks
            # (tiering.draft_shortfalls). The second draft stands whatever its length.
            for attempt in range(2):
                await runs.start(
                    "draft" if attempt == 0 else DEPTH_REWRITE_STAGE,
                    provider=settings.writer_provider,
                    model=settings.writer_model,
                )
                if notes is None:
                    draft, usage, model = await ai.draft_article(
                        environment, settings, candidate, evidence
                    )
                else:
                    draft, usage, model = await ai.draft_article(
                        environment, settings, candidate, evidence, notes=notes
                    )
                if first is not None and not draft.eligible:
                    # The first draft was a story; asking for more of it does not make it
                    # stop being one. Keep the first and its shortfalls.
                    await runs.finish(
                        usage=usage, model=model, metadata={"slug": first.slug, "kept": "first"}
                    )
                    draft = first
                    break
                # The owner's switch for deep stories also turns on the length floors; with
                # it off a draft is taken as written, as before 2026-12-11.
                shortfalls = (
                    draft_shortfalls(draft.document, tier, sites=evidence_site_count(usable))
                    if draft.eligible and settings.deep_enabled
                    else []
                )
                # Stage two builds the article under this address after the owner confirms.
                await runs.finish(
                    usage=usage,
                    model=model,
                    metadata={
                        "slug": draft.slug,
                        **({"tier": tier} if settings.deep_enabled else {}),
                        **steered,
                        **({"shortfalls": shortfalls} if shortfalls else {}),
                    },
                )
                if not shortfalls or attempt == 1:
                    break
                first = draft
                notes = [*(notes or []), *shortfalls]
            if shortfalls and tier == "deep":
                # Not enough in the evidence for a long story: it is published as the brief
                # it turned out to be, and gives its place in the day's allowance back.
                candidate.tier = "brief"
            if not draft.eligible:
                if directions is not None:
                    # The judge asked for this rewrite and the writer now says there is no
                    # story. Two models disagree, so the owner decides: the code is not one
                    # the judge answers. The row is marked as handed back, which is what it
                    # is: the list shows the badge and counts it with the others.
                    candidate.judge_decision = "manual"
                    await _hold(
                        session,
                        candidate,
                        "needs_redraft",
                        "news_not_eligible",
                        draft.exclusion_reason,
                    )
                    return "needs_redraft"
                candidate.status = "rejected"
                candidate.error_code = "news_not_eligible"
                candidate.error_detail = draft.exclusion_reason
                await session.commit()
                return "rejected"
            candidate.event_date = draft.event_date
            candidate.claim_ledger_json = [claim.model_dump(mode="json") for claim in draft.claims]
            evidence_urls = {row.url for row in usable}
            unsupported_claim_urls = sorted(
                {
                    source_url
                    for claim in draft.claims
                    for source_url in claim.source_urls
                    if source_url not in evidence_urls
                }
            )
            if unsupported_claim_urls:
                await _needs_redraft(
                    session,
                    candidate,
                    "news_claim_source_invalid",
                    "Claim ledger cited non-evidence URLs: "
                    + "; ".join(unsupported_claim_urls[:5]),
                )
                return candidate.status
            document = with_crypto_disclaimer(
                _source_locked(draft.document, evidence), candidate.vertical, "zh-TW"
            )
            draft_slug = draft.slug
            draft_event_date = draft.event_date
        date_problems = event_date_problems(
            draft_event_date,
            draft_slug,
            [row.source_date or row.retrieved_at.date() for row in usable],
        )
        if date_problems:
            await _needs_redraft(
                session,
                candidate,
                "news_event_date_invalid",
                "; ".join(date_problems),
            )
            return candidate.status
        candidate.status = "verifying"
        await session.commit()

        verification_passed = False
        for verification_round in range(2):
            await runs.start(
                f"verification-{verification_round + 1}",
                provider=settings.verifier_provider,
                model=settings.verifier_model,
            )
            result, usage, model = await ai.verify_article(
                environment, settings, document, evidence
            )
            await runs.finish(usage=usage, model=model)
            session.add(
                NewsAssessment(
                    candidate_id=candidate.id,
                    assessment_type="verification",
                    verdict=result.verdict,
                    provider=settings.verifier_provider,
                    model=model,
                    reasons_json=result.issues,
                    details_json={
                        "round": verification_round + 1,
                        "document_sha256": document_fingerprint(document),
                    },
                    evidence_hash=candidate.evidence_hash,
                    prompt_version=candidate.prompt_version,
                )
            )
            if result.verdict == "pass":
                verification_passed = True
                break
            if result.verdict == "revise" and verification_round == 0 and result.corrected_document:
                document = with_crypto_disclaimer(
                    _source_locked(result.corrected_document, evidence),
                    candidate.vertical,
                    "zh-TW",
                )
                await session.commit()
                continue
            await session.commit()
            break
        if not verification_passed:
            await _needs_redraft(
                session,
                candidate,
                "news_verification_failed",
                "Independent verification did not pass.",
            )
            return candidate.status

        if reverify_documents is not None:
            return await _second_stage(
                session,
                redis,
                environment,
                settings,
                candidate,
                evidence,
                usable,
                runs,
                document=document,
                slug=draft_slug,
                event_date=draft_event_date,
                localized=reverify_documents,
                # Refreshed evidence is not an editor's text: Jev makes the last call, and
                # a story that may go out on its own does.
                automatic=refreshed and await _auto_publishable(session, candidate, usable),
                last_call=refreshed,
            )

        # End of stage one: keep the verified draft for the owner and ask Jev about it.
        candidate.draft_bundle_json = {"zh-TW": document.model_dump(mode="json")}
        candidate.lint_json = {}
        candidate.status = "jev_review"
        await session.commit()
        await runs.start("jev-zh-TW", provider="jev", model=environment.jev_model)
        decisions = await ai.jev_assessments(
            redis, environment, settings, candidate, {"zh-TW": document}, locales=("zh-TW",)
        )
        await runs.finish(
            usage={
                "input_tokens": sum(item.usage.get("input_tokens", 0) for item in decisions),
                "output_tokens": sum(item.usage.get("output_tokens", 0) for item in decisions),
            },
            metadata={"tiers": {item.locale: item.tier for item in decisions}},
        )
        for decision in decisions:
            session.add(
                NewsAssessment(
                    candidate_id=candidate.id,
                    assessment_type="jev",
                    locale=decision.locale,
                    verdict="pass" if decision.tier == "act" else "manual",
                    confidence=decision.confidence,
                    provider="jev",
                    model=environment.jev_model,
                    reasons_json=decision.reasons,
                    details_json={"tier": decision.tier},
                    evidence_hash=candidate.evidence_hash,
                    prompt_version=candidate.prompt_version,
                )
            )
        candidate.would_publish = bool(decisions) and all(
            item.tier == "act" for item in decisions
        )

        if await _auto_publishable(session, candidate, usable):
            return await _second_stage(
                session,
                redis,
                environment,
                settings,
                candidate,
                evidence,
                usable,
                runs,
                document=document,
                slug=draft_slug,
                event_date=draft_event_date,
                localized=None,
                automatic=True,
            )
        await _manual(
            session,
            candidate,
            ZH_DRAFT_READY,
            "A verified Traditional Chinese draft is waiting for the owner's decision.",
        )
        return "manual_review"
    except Exception as error:
        await session.rollback()
        # Every subscription account is full or unreachable and the owner chose waiting over
        # MiniMax (2026-09-26): nothing is wrong with the story, so it goes back to the queue
        # and the job tries again later (jobs.run_candidate).
        paused = isinstance(error, AppError) and error.code in SUBSCRIPTION_WAITS
        candidate = await session.get(NewsCandidate, candidate_id)
        if candidate is not None and candidate.status not in {
            "published",
            "manual_review",
            "shadow_review",
            "needs_evidence",
            "needs_redraft",
            "duplicate",
            "rejected",
        }:
            if paused:
                candidate.status = "discovered"
                # A re-verify keeps its marker, so the next run checks the saved article.
                if candidate.error_code not in KEPT_MARKERS:
                    candidate.error_code = SUBSCRIPTION_PAUSED
            else:
                candidate.status = "failed"
                if candidate.error_code not in KEPT_MARKERS:
                    candidate.error_code = type(error).__name__[:64]
            candidate.error_detail = f"{type(error).__name__}: {error}"[:4000]
        if runs.active is not None:
            run = await session.get(NewsPipelineRun, runs.active.id)
            if run is not None:
                run.status = "failed"
                code = cast(AppError, error).code if paused else type(error).__name__
                run.error_code = code[:64]
                run.error_detail = str(error)[:4000]
                run.finished_at = datetime.now(UTC)
        await session.commit()
        if paused:
            return "paused"
        raise


def _first_run(candidate: NewsCandidate) -> bool:
    """Nothing has been written for this candidate yet, so its tier is still open."""
    return (
        candidate.guide_article_id is None
        and not candidate.draft_bundle_json
        and candidate.error_code not in REVERIFY_MARKERS
        and candidate.error_code != RESUME_MARKER
    )


async def _decide_tier(
    session: AsyncSession,
    settings: NewsAutomationSettings,
    candidate: NewsCandidate,
    evidence: list[NewsEvidence],
    runs: _Runs,
) -> list[NewsEvidence]:
    """Decide deep or brief once, and return the evidence the story is written from.

    Other websites' reports of the same story are copied onto the candidate first
    (related.gather_related), because two websites are what a deep story needs. A story
    that stays a brief gives the copies back: it is written, and revalidated at
    publication, from its own evidence exactly as before.
    """
    if daily_allowance(settings, candidate.vertical) <= 0:
        candidate.tier = "brief"
        await session.commit()
        return evidence
    await runs.start(TIER_STAGE, provider=None, model=None)
    added = await gather_related(session, candidate, evidence)
    tier, reasons = await choose_tier(session, settings, candidate, [*evidence, *added])
    candidate.tier = tier
    if tier == "deep" and (
        ai.draft_input_tokens(candidate, [*evidence, *added]) > ai.STAGE_MAX_INPUT_TOKENS
    ):
        # Evidence is never cut to fit, so the long story is the one that gives way.
        tier, reasons = "brief", ["input_too_large"]
        candidate.tier = tier
    if tier == "brief":
        for row in added:
            await session.delete(row)
        added = []
    await runs.finish(
        metadata={"tier": tier, "reasons": reasons, "related": [row.url for row in added]}
    )
    return [*evidence, *added]


async def _drafted_slug(session: AsyncSession, candidate: NewsCandidate) -> str:
    """The article address the writer chose in stage one, kept on its draft run."""

    metadata = await session.scalar(
        select(NewsPipelineRun.metadata_json)
        .where(
            NewsPipelineRun.candidate_id == candidate.id,
            NewsPipelineRun.stage == "draft",
            NewsPipelineRun.status == "succeeded",
        )
        .order_by(NewsPipelineRun.started_at.desc())
        .limit(1)
    )
    slug = metadata.get("slug") if isinstance(metadata, dict) else None
    if not isinstance(slug, str) or not slug:
        raise AppError(409, "news_draft_unavailable", "候選草稿資料不完整")
    return slug


async def _approver(session: AsyncSession, candidate: NewsCandidate) -> User | None:
    """The administrator who confirmed publication, for the audit rows and revisions."""

    user_id = await session.scalar(
        select(NewsAssessment.created_by_user_id)
        .where(
            NewsAssessment.candidate_id == candidate.id,
            NewsAssessment.assessment_type == "human",
            NewsAssessment.verdict == "publish",
        )
        .order_by(NewsAssessment.created_at.desc())
        .limit(1)
    )
    return await session.get(User, user_id) if user_id is not None else None


async def _second_stage(
    session: AsyncSession,
    redis: Redis,
    environment: Settings,
    settings: NewsAutomationSettings,
    candidate: NewsCandidate,
    evidence: list[NewsEvidence],
    usable: list[NewsEvidence],
    runs: _Runs,
    *,
    document: GuideDocument,
    slug: str,
    event_date: date,
    localized: dict[Locale, GuideDocument] | None,
    automatic: bool,
    last_call: bool = False,
    judged: bool = False,
) -> str:
    """Finalize the source, translate (or take the editor's text), review and publish.

    Jev's last call runs on AI translations, and on a saved article re-checked against
    refreshed evidence (``last_call``); an editor's own re-verified text does not get it.
    ``judged`` says the judge, not the owner, approved the draft this starts from.
    """

    candidate.status = "locale_review"
    await session.commit()
    final_holds: list[str] = []
    if localized is None:
        # A rerun's zh-TW text still carries the last run's artwork and topic link; the
        # translators start from the words alone, and both come back after the reviews.
        document = _topic_linked(
            with_crypto_disclaimer(
                site_additions_removed(document), candidate.vertical, "zh-TW"
            ),
            candidate.vertical,
            "zh-TW",
        )
        documents: dict[Locale, GuideDocument] = {"zh-TW": document}
        # All translations and their reviews must start from the accepted final source,
        # including when a later target-locale edit falls back to its reviewed text.
        final_holds = await _final_edit(
            session,
            environment,
            settings,
            candidate,
            evidence,
            usable,
            runs,
            documents,
            locales=("zh-TW",),
        )
        document = site_additions_removed(documents["zh-TW"])
        for target in TARGET_LOCALES:
            await runs.start(
                f"translation-{target}",
                provider=settings.writer_provider,
                model=settings.writer_model,
            )
            translated, usage, model = await ai.translate_article(
                environment, settings, document, target
            )
            await runs.finish(usage=usage, model=model)
            documents[target] = translated.document
    else:
        documents = {**localized, "zh-TW": document}
    documents = {
        locale: _topic_linked(
            with_crypto_disclaimer(item, candidate.vertical, locale), candidate.vertical, locale
        )
        for locale, item in documents.items()
    }
    document = documents["zh-TW"]
    session.add(
        NewsAssessment(
            candidate_id=candidate.id,
            assessment_type="locale_review",
            locale="zh-TW",
            verdict="pass",
            provider=settings.verifier_provider,
            model=settings.verifier_model,
            reasons_json=[],
            details_json={
                "basis": "verified_source_locale",
                "document_sha256": document_fingerprint(document),
            },
            evidence_hash=candidate.evidence_hash,
            prompt_version=candidate.prompt_version,
        )
    )
    for locale in TARGET_LOCALES:
        translated_document = _source_locked(documents[locale], evidence)
        original_document = translated_document
        original_review: tuple[LocaleReviewResult, str] | None = None
        locale_passed = False
        for review_round in range(2):
            await runs.start(
                f"locale-{locale}-{review_round + 1}",
                provider=settings.verifier_provider,
                model=settings.verifier_model,
            )
            locale_result, usage, model = await ai.review_locale(
                environment, settings, document, locale, translated_document
            )
            await runs.finish(usage=usage, model=model)
            if locale_result.verdict == "pass":
                locale_passed = True
                session.add(
                    NewsAssessment(
                        candidate_id=candidate.id,
                        assessment_type="locale_review",
                        locale=locale,
                        verdict="pass",
                        provider=settings.verifier_provider,
                        model=model,
                        reasons_json=[],
                        details_json={
                            "round": review_round + 1,
                            "document_sha256": document_fingerprint(translated_document),
                        },
                        evidence_hash=candidate.evidence_hash,
                        prompt_version=candidate.prompt_version,
                    )
                )
                break
            if (
                locale_result.verdict == "revise"
                and review_round == 0
                and locale_result.corrected_document
            ):
                original_review = (locale_result, model)
                # The reviewer never saw the topic link, so its correction has none.
                translated_document = _topic_linked(
                    with_crypto_disclaimer(
                        _source_locked(locale_result.corrected_document, evidence),
                        candidate.vertical,
                        locale,
                    ),
                    candidate.vertical,
                    locale,
                )
                continue
            details: dict[str, Any] = {
                "round": review_round + 1,
                "document_sha256": document_fingerprint(translated_document),
            }
            if original_review is not None:
                # The correction will be discarded. Show issues about the original
                # draft; keep the correction's review only as diagnostic evidence.
                details = {
                    "round": 1,
                    "document_sha256": document_fingerprint(original_document),
                    "discarded_correction": {
                        **details,
                        "verdict": locale_result.verdict,
                        "issues": locale_result.issues,
                        "model": model,
                    },
                }
                locale_result, model = original_review
            session.add(
                NewsAssessment(
                    candidate_id=candidate.id,
                    assessment_type="locale_review",
                    locale=locale,
                    verdict="manual",
                    provider=settings.verifier_provider,
                    model=model,
                    reasons_json=locale_result.issues,
                    details_json=details,
                    evidence_hash=candidate.evidence_hash,
                    prompt_version=candidate.prompt_version,
                )
            )
            break
        documents[locale] = translated_document
        if not locale_passed:
            # Newly translated locales do not yet have guide drafts. Make the held
            # original readable in the candidate preview without saving a correction
            # over an editor's guide draft or changing any other locale.
            candidate.draft_bundle_json = {
                **candidate.draft_bundle_json,
                locale: original_document.model_dump(mode="json"),
            }
            await _needs_redraft(
                session,
                candidate,
                "news_locale_review_failed",
                f"{locale} review did not pass.",
            )
            return candidate.status

    if localized is None:
        # The source was finalized before translation. Finish the other locales against
        # that same source; an editor's own ``localized`` changes are never rewritten.
        final_holds.extend(
            await _final_edit(
                session,
                environment,
                settings,
                candidate,
                evidence,
                usable,
                runs,
                documents,
                locales=TARGET_LOCALES,
            )
        )

    return await _finish_bundle(
        session,
        redis,
        environment,
        settings,
        candidate,
        usable,
        runs,
        documents,
        slug=slug,
        event_date=event_date,
        final_holds=final_holds,
        last_call=localized is None or last_call,
        automatic=automatic,
        judged=judged,
    )


async def _finish_bundle(
    session: AsyncSession,
    redis: Redis,
    environment: Settings,
    settings: NewsAutomationSettings,
    candidate: NewsCandidate,
    usable: list[NewsEvidence],
    runs: _Runs,
    documents: dict[Locale, GuideDocument],
    *,
    slug: str,
    event_date: date,
    final_holds: list[str],
    last_call: bool,
    automatic: bool,
    judged: bool = False,
) -> str:
    """Draw the artwork, check and save the five-locale article, then publish or hold it.

    ``last_call`` asks Jev about every locale before a confirmed, automatic or judged
    article goes out; ``final_holds`` are the locales the final editor did not approve.
    ``judged`` says the judge approved the Traditional Chinese draft in the owner's place.
    """

    documents = await ensure_assets(session, candidate, documents)
    problems: dict[str, list[str]] = {
        locale: hard_policy_problems(
            item,
            cast(Vertical, candidate.vertical),
            locale,
            source_count=evidence_site_count(usable),
        )
        for locale, item in documents.items()
    }
    candidate.lint_json = problems
    candidate.draft_bundle_json = {
        locale: item.model_dump(mode="json") for locale, item in documents.items()
    }
    # Saved even when a check failed: a missing FAQ block or a forbidden word in one locale
    # is an edit in the guide editor and a re-verify, not a whole new draft (task
    # 2026-09-24-save-news-drafts-that-fail-hard). Saving publishes nothing; the publish
    # button and this stage both go through publication_bundle, which runs the checks again.
    await _save_guide_bundle(session, candidate, slug, event_date, documents)
    failing = [locale for locale, found in problems.items() if found]
    if failing:
        await _manual(
            session,
            candidate,
            "news_hard_checks_failed",
            f"Hard checks failed in {', '.join(failing)}; the article is saved unpublished. "
            "Fix it in the guide editor and re-verify.",
        )
        return "manual_review"
    confirmed = candidate.human_decision == "publish"
    # A person's confirmation keeps precedence, and a story that may go out on its own needs
    # nobody's: the judge's approval counts only where it is all the article has.
    by_judge = judged and not confirmed and not automatic
    if final_holds:
        await _manual(
            session,
            candidate,
            FINAL_EDIT_HOLD,
            f"The final editor held {', '.join(final_holds)}; see its issues below.",
        )
        return "manual_review"
    if last_call and (confirmed or automatic or by_judge):
        held = await _jev_final(session, redis, environment, settings, candidate, runs, documents)
        if held:
            await _manual(
                session,
                candidate,
                JEV_FINAL_HOLD,
                f"Jev's last call did not approve {', '.join(held)} for publication.",
            )
            return "manual_review"
    if not confirmed and not automatic and not by_judge:
        # An edited article nobody has confirmed yet waits for the publish button.
        _clear_reverify_marker(candidate)
        await _manual(
            session,
            candidate,
            READY_TO_PUBLISH,
            "The checked five-locale article is waiting for the publish button.",
        )
        return "manual_review"
    try:
        checked, versions = await news_service.publication_bundle(session, candidate, redis)
    except AppError as problem:
        if problem.code != "news_evidence_changed":
            raise
        await _manual(session, candidate, "news_evidence_changed", problem.detail)
        return "manual_review"
    approval: NewsAssessment | None = None
    if by_judge:
        approval = await _judge_verdict(session, candidate, "publish", "zh_draft")
        # The judge acts only while all four switches are on, and translating took a while:
        # an owner who turned one off meanwhile publishes this article themselves.
        if approval is None or not (await current_switches(session, candidate.vertical)).judge:
            await _manual(
                session,
                candidate,
                READY_TO_PUBLISH,
                "The judge approved the draft, and AI review stopped applying to this story "
                "before the article went out: a switch was turned off or the approval was "
                "replaced. The checked five-locale article is waiting for the publish button.",
            )
            return "manual_review"
    _clear_reverify_marker(candidate)
    if confirmed:
        actor = await _approver(session, candidate)
        reason = candidate.human_reason or "The owner confirmed publication."
        metadata: dict[str, Any] = {"human_override": True, "confirmed_stage": "zh_draft"}
    elif approval is not None:
        actor = None
        reason = judge_publish_reason(approval.reasons_json)
        metadata = {
            "judge": True,
            "judge_provider": approval.provider,
            "judge_model": approval.model,
            "judged_stage": "zh_draft",
            "model": environment.jev_model,
            "editor_model": settings.editor_model,
        }
        audit(
            session,
            None,
            "news_candidate_judge_published",
            f"news-candidate:{candidate.id}",
            candidate_id=str(candidate.id),
            article_id=str(candidate.guide_article_id),
            judged_stage="zh_draft",
            judge_provider=approval.provider,
            judge_model=approval.model,
            assessment_id=str(approval.id),
            prompt_version=candidate.prompt_version,
            evidence_sha256=candidate.evidence_hash,
        )
    else:
        actor = None
        reason = "The final editor and Jev's last call approved all five locales."
        metadata = {"model": environment.jev_model, "editor_model": settings.editor_model}
        audit(
            session,
            None,
            "news_candidate_auto_published",
            f"news-candidate:{candidate.id}",
            candidate_id=str(candidate.id),
            article_id=str(candidate.guide_article_id),
            model=environment.jev_model,
            prompt_version=candidate.prompt_version,
            evidence_sha256=candidate.evidence_hash,
        )
    await news_service.publish_news_bundle(
        session, candidate, actor, checked, versions, reason=reason, metadata=metadata
    )
    return "published"


async def _resume_saved_bundle(
    session: AsyncSession,
    redis: Redis,
    environment: Settings,
    settings: NewsAutomationSettings,
    candidate: NewsCandidate,
    usable: list[NewsEvidence],
    runs: _Runs,
) -> str:
    """Finish a five-locale article that a check stopped after the final editor.

    From 2026-10-01 until #1201 (2026-10-04) every automatic article failed the hard checks
    for a process figure the pipeline no longer drew, and until #1136 such an article was
    kept only on the candidate. Its translations, locale reviews and final edits are on
    record, so it continues where it stopped: the hard checks, the final editor's recorded
    verdicts, Jev's last call and publication, which checks the recorded verification and
    reviews against the saved text again. Nothing is drafted or translated again.
    """

    documents = {
        cast(Locale, locale): GuideDocument.model_validate(encoded)
        for locale, encoded in candidate.draft_bundle_json.items()
    }
    if set(documents) != set(LOCALES):
        raise AppError(422, "news_locale_bundle_incomplete", "五個語言版本必須完整")
    if candidate.event_date is None:
        raise AppError(409, "news_draft_unavailable", "候選草稿資料不完整")
    slug = await _drafted_slug(session, candidate)
    candidate.status = "locale_review"
    await session.commit()
    return await _finish_bundle(
        session,
        redis,
        environment,
        settings,
        candidate,
        usable,
        runs,
        documents,
        slug=slug,
        event_date=candidate.event_date,
        final_holds=await _recorded_final_holds(session, candidate, documents),
        last_call=True,
        automatic=await _auto_publishable(session, candidate, usable),
    )


async def _recorded_final_holds(
    session: AsyncSession, candidate: NewsCandidate, documents: dict[Locale, GuideDocument]
) -> list[str]:
    """Locales whose latest final edit did not approve exactly the stored text.

    A locale with no final edit on record, or whose record describes other text, counts as
    held: the article is saved and waits for a person instead of going out on its own.
    """

    latest: dict[str, NewsAssessment] = {}
    for row in await session.scalars(
        select(NewsAssessment)
        .where(
            NewsAssessment.candidate_id == candidate.id,
            NewsAssessment.assessment_type == "locale_review",
            NewsAssessment.evidence_hash == candidate.evidence_hash,
        )
        .order_by(NewsAssessment.created_at.desc())
    ):
        if row.locale is not None and (row.details_json or {}).get("stage") == "final_edit":
            latest.setdefault(row.locale, row)
    held: list[str] = []
    for locale in ("zh-TW", *TARGET_LOCALES):
        record = latest.get(locale)
        if (
            record is None
            or record.verdict != "pass"
            or record.details_json.get("document_sha256") != document_fingerprint(documents[locale])
        ):
            held.append(locale)
    return held


async def _final_edit(
    session: AsyncSession,
    environment: Settings,
    settings: NewsAutomationSettings,
    candidate: NewsCandidate,
    evidence: list[NewsEvidence],
    usable: list[NewsEvidence],
    runs: _Runs,
    documents: dict[Locale, GuideDocument],
    *,
    locales: tuple[Locale, ...],
) -> list[str]:
    """Finalize the selected locales in place; return the locales the editor held.

    An edit may not break a site check its input passed (on 2026-09-26 one rewrote the
    crypto disclaimer out of its callout in all five locales): the editor gets one more call
    with the checks it broke, and if they are still broken the locale keeps its reviewed
    text.
    """

    source = documents["zh-TW"]
    vertical = cast(Vertical, candidate.vertical)
    sites = evidence_site_count(usable)

    def broken(before: GuideDocument, after: GuideDocument, locale: Locale) -> list[str]:
        was = set(hard_policy_problems(before, vertical, locale, source_count=sites))
        now = hard_policy_problems(after, vertical, locale, source_count=sites)
        return sorted({problem for problem in now if problem not in was})

    def edited(document: GuideDocument, locale: Locale) -> GuideDocument:
        return _topic_linked(
            with_crypto_disclaimer(_source_locked(document, evidence), candidate.vertical, locale),
            candidate.vertical,
            locale,
        )

    held: list[str] = []
    for locale in locales:
        original = documents[locale]
        await runs.start(
            f"final-edit-{locale}", provider=settings.editor_provider, model=settings.editor_model
        )
        edit, usage, model = await ai.final_edit(
            environment, settings, source, locale, original, evidence
        )
        await runs.finish(usage=usage, model=model)
        issues = list(edit.issues)
        passed = edit.verdict == "pass" or (
            edit.verdict == "revise" and edit.corrected_document is not None
        )
        revised = False
        if edit.verdict == "revise" and edit.corrected_document is not None:
            candidate_document = edited(edit.corrected_document, locale)
            problems = broken(original, candidate_document, locale)
            if problems:
                await runs.start(
                    f"final-edit-{locale}-checks",
                    provider=settings.editor_provider,
                    model=settings.editor_model,
                )
                retry, usage, model = await ai.final_edit(
                    environment,
                    settings,
                    source,
                    locale,
                    candidate_document,
                    evidence,
                    problems=problems,
                )
                await runs.finish(usage=usage, model=model)
                if retry.verdict == "revise" and retry.corrected_document is not None:
                    candidate_document = edited(retry.corrected_document, locale)
                problems = broken(original, candidate_document, locale)
            if problems:
                issues.append(
                    "The edit was not kept: it broke "
                    + "; ".join(problems)
                    + ". The reviewed translation stays."
                )
            else:
                documents[locale] = candidate_document
                revised = True
        fingerprint = document_fingerprint(documents[locale])
        details: dict[str, Any] = {
            "stage": "final_edit",
            "revised": revised,
            "document_sha256": fingerprint,
            "source_document_sha256": document_fingerprint(source),
        }
        session.add(
            NewsAssessment(
                candidate_id=candidate.id,
                assessment_type="locale_review",
                locale=locale,
                verdict="pass" if passed else "manual",
                provider=settings.editor_provider,
                model=model,
                reasons_json=issues,
                details_json=details,
                evidence_hash=candidate.evidence_hash,
                prompt_version=candidate.prompt_version,
            )
        )
        if revised and locale == "zh-TW":
            # The published zh-TW text is the editor's, checked against the same evidence;
            # publication looks for a verification of exactly that text.
            # Save it with that assessment: if translation fails next, an owner can retry
            # the verified draft instead of finding an old preview with a newer hash.
            candidate.draft_bundle_json = {
                **candidate.draft_bundle_json,
                "zh-TW": documents["zh-TW"].model_dump(mode="json"),
            }
            session.add(
                NewsAssessment(
                    candidate_id=candidate.id,
                    assessment_type="verification",
                    verdict="pass",
                    provider=settings.editor_provider,
                    model=model,
                    reasons_json=issues,
                    details_json=details,
                    evidence_hash=candidate.evidence_hash,
                    prompt_version=candidate.prompt_version,
                )
            )
        if not passed:
            held.append(locale)
        await session.commit()
    return held


async def _jev_final(
    session: AsyncSession,
    redis: Redis,
    environment: Settings,
    settings: NewsAutomationSettings,
    candidate: NewsCandidate,
    runs: _Runs,
    documents: dict[Locale, GuideDocument],
) -> list[str]:
    """Jev's last call on the saved five locales; return the ones it did not approve."""

    candidate.status = "jev_review"
    await session.commit()
    await runs.start("jev-final", provider="jev", model=environment.jev_model)
    decisions = await ai.jev_assessments(redis, environment, settings, candidate, documents)
    await runs.finish(
        usage={
            "input_tokens": sum(item.usage.get("input_tokens", 0) for item in decisions),
            "output_tokens": sum(item.usage.get("output_tokens", 0) for item in decisions),
        },
        metadata={"tiers": {item.locale: item.tier for item in decisions}},
    )
    for decision in decisions:
        session.add(
            NewsAssessment(
                candidate_id=candidate.id,
                assessment_type="jev",
                locale=decision.locale,
                verdict="pass" if decision.tier == "act" else "manual",
                confidence=decision.confidence,
                provider="jev",
                model=environment.jev_model,
                reasons_json=decision.reasons,
                details_json={"tier": decision.tier, "stage": "final"},
                evidence_hash=candidate.evidence_hash,
                prompt_version=candidate.prompt_version,
            )
        )
    await session.commit()
    approved = {item.locale for item in decisions if item.tier == "act"}
    return [locale for locale in ("zh-TW", *TARGET_LOCALES) if locale not in approved]


async def recover_stalled_candidates(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    limit: int = 20,
    older_than: timedelta = STALE_AFTER,
) -> list[UUID]:
    """Fail candidates whose job died mid-pipeline and return the ones to run again.

    A worker stopped by a deploy or by the job timeout leaves its candidate in an
    in-flight status that nothing moves on. It keeps holding a concurrency slot, so with
    the default of one per vertical the whole vertical stops and every other candidate
    defers forever. The scheduler waits ``STALE_AFTER`` because a job may still be
    running; the news worker passes ``older_than=0`` when it starts, when none can be.
    """

    current = now or datetime.now(UTC)
    rows = list(
        await session.scalars(
            select(NewsCandidate)
            .where(
                NewsCandidate.status.in_(ACTIVE_STATUSES),
                func.coalesce(NewsCandidate.processing_started_at, NewsCandidate.updated_at)
                <= current - older_than,
            )
            .order_by(NewsCandidate.processing_started_at, NewsCandidate.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
        )
    )
    rerun: list[UUID] = []
    for row in rows:
        stalled_in = row.status
        for run in await session.scalars(
            select(NewsPipelineRun).where(
                NewsPipelineRun.candidate_id == row.id, NewsPipelineRun.status == "running"
            )
        ):
            run.status = "failed"
            run.error_code = "news_processing_stale"
            run.error_detail = "The worker stopped before this stage finished."
            run.finished_at = current
        recoveries = int(
            await session.scalar(
                select(func.count())
                .select_from(NewsPipelineRun)
                .where(
                    NewsPipelineRun.candidate_id == row.id,
                    NewsPipelineRun.stage == STALE_RECOVERY_STAGE,
                )
            )
            or 0
        )
        session.add(
            NewsPipelineRun(
                candidate_id=row.id,
                stage=STALE_RECOVERY_STAGE,
                status="failed",
                attempt=recoveries + 1,
                idempotency_key=f"{row.id}:{STALE_RECOVERY_STAGE}:{recoveries + 1}",
                error_code="news_processing_stale",
                error_detail=f"Stalled in {stalled_in}.",
                started_at=current,
                finished_at=current,
            )
        )
        row.status = "failed"
        # A stalled re-verification keeps its marker, so the rerun re-verifies the edited
        # drafts instead of writing new ones over them.
        if row.error_code not in KEPT_MARKERS:
            row.error_code = "news_processing_stale"
        row.error_detail = f"The worker stopped while this candidate was in {stalled_in}."
        if recoveries < MAX_AUTOMATIC_RECOVERIES:
            rerun.append(row.id)
    await session.commit()
    return rerun


async def orphaned_candidates(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    limit: int = 20,
    jev_budget_left: bool = False,
) -> list[UUID]:
    """Discovered candidates that no queued job will pick up.

    ``jev_budget_left`` says today's Jev budget has room again, which happens when the owner
    raises it after it ran out (2026-09-27): the candidates paused for it run now instead of
    after 00:00 UTC. No job waits for a paused candidate, so they skip the orphan delay too.
    """

    settings = await settings_row(session)
    if not settings.enabled:
        await session.rollback()
        return []
    current = now or datetime.now(UTC)
    paused = and_(
        NewsCandidate.error_code.is_not(None), NewsCandidate.error_code == JEV_QUOTA_PAUSED
    )
    orphaned = and_(
        NewsCandidate.updated_at < current - ORPHAN_AFTER,
        # Paused for Jev's budget: nothing to do until the UTC day that spent it is
        # over, and then this sweep is what runs it again, 20 a minute.
        or_(
            not_(paused),
            NewsCandidate.updated_at
            < datetime.combine(current.astimezone(UTC).date(), time.min, UTC),
        ),
    )
    ids = list(
        await session.scalars(
            select(NewsCandidate.id)
            .where(
                NewsCandidate.status == "discovered",
                or_(orphaned, paused) if jev_budget_left else orphaned,
            )
            .order_by(NewsCandidate.updated_at, NewsCandidate.id)
            .limit(limit)
        )
    )
    await session.rollback()
    return ids
