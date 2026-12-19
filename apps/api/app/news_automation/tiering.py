"""Which stories are written deep, and what a draft of each tier must contain.

The owner decided on 2026-12-11 that automated news read as a short rewrite of one vendor
page: a few stories a day are written long from several websites ("deep") and every other
story stays a short report ("brief"). The tier is decided once, on a candidate's first run,
from its evidence: a deep story needs pages from two different websites and enough text to
write from, and each vertical has a daily allowance the owner sets.

Everything here except ``deep_used_today`` and ``choose_tier`` is a pure function, so the
rules can be read and tested without a database or a model.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta, timezone
from typing import Literal, Protocol
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.guides.pack_ingest import _body_length
from app.guides.schemas import GuideDocument, TableBlock
from app.news_automation.models import NewsAutomationSettings, NewsCandidate
from app.news_automation.policy import evidence_site
from app.site_pages.schemas import HeadingBlock

Tier = Literal["brief", "deep"]

# Running text of the Traditional Chinese draft (pack_ingest._body_length): paragraphs,
# lists, tables, callouts, summary and FAQ, without title, captions or link labels.
BRIEF_MIN_BODY = 800
DEEP_MIN_BODY = 3_000
# What happened, background, comparison, what a reader in Taiwan can do, what is unknown.
DEEP_MIN_HEADINGS = 5
DEEP_MIN_SITES = 2
# Evidence a 3,000-character story can be drawn from without padding.
DEEP_MIN_EVIDENCE_CHARACTERS = 6_000
DEEP_MIN_SCORE = 6.0
# A candidate in one of these never became a story, so it gives its place back.
_NOT_A_STORY = ("duplicate", "rejected", "failed", "needs_evidence")
# The site's readers are in Taiwan; the allowance turns over at their midnight.
TAIPEI = timezone(timedelta(hours=8))

_LATIN = re.compile(r"[a-z0-9]+")
# A launch, a price or availability change is what a reader can act on today.
_ACTIONABLE = frozenset(
    {
        "launch",
        "launches",
        "launched",
        "release",
        "releases",
        "released",
        "unveil",
        "unveils",
        "unveiled",
        "introduces",
        "introducing",
        "announces",
        "available",
        "availability",
        "rollout",
        "pricing",
        "price",
        "prices",
        "free",
        "plan",
        "plans",
    }
)
_ACTIONABLE_CJK = ("推出", "發布", "發表", "上線", "開放", "降價", "調價", "免費", "方案", "正式")


class EvidenceRow(Protocol):
    role: str
    url: str
    is_first_party: bool
    excerpt: str


def _usable(rows: Iterable[EvidenceRow]) -> list[EvidenceRow]:
    return [row for row in rows if row.role == "evidence"]


def actionable_title(title: str) -> bool:
    folded = unicodedata.normalize("NFKC", title).casefold()
    return bool(set(_LATIN.findall(folded)) & _ACTIONABLE) or any(
        cue in folded for cue in _ACTIONABLE_CJK
    )


def deep_score(title: str, rows: Iterable[EvidenceRow]) -> float:
    """How well a story can carry a long article, from what the scanner already stored.

    Two points a website, two for a first-party page, one for a title that announces
    something a reader can use, and up to three for the amount of evidence text.
    """

    usable = _usable(rows)
    sites = {evidence_site(row.url) for row in usable}
    characters = sum(len(row.excerpt) for row in usable)
    return (
        2.0 * len(sites)
        + (2.0 if any(row.is_first_party for row in usable) else 0.0)
        + (1.0 if actionable_title(title) else 0.0)
        + min(3.0, characters / 10_000)
    )


def deep_refusals(title: str, rows: Iterable[EvidenceRow]) -> list[str]:
    """Why this evidence cannot carry a deep story; empty when it can."""

    usable = _usable(rows)
    sites = {evidence_site(row.url) for row in usable}
    characters = sum(len(row.excerpt) for row in usable)
    reasons: list[str] = []
    if len(sites) < DEEP_MIN_SITES:
        reasons.append(f"sites:{len(sites)}/{DEEP_MIN_SITES}")
    if characters < DEEP_MIN_EVIDENCE_CHARACTERS:
        reasons.append(f"evidence_characters:{characters}/{DEEP_MIN_EVIDENCE_CHARACTERS}")
    score = deep_score(title, usable)
    if score < DEEP_MIN_SCORE:
        reasons.append(f"score:{score:.1f}/{DEEP_MIN_SCORE:.1f}")
    return reasons


def daily_allowance(settings: NewsAutomationSettings, vertical: str) -> int:
    if not settings.deep_enabled:
        return 0
    return int(getattr(settings, f"deep_daily_{vertical}"))


def taipei_day_start(now: datetime | None = None) -> datetime:
    current = (now or datetime.now(UTC)).astimezone(TAIPEI)
    return current.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


async def deep_used_today(
    session: AsyncSession, vertical: str, *, excluding: UUID, now: datetime | None = None
) -> int:
    return int(
        await session.scalar(
            select(func.count())
            .select_from(NewsCandidate)
            .where(
                NewsCandidate.tier == "deep",
                NewsCandidate.vertical == vertical,
                NewsCandidate.id != excluding,
                NewsCandidate.status.not_in(_NOT_A_STORY),
                NewsCandidate.processing_started_at >= taipei_day_start(now),
            )
        )
        or 0
    )


async def choose_tier(
    session: AsyncSession,
    settings: NewsAutomationSettings,
    candidate: NewsCandidate,
    rows: Iterable[EvidenceRow],
    *,
    now: datetime | None = None,
) -> tuple[Tier, list[str]]:
    """The tier for a candidate's first run, and why it is not deep when it is a brief."""

    allowance = daily_allowance(settings, candidate.vertical)
    if allowance <= 0:
        return "brief", ["deep_off"]
    usable = _usable(rows)
    reasons = deep_refusals(candidate.source_title, usable)
    if reasons:
        return "brief", reasons
    used = await deep_used_today(session, candidate.vertical, excluding=candidate.id, now=now)
    if used >= allowance:
        return "brief", [f"daily_allowance:{used}/{allowance}"]
    return "deep", []


def draft_shortfalls(document: GuideDocument, tier: Tier, *, sites: int) -> list[str]:
    """What a Traditional Chinese draft of this tier still lacks, as notes for the writer.

    The notes ask for more of what the evidence already holds, never for a new fact: the
    writer reads them as ``revision_notes`` and the verifier still checks every claim.
    """

    body = _body_length(document)
    notes: list[str] = []
    if tier == "brief":
        if body < BRIEF_MIN_BODY:
            notes.append(
                f"The body runs {body} characters; a brief needs at least {BRIEF_MIN_BODY}. "
                "Add the details the evidence already gives: conditions, limits, dates, who "
                "can use it and what changes compared with before."
            )
        return notes
    if body < DEEP_MIN_BODY:
        notes.append(
            f"The body runs {body} characters; a deep story needs at least {DEEP_MIN_BODY}. "
            "Use more of the evidence pages: background from the other websites, concrete "
            "numbers, conditions and what each source adds or disputes."
        )
    headings = sum(
        1 for block in document.blocks if isinstance(block, HeadingBlock) and block.level == 2
    )
    if headings < DEEP_MIN_HEADINGS:
        notes.append(
            f"The article has {headings} level-2 headings; a deep story needs at least "
            f"{DEEP_MIN_HEADINGS}: what happened, background, comparison, what a reader in "
            "Taiwan can do now, and what is still unknown."
        )
    if not any(isinstance(block, TableBlock) for block in document.blocks):
        notes.append("A deep story needs a comparison table drawn from the evidence.")
    if sites < DEEP_MIN_SITES:
        notes.append(
            f"The evidence comes from {sites} website; a deep story needs {DEEP_MIN_SITES}."
        )
    return notes
