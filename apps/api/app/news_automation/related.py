"""Other websites' reports of the same story, taken from what the scanner already stored.

A candidate's own evidence is the page it was found on and the few pages that page links
to. The other outlets' versions of the same event usually sit in the table as separate
candidates: the first one drafted becomes the article and the rest are closed as duplicates,
so their pages were never read by the writer. ``gather_related`` copies those pages onto the
candidate as evidence, which is what lets a story be written from several websites
(owner decision, 2026-12-11).

Nothing is fetched here. A copied row keeps its hashes and retrieval time, so publication
revalidates it against the live page exactly like the candidate's own evidence.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.jev import estimate_tokens
from app.news_automation.duplicates import _cross_title_match
from app.news_automation.models import NewsCandidate, NewsEvidence
from app.news_automation.policy import MIN_BODY_CHARACTERS, evidence_site

RELATED_WINDOW = timedelta(days=14)
MAX_RELATED_PAGES = 4
# Candidates whose titles are compared; a bound on rows, not on model calls.
MAX_COMPARED = 400
# Room the copied pages may take in the writer's input. The stage limit is 64,000 tokens
# for instructions, schema and every evidence page; a page is never cut to fit.
RELATED_TOKEN_BUDGET = 30_000


async def gather_related(
    session: AsyncSession,
    candidate: NewsCandidate,
    evidence: list[NewsEvidence],
    *,
    now: datetime | None = None,
) -> list[NewsEvidence]:
    """Add up to four pages from other websites that report this story; return the new rows.

    A page is taken only from a website the candidate has no page from, so the copies add
    sources and never repeat one. The closest titles go first. The caller commits.
    """

    current = now or datetime.now(UTC)
    others = (
        await session.execute(
            select(NewsCandidate.id, NewsCandidate.source_title)
            .where(
                NewsCandidate.id != candidate.id,
                NewsCandidate.created_at >= current - RELATED_WINDOW,
            )
            .order_by(NewsCandidate.created_at.desc())
            .limit(MAX_COMPARED)
        )
    ).all()
    ranked: list[tuple[float, UUID]] = []
    for other_id, title in others:
        match = _cross_title_match(candidate.source_title, title)
        if match is not None:
            ranked.append((match[0], other_id))
    if not ranked:
        return []
    ranked.sort(key=lambda item: item[0], reverse=True)
    likeness = {other_id: score for score, other_id in ranked}

    pages = list(
        await session.scalars(
            select(NewsEvidence)
            .where(
                NewsEvidence.candidate_id.in_(list(likeness)),
                NewsEvidence.role == "evidence",
            )
            .order_by(NewsEvidence.is_first_party.desc(), NewsEvidence.retrieved_at)
        )
    )
    pages.sort(key=lambda row: likeness[row.candidate_id], reverse=True)

    urls = {row.url for row in evidence}
    sites = {evidence_site(row.url) for row in evidence}
    spent = 0
    added: list[NewsEvidence] = []
    for page in pages:
        if len(added) >= MAX_RELATED_PAGES:
            break
        site = evidence_site(page.url)
        if page.url in urls or site in sites or len(page.excerpt) < MIN_BODY_CHARACTERS:
            continue
        cost = estimate_tokens(page.excerpt)
        if spent + cost > RELATED_TOKEN_BUDGET:
            continue
        copy = NewsEvidence(
            candidate_id=candidate.id,
            role="evidence",
            is_first_party=page.is_first_party,
            url=page.url,
            title=page.title,
            retrieved_at=page.retrieved_at,
            source_date=page.source_date,
            etag=page.etag,
            last_modified=page.last_modified,
            content_hash=page.content_hash,
            body_hash=page.body_hash,
            excerpt=page.excerpt,
        )
        session.add(copy)
        added.append(copy)
        urls.add(page.url)
        sites.add(site)
        spent += cost
    if added:
        await session.flush()
    return added
