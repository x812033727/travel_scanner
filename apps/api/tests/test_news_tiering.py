"""Deep stories and briefs: who is written long, from which pages, and what a draft must hold.

The pure rules run without a database. The rest runs the real pipeline on SQLite with the
model calls replaced, the way ``test_news_pipeline`` does.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from sqlalchemy import Table, select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import get_settings
from app.db import Base
from app.guides.models import (
    GuideArticle,
    GuideArticleAlias,
    GuideArticleLink,
    GuideArticleLocale,
    GuideArticleRevision,
    GuideArticleTopic,
    GuideSearchEntry,
    GuideTopic,
)
from app.guides.schemas import GuideDocument
from app.models import AdminAuditLog, User
from app.news_automation import ai, pipeline, service, tiering
from app.news_automation.models import (
    NewsAssessment,
    NewsAsset,
    NewsAutomationSettings,
    NewsCandidate,
    NewsEvidence,
    NewsPipelineRun,
    NewsSource,
)
from app.news_automation.related import MAX_RELATED_PAGES, gather_related
from app.news_automation.schemas import EditorialDraft, SettingsWrite, VerificationResult

TODAY = datetime.now(UTC).date()
EVENT_DAY = TODAY - timedelta(days=1)
SLUG = f"ai-news-gpt-6-launch-{EVENT_DAY:%Y%m%d}"
OWN_URL = "https://openai.example/blog/gpt-6"
OTHER_URL = "https://newsroom.example/2026/gpt-6-launch"
TITLE = "OpenAI launches GPT-6 for every paid plan"
OTHER_TITLE = "OpenAI launches GPT-6 model with new pricing"
LONG = "The model is available to every paid plan from today. " * 80  # about 4,300 characters

TABLES = (
    NewsAutomationSettings,
    NewsSource,
    NewsCandidate,
    NewsEvidence,
    NewsPipelineRun,
    NewsAssessment,
    NewsAsset,
    GuideArticle,
    GuideArticleLocale,
    GuideArticleRevision,
    GuideTopic,
    GuideArticleTopic,
    GuideSearchEntry,
    GuideArticleAlias,
    GuideArticleLink,
    AdminAuditLog,
    User,
)


@dataclass
class Page:
    url: str
    excerpt: str
    is_first_party: bool = False
    role: str = "evidence"


def document(*, body: int, headings: int, table: bool) -> GuideDocument:
    blocks: list[dict[str, Any]] = []
    for index in range(headings):
        blocks.append({"type": "heading", "text": f"第 {index + 1} 段", "level": 2})
    blocks.append({"type": "paragraph", "text": "字" * body})
    if table:
        blocks.append({"type": "table", "header": ["項目"], "rows": [["值"]]})
    return GuideDocument.model_validate(
        {"title": "GPT-6 發布", "description": "發生了什麼。", "blocks": blocks, "sources": []}
    )


def test_a_story_needs_two_websites_and_enough_text_to_be_written_deep() -> None:
    own = Page(OWN_URL, LONG, is_first_party=True)
    other = Page(OTHER_URL, LONG)
    assert tiering.deep_refusals(TITLE, [own, other]) == []
    # 2 sites x 2, first party 2, an announcing title 1, 8,600 characters 0.86.
    assert tiering.deep_score(TITLE, [own, other]) == pytest.approx(7.864, abs=0.01)
    # One website, however long, is one voice.
    assert tiering.deep_refusals(TITLE, [own, Page(OWN_URL + "/faq", LONG)])[0] == "sites:1/2"
    # Two websites with a paragraph each leave nothing to write 3,000 characters from.
    thin = tiering.deep_refusals(TITLE, [Page(OWN_URL, "short", True), Page(OTHER_URL, "short")])
    assert thin[0] == "evidence_characters:10/6000"
    # A lead-only page is never cited, so it is not a second website.
    lead = Page(OTHER_URL, LONG, role="lead_only")
    assert "sites:1/2" in tiering.deep_refusals(TITLE, [own, lead])


def test_a_title_that_announces_something_usable_counts_in_either_language() -> None:
    assert tiering.actionable_title("Google 正式推出 Gemini 4")
    assert tiering.actionable_title("Anthropic announces new pricing")
    assert not tiering.actionable_title("A researcher reflects on a year of agents")


def test_each_tier_names_what_a_draft_still_lacks() -> None:
    assert (
        tiering.draft_shortfalls(document(body=900, headings=3, table=True), "brief", sites=1) == []
    )
    short = tiering.draft_shortfalls(document(body=300, headings=3, table=True), "brief", sites=1)
    assert len(short) == 1 and "at least 800" in short[0]

    assert (
        tiering.draft_shortfalls(document(body=3200, headings=5, table=True), "deep", sites=2) == []
    )
    lacking = tiering.draft_shortfalls(
        document(body=1500, headings=3, table=False), "deep", sites=1
    )
    assert [note.split(";")[0].split(":")[0][:24] for note in lacking] == [
        "The body runs 1500 chara",
        "The article has 3 level-",
        "A deep story needs a com",
        "The evidence comes from ",
    ]
    # The notes go to the writer as revision notes: they may ask, they may not state a fact.
    assert all("http" not in note for note in lacking)


def test_the_writer_gets_the_base_rules_and_one_addendum() -> None:
    brief, deep = ai.writer_instructions(None), ai.writer_instructions("deep")
    assert brief.startswith(ai.WRITER_INSTRUCTIONS) and deep.startswith(ai.WRITER_INSTRUCTIONS)
    assert ai.BRIEF_WRITER_ADDENDUM in brief and ai.DEEP_WRITER_ADDENDUM not in brief
    assert ai.DEEP_WRITER_ADDENDUM in deep and ai.BRIEF_WRITER_ADDENDUM not in deep
    assert ai.writer_instructions("brief") == brief
    # The two things a deep story must never do to reach its length.
    assert "Never guess availability and never convert a currency" in deep
    assert "never from\nrepeating a point" in deep
    assert EditorialDraft.model_fields["claims"].metadata[1].max_length == 80


def test_the_allowance_turns_over_at_midnight_in_taipei() -> None:
    late = datetime(2026, 12, 11, 15, 59, tzinfo=UTC)  # 23:59 in Taipei
    assert tiering.taipei_day_start(late) == datetime(2026, 12, 10, 16, 0, tzinfo=UTC)
    assert tiering.taipei_day_start(late + timedelta(minutes=1)) == datetime(
        2026, 12, 11, 16, 0, tzinfo=UTC
    )


def test_a_settings_save_without_the_deep_fields_is_valid() -> None:
    written = SettingsWrite.model_validate(
        {
            "enabled": True,
            "global_concurrency": 2,
            "per_vertical_concurrency": 1,
            "min_shadow_days": 14,
            "min_shadow_candidates": 50,
            "min_human_agreement": 0.95,
            "jev_act_confidence": 0.9,
            "prompt_version": "news-v1",
            "policy_version": "news-policy-v1",
        }
    )
    assert (written.deep_enabled, written.deep_daily_ai) == (None, None)
    assert set(service.DEEP_KEYS) <= set(SettingsWrite.model_fields)


async def database() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    engine = create_async_engine("sqlite+aiosqlite://")
    tables = cast(list[Table], [model.__table__ for model in TABLES])
    async with engine.begin() as connection:
        await connection.run_sync(lambda sync: Base.metadata.create_all(sync, tables=tables))
    return engine, async_sessionmaker(engine, expire_on_commit=False)


async def seed_story(
    session: AsyncSession,
    *,
    title: str,
    url: str,
    first_party: bool,
    status: str = "discovered",
    tier: str | None = None,
    started: datetime | None = None,
    excerpt: str = LONG,
) -> NewsCandidate:
    source = NewsSource(
        name=f"Source {uuid4()}",
        url=f"https://{uuid4().hex}.example/feed",
        format="rss",
        role="evidence",
        vertical="ai",
        is_first_party=first_party,
        enabled=True,
    )
    session.add(source)
    await session.flush()
    marker = uuid4().hex
    candidate = NewsCandidate(
        source_id=source.id,
        vertical="ai",
        status=status,
        tier=tier,
        canonical_url=url,
        source_title=title,
        normalized_title=f"{title.casefold()} {marker}",
        content_hash=marker * 2,
        idempotency_key=marker * 2,
        processing_started_at=started,
    )
    session.add(candidate)
    await session.flush()
    session.add(
        NewsEvidence(
            candidate_id=candidate.id,
            role="evidence",
            is_first_party=first_party,
            url=url,
            title=title,
            source_date=EVENT_DAY,
            content_hash=marker * 2,
            excerpt=excerpt,
        )
    )
    await session.commit()
    return candidate


async def evidence_of(session: AsyncSession, candidate: NewsCandidate) -> list[NewsEvidence]:
    return list(
        await session.scalars(select(NewsEvidence).where(NewsEvidence.candidate_id == candidate.id))
    )


@pytest.mark.asyncio
async def test_another_websites_report_of_the_same_story_becomes_evidence() -> None:
    engine, factory = await database()
    async with factory() as session:
        candidate = await seed_story(session, title=TITLE, url=OWN_URL, first_party=True)
        # Closed as a duplicate of this very story: exactly the page the writer never saw.
        await seed_story(
            session, title=OTHER_TITLE, url=OTHER_URL, first_party=False, status="duplicate"
        )
        # The same website again, an unrelated story, and a page with nothing in it.
        await seed_story(session, title=OTHER_TITLE, url=OWN_URL + "/pricing", first_party=True)
        await seed_story(
            session,
            title="Chainalysis reports on stablecoin flows",
            url="https://chain.example/report",
            first_party=True,
        )
        await seed_story(
            session,
            title=OTHER_TITLE,
            url="https://stub.example/gpt-6",
            first_party=False,
            excerpt="Subscribe to read.",
        )
        own = await evidence_of(session, candidate)
        added = await gather_related(session, candidate, own)
        await session.commit()
        stored = await evidence_of(session, candidate)
    await engine.dispose()

    assert [row.url for row in added] == [OTHER_URL]
    assert {row.url for row in stored} == {OWN_URL, OTHER_URL}
    copy = next(row for row in stored if row.url == OTHER_URL)
    assert (copy.role, copy.is_first_party, copy.excerpt) == ("evidence", False, LONG)
    assert MAX_RELATED_PAGES == 4


@pytest.mark.asyncio
async def test_the_daily_allowance_and_the_switch_decide_who_is_deep() -> None:
    engine, factory = await database()
    async with factory() as session:
        settings = NewsAutomationSettings(id=1, enabled=True)
        session.add(settings)
        candidate = await seed_story(session, title=TITLE, url=OWN_URL, first_party=True)
        pages = [Page(OWN_URL, LONG, True), Page(OTHER_URL, LONG)]

        # Shipped off: every story is a brief until the owner turns it on.
        assert await tiering.choose_tier(session, settings, candidate, pages) == (
            "brief",
            ["deep_off"],
        )
        settings.deep_enabled, settings.deep_daily_ai = True, 1
        assert await tiering.choose_tier(session, settings, candidate, pages) == ("deep", [])
        assert (await tiering.choose_tier(session, settings, candidate, pages[:1]))[0] == "brief"

        # Today's one deep story is taken; a duplicate or yesterday's does not take it.
        now = datetime.now(UTC)
        await seed_story(
            session,
            title="Dup",
            url="https://a.example/1",
            first_party=False,
            status="duplicate",
            tier="deep",
            started=now,
        )
        await seed_story(
            session,
            title="Old",
            url="https://a.example/2",
            first_party=False,
            status="published",
            tier="deep",
            started=now - timedelta(days=2),
        )
        assert await tiering.choose_tier(session, settings, candidate, pages) == ("deep", [])
        await seed_story(
            session,
            title="Taken",
            url="https://a.example/3",
            first_party=False,
            status="published",
            tier="deep",
            started=now,
        )
        assert await tiering.choose_tier(session, settings, candidate, pages) == (
            "brief",
            ["daily_allowance:1/1"],
        )
    await engine.dispose()


def editorial(doc: GuideDocument, *, eligible: bool = True) -> EditorialDraft:
    return EditorialDraft.model_validate(
        {
            "eligible": eligible,
            "exclusion_reason": "" if eligible else "Not a story.",
            "vertical": "ai",
            "event_date": EVENT_DAY.isoformat(),
            "slug": SLUG,
            "topics": ["ai-news"],
            "claims": [{"claim": "GPT-6 shipped.", "source_urls": [OWN_URL, OTHER_URL]}],
            "document": doc.model_dump(mode="json"),
        }
    )


async def run_first_stage(
    monkeypatch: pytest.MonkeyPatch, drafts: list[EditorialDraft], *, deep: bool
) -> tuple[NewsCandidate, AsyncMock, list[NewsPipelineRun], list[NewsEvidence]]:
    engine, factory = await database()
    async with factory() as session:
        session.add(NewsAutomationSettings(id=1, enabled=True, deep_enabled=deep, deep_daily_ai=3))
        session.add(GuideTopic(slug="ai-news", section="life", names_json={"zh-TW": "AI 新聞"}))
        candidate = await seed_story(session, title=TITLE, url=OWN_URL, first_party=True)
        await seed_story(
            session, title=OTHER_TITLE, url=OTHER_URL, first_party=False, status="duplicate"
        )

    draft = AsyncMock(side_effect=[(item, {}, "writer") for item in drafts])
    monkeypatch.setattr(ai, "draft_article", draft)
    monkeypatch.setattr(ai, "jev_duplicate_check", AsyncMock(return_value=("distinct", 0.01, [])))
    monkeypatch.setattr(
        ai,
        "verify_article",
        AsyncMock(return_value=(VerificationResult(verdict="pass"), {}, "checker")),
    )

    async def jev(*_args: Any, **_kwargs: Any) -> list[ai.JevLocaleDecision]:
        return [ai.JevLocaleDecision("zh-TW", "hold", 0.4, [], {})]

    monkeypatch.setattr(ai, "jev_assessments", jev)

    async with factory() as session:
        assert (
            await pipeline.process_candidate(session, Mock(), get_settings(), candidate.id)
            == "manual_review"
        )
        stored = await session.get(NewsCandidate, candidate.id)
        assert stored is not None
        runs = list(
            await session.scalars(
                select(NewsPipelineRun)
                .where(NewsPipelineRun.candidate_id == candidate.id)
                .order_by(NewsPipelineRun.started_at, NewsPipelineRun.stage)
            )
        )
        rows = await evidence_of(session, stored)
    await engine.dispose()
    return stored, draft, runs, rows


@pytest.mark.asyncio
async def test_a_deep_story_is_drafted_once_from_both_websites(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    full = editorial(document(body=3200, headings=5, table=True))
    stored, draft, runs, rows = await run_first_stage(monkeypatch, [full], deep=True)

    assert stored.tier == "deep"
    assert {row.url for row in rows} == {OWN_URL, OTHER_URL}
    assert draft.await_count == 1
    # The writer was handed both pages, with no notes on the first draft.
    assert {row.url for row in draft.await_args.args[3]} == {OWN_URL, OTHER_URL}
    assert "notes" not in draft.await_args.kwargs
    stages = {run.stage: run.metadata_json for run in runs}
    assert stages[pipeline.TIER_STAGE] == {"tier": "deep", "reasons": [], "related": [OTHER_URL]}
    assert stages["draft"] == {"slug": SLUG, "tier": "deep"}
    assert pipeline.DEPTH_REWRITE_STAGE not in stages


@pytest.mark.asyncio
async def test_a_short_deep_draft_is_rewritten_once_and_then_published_as_a_brief(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    short = editorial(document(body=1200, headings=3, table=True))
    stored, draft, runs, _rows = await run_first_stage(monkeypatch, [short, short], deep=True)

    assert draft.await_count == 2
    notes = draft.await_args.kwargs["notes"]
    assert len(notes) == 2 and "at least 3000" in notes[0] and "level-2 headings" in notes[1]
    assert stored.tier == "brief"
    assert set(stored.draft_bundle_json) == {"zh-TW"}
    stages = {run.stage: run.metadata_json for run in runs}
    assert stages[pipeline.DEPTH_REWRITE_STAGE]["shortfalls"] == notes


@pytest.mark.asyncio
async def test_a_rewrite_that_says_there_is_no_story_keeps_the_first_draft(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    short = editorial(document(body=1200, headings=5, table=True))
    refused = editorial(document(body=10, headings=0, table=False), eligible=False)
    stored, draft, runs, _rows = await run_first_stage(monkeypatch, [short, refused], deep=True)

    assert draft.await_count == 2
    assert (stored.status, stored.error_code) == ("manual_review", "news_zh_draft_ready")
    assert stored.tier == "brief"
    stages = {run.stage: run.metadata_json for run in runs}
    assert stages[pipeline.DEPTH_REWRITE_STAGE] == {"slug": SLUG, "kept": "first"}


@pytest.mark.asyncio
async def test_with_the_switch_off_a_story_is_a_brief_written_as_before(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tiny = editorial(document(body=20, headings=0, table=False))
    tiny.claims[0].source_urls = [OWN_URL]
    stored, draft, runs, rows = await run_first_stage(monkeypatch, [tiny], deep=False)

    assert stored.tier == "brief"
    assert draft.await_count == 1
    assert [row.url for row in rows] == [OWN_URL]
    assert {run.stage: run.metadata_json for run in runs}["draft"] == {"slug": SLUG}
    assert pipeline.TIER_STAGE not in {run.stage for run in runs}
