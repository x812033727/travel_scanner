"""Reading published travel intel and guide articles, and the lookups both sides share.

Authoring lives in ``app.guides.admin_service``. The split is not only tidiness: everything
raised from this module is a sentence a reader can be shown, and
``tests/test_error_localization.py`` holds public modules to a translated sentence for every
error code. Keeping the operator errors out of here keeps that boundary honest.
"""

from __future__ import annotations

import base64
import hashlib
import json
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal, cast
from urllib.parse import urlsplit
from uuid import UUID

from sqlalchemy import Integer, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.sql.functions import GenericFunction

from app.affiliates.content_links import PARTNERS_BY_CODE, link_key, partner_link_problem
from app.affiliates.sub_id import coarse_sub_id
from app.destinations.catalog import DESTINATIONS, DestinationProfile, destination_for_id
from app.destinations.localized import city_name, country_label
from app.guides import links
from app.guides.alias_store import public_aliases as search_aliases
from app.guides.models import (
    GuideArticle,
    GuideArticleLocale,
    GuideArticleRevision,
    GuideArticleTopic,
    GuideTopic,
)
from app.guides.publication import article_is_live, published_filters
from app.guides.schemas import (
    KINDS,
    SECTION_KINDS,
    SLUG_PATTERN,
    DestinationFacet,
    DestinationFacetList,
    GuideDocument,
    Kind,
    ListSort,
    PartnerLinkBlock,
    PublicArticle,
    PublicList,
    PublicPartnerLink,
    PublicSummary,
    PublishedDocument,
    Section,
    SitemapCount,
    SitemapEntry,
    SitemapList,
    SitemapSummary,
    TopicOption,
)
from app.guides.series import article_navigation, resolve_article_links, term_set_for
from app.guides.taxonomy import parent_slugs, topic_ids_including_children, topic_option
from app.i18n import LOCALES, Locale
from app.models import AffiliateClick, AnalyticsEvent
from app.problems import AppError

MAX_PAGE = 50
MAX_TRENDING = 20
TRENDING_WINDOW_DAYS = 14
# The largest page ``GET /guides/sitemap`` answers, and its default: a caller that predates
# paging still gets the newest thousand rows in one call, and a paging caller asks for less.
SITEMAP_LIMIT = 1000
# Lifestyle articles index only in the primary locale during AdSense review so translated
# lifestyle pages, YMYL crypto news and single-source news rewrites do not dilute site-wide
# content quality signals. Travel guides remain indexable across every published locale.
LIFE_INDEXED_LOCALE: Locale = "zh-TW"
NEWS_INDEXED_LOCALE: Locale = LIFE_INDEXED_LOCALE
MIN_INDEXED_NEWS_SOURCES = 2
NOINDEX_LIFE_SLUG_PREFIXES: tuple[str, ...] = ("crypto-news-",)


class _JsonSourcesCount(GenericFunction[int]):
    """Number of items in the JSON ``sources`` array (0 when absent or not an array)."""

    type = Integer()
    name = "json_sources_count"
    inherit_cache = True


@compiles(_JsonSourcesCount, "postgresql")
def _compile_json_sources_count_pg(element: Any, compiler: Any, **kw: Any) -> str:
    col = compiler.process(list(element.clauses)[0], **kw)
    return (
        f"CASE WHEN json_typeof(({col})::json -> 'sources') = 'array' "
        f"THEN json_array_length(({col})::json -> 'sources') ELSE 0 END"
    )


@compiles(_JsonSourcesCount)
def _compile_json_sources_count_sqlite(element: Any, compiler: Any, **kw: Any) -> str:
    col = compiler.process(list(element.clauses)[0], **kw)
    return (
        f"CASE WHEN json_type({col}, '$.sources') = 'array' "
        f"THEN json_array_length({col}, '$.sources') ELSE 0 END"
    )


def _published_source_count() -> ColumnElement[int]:
    """Published revision source count, falling back to draft_json if outerjoin has no row."""
    return func.coalesce(
        _JsonSourcesCount(GuideArticleRevision.document_json),
        _JsonSourcesCount(GuideArticleLocale.draft_json),
    )


def _sitemap_indexable_filters() -> tuple[Any, ...]:
    """Predicate limiting lifestyle indexing to high-value zh-TW content.

    All travel guides (``howto``, ``intel``) remain indexable across every published locale.
    Lifestyle articles (``life``) index only in ``zh-TW``, exclude ``crypto-news-*``, and
    require at least ``MIN_INDEXED_NEWS_SOURCES`` cited sources for dated news stories.
    """
    slug_allowed = and_(
        *(~GuideArticle.slug.startswith(prefix) for prefix in NOINDEX_LIFE_SLUG_PREFIXES)
    )
    return (
        or_(
            GuideArticle.kind != "life",
            and_(
                GuideArticleLocale.locale == LIFE_INDEXED_LOCALE,
                slug_allowed,
                or_(
                    GuideArticle.news_date.is_(None),
                    _published_source_count() >= MIN_INDEXED_NEWS_SOURCES,
                ),
            ),
        ),
    )


def kind_filter(kind: Kind | None, section: Section | None) -> tuple[Kind, ...] | None:
    """The kinds a listing may show. ``None`` means no restriction; an empty tuple means
    the caller asked for a combination nothing satisfies (``?section=life&kind=intel``).

    Callers must treat the empty tuple as "answer with nothing", never as "no filter":
    the latter would let lifestyle articles leak into a travel list that only set a kind.
    """
    if section is None:
        return None if kind is None else (kind,)
    kinds = SECTION_KINDS[section]
    if kind is None:
        return kinds
    return (kind,) if kind in kinds else ()


def country_slug(country: str) -> str:
    """The URL form of a catalog country name: ``South Korea`` -> ``south-korea``."""
    return "-".join(country.strip().casefold().split())


def destinations_in_country(country: str) -> list[DestinationProfile]:
    """Every catalog destination whose country has this slug; empty for an unknown one.

    Empty is what the caller must answer with -- a filter on a country the catalog does not
    know is a request for nothing, not for everything.
    """
    wanted = country_slug(country)
    return [profile for profile in DESTINATIONS if country_slug(profile.country) == wanted]


def _target(article_id: UUID, locale: str | None = None) -> str:
    """AdminAuditLog.target is String(128) and a slug may be 120 characters, so the slug
    cannot go in here. The id also survives a slug rename, which the audit trail should."""
    return f"guide:{article_id}:{locale}" if locale else f"guide:{article_id}"


def document_hash(document: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(document, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def destination_label(destination_id: str | None, locale: Locale) -> str | None:
    profile = destination_for_id(destination_id)
    return city_name(profile, locale) if profile is not None else None


# --- shared lookups -----------------------------------------------------------


async def _topics_for(
    session: AsyncSession, article_ids: list[UUID]
) -> dict[UUID, list[GuideTopic]]:
    if not article_ids:
        return {}
    rows = await session.execute(
        select(GuideArticleTopic.article_id, GuideTopic)
        .join(GuideTopic, GuideTopic.id == GuideArticleTopic.topic_id)
        .where(GuideArticleTopic.article_id.in_(article_ids))
        .order_by(GuideTopic.display_order, GuideTopic.slug)
    )
    grouped: dict[UUID, list[GuideTopic]] = {}
    for article_id, topic in rows:
        grouped.setdefault(article_id, []).append(topic)
    return grouped


async def _topic_options_for(
    session: AsyncSession, article_ids: list[UUID], locale: Locale
) -> dict[UUID, list[TopicOption]]:
    """The topic chips of each article, with a sub-topic naming its parent so the reader's
    side can link the chip to the right hub. Counts are not filled in here: a chip on a
    card is a label, and the numbers belong to the vocabulary read."""
    grouped = await _topics_for(session, article_ids)
    parents = await parent_slugs(session, [topic for items in grouped.values() for topic in items])
    return {
        article_id: [
            topic_option(
                item, locale, parent=parents.get(item.parent_id) if item.parent_id else None
            )
            for item in items
        ]
        for article_id, items in grouped.items()
    }


async def _locale_rows(
    session: AsyncSession, article_ids: list[UUID]
) -> dict[UUID, list[GuideArticleLocale]]:
    if not article_ids:
        return {}
    rows = await session.scalars(
        select(GuideArticleLocale)
        .where(GuideArticleLocale.article_id.in_(article_ids))
        .order_by(GuideArticleLocale.locale)
        # The writes above are conditional UPDATEs the ORM does not see, and the session
        # keeps instances across commit (expire_on_commit=False). Without this the detail
        # response echoes the version the caller just superseded.
        .execution_options(populate_existing=True)
    )
    grouped: dict[UUID, list[GuideArticleLocale]] = {}
    for row in rows:
        grouped.setdefault(row.article_id, []).append(row)
    return grouped


async def _published_document(
    session: AsyncSession, row: GuideArticleLocale
) -> PublishedDocument | None:
    if row.published_version is None:
        return None
    revision = await session.scalar(
        select(GuideArticleRevision).where(
            GuideArticleRevision.article_locale_id == row.id,
            GuideArticleRevision.version == row.published_version,
            GuideArticleRevision.action == "published",
        )
    )
    if revision is None:
        # A damaged pointer must never turn the current draft into a public fallback.
        raise AppError(503, "guide_article_unavailable", "暫時無法取得這篇文章，請稍後再試")
    document = GuideDocument.model_validate(revision.document_json)
    return PublishedDocument(
        **document.model_dump(),
        version=revision.version,
        published_at=row.published_at or revision.created_at,
        modified_at=revision.created_at,
    )


# --- public reads -------------------------------------------------------------


def _encode_cursor(published_at: datetime, slug: str) -> str:
    raw = json.dumps([published_at.isoformat(), slug], separators=(",", ":"))
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _decode_cursor(cursor: str | None) -> tuple[datetime, str] | None:
    if not cursor:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        stamp, slug = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        return datetime.fromisoformat(stamp), str(slug)
    except (ValueError, TypeError):
        # A cursor the reader hand-edited is a bad request, not a server fault, and it
        # must not silently return page one as if it were the page they asked for.
        raise AppError(422, "guide_cursor_invalid", "分頁資訊無效，請重新瀏覽") from None


def _encode_curated_cursor(
    featured: bool, display_order: int, published_at: datetime, slug: str
) -> str:
    """The curated order's keyset: every key it sorts by, tagged so a cursor minted under
    one order is refused under the other instead of silently restarting the list."""
    raw = json.dumps(
        ["curated", featured, display_order, published_at.isoformat(), slug],
        separators=(",", ":"),
    )
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _decode_curated_cursor(cursor: str | None) -> tuple[bool, int, datetime, str] | None:
    if not cursor:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        tag, featured, order, stamp, slug = json.loads(
            base64.urlsafe_b64decode(padded.encode()).decode()
        )
        if tag != "curated" or not isinstance(featured, bool) or not isinstance(order, int):
            raise ValueError("not a curated cursor")
        if isinstance(order, bool):
            raise ValueError("not a curated cursor")
        return featured, order, datetime.fromisoformat(stamp), str(slug)
    except (ValueError, TypeError):
        # A ``latest`` cursor lands here too (two parts, no tag): a "see more" link minted
        # before a listing changed its order is a stale request, not page one of the new.
        raise AppError(422, "guide_cursor_invalid", "分頁資訊無效，請重新瀏覽") from None


def _encode_news_cursor(news_date: date | None, published_at: datetime, slug: str) -> str:
    """The news order's keyset, tagged like the curated one. The day is null past the last
    dated row, where the undated pieces of a news topic follow."""
    raw = json.dumps(
        ["news", news_date.isoformat() if news_date else None, published_at.isoformat(), slug],
        separators=(",", ":"),
    )
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _decode_news_cursor(cursor: str | None) -> tuple[date | None, datetime, str] | None:
    if not cursor:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        tag, day, stamp, slug = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        if tag != "news" or not (day is None or isinstance(day, str)):
            raise ValueError("not a news cursor")
        return (
            date.fromisoformat(day) if day is not None else None,
            datetime.fromisoformat(stamp),
            str(slug),
        )
    except (ValueError, TypeError):
        # A ``latest`` or ``curated`` cursor has a different length and lands here too.
        raise AppError(422, "guide_cursor_invalid", "分頁資訊無效，請重新瀏覽") from None


async def public_list(
    session: AsyncSession,
    locale: Locale,
    *,
    kind: Kind | None = None,
    section: Section | None = None,
    destination: str | None = None,
    country: str | None = None,
    topic: str | None = None,
    cursor: str | None = None,
    limit: int = 20,
    sort: ListSort = "latest",
) -> PublicList:
    kinds = kind_filter(kind, section)
    if kinds is not None and not kinds:
        return PublicList(articles=[], next_cursor=None)
    size = min(max(limit, 1), MAX_PAGE)
    topic_ids = await topic_ids_including_children(session, topic) if topic else None
    if topic_ids is not None and not topic_ids:
        # An unknown topic, like an impossible kind/section pair, is a request for nothing.
        return PublicList(articles=[], next_cursor=None)
    query = (
        select(GuideArticle, GuideArticleLocale)
        .join(GuideArticleLocale, GuideArticleLocale.article_id == GuideArticle.id)
        .where(GuideArticleLocale.locale == locale, *published_filters())
    )
    if kinds:
        query = query.where(GuideArticle.kind.in_(kinds))
    if destination:
        query = query.where(GuideArticle.destination_id == destination.casefold())
    if country:
        ids = [profile.id for profile in destinations_in_country(country)]
        if not ids:
            return PublicList(articles=[], next_cursor=None)
        query = query.where(GuideArticle.destination_id.in_(ids))
    if topic_ids:
        # The parent's id and its children's: an article filed under ``ai-terms`` answers
        # the ``ai`` filter without also having to carry ``ai``.
        query = query.where(
            GuideArticle.id.in_(
                select(GuideArticleTopic.article_id).where(
                    GuideArticleTopic.topic_id.in_(topic_ids)
                )
            )
        )
    ordering: tuple[Any, ...]
    if sort == "curated":
        curated = _decode_curated_cursor(cursor)
        if curated is not None:
            featured, order, stamp, slug = curated
            same_featured = GuideArticle.featured.is_(featured)
            same_order = and_(same_featured, GuideArticle.display_order == order)
            after = [
                and_(same_featured, GuideArticle.display_order > order),
                and_(same_order, GuideArticleLocale.published_at < stamp),
                and_(
                    same_order,
                    GuideArticleLocale.published_at == stamp,
                    GuideArticle.slug > slug,
                ),
            ]
            if featured:
                # Featured rows sort first, so after the last featured one come the rest.
                after.append(GuideArticle.featured.is_(False))
            query = query.where(or_(*after))
        ordering = (
            GuideArticle.featured.desc(),
            GuideArticle.display_order,
            GuideArticleLocale.published_at.desc(),
            GuideArticle.slug,
        )
    elif sort == "news":
        news = _decode_news_cursor(cursor)
        if news is not None:
            day, stamp, slug = news
            later_in_day = or_(
                GuideArticleLocale.published_at < stamp,
                and_(GuideArticleLocale.published_at == stamp, GuideArticle.slug > slug),
            )
            if day is None:
                # Already among the undated rows: only the rest of them follow.
                query = query.where(GuideArticle.news_date.is_(None), later_in_day)
            else:
                query = query.where(
                    or_(
                        GuideArticle.news_date < day,
                        GuideArticle.news_date.is_(None),
                        and_(GuideArticle.news_date == day, later_in_day),
                    )
                )
        # ``IS NULL`` first is false for every dated row, so they lead and the undated rows
        # follow -- NULLS LAST spelled so SQLite and PostgreSQL agree on it.
        ordering = (
            GuideArticle.news_date.is_(None),
            GuideArticle.news_date.desc(),
            GuideArticleLocale.published_at.desc(),
            GuideArticle.slug,
        )
    else:
        position = _decode_cursor(cursor)
        if position is not None:
            stamp, slug = position
            query = query.where(
                (GuideArticleLocale.published_at < stamp)
                | ((GuideArticleLocale.published_at == stamp) & (GuideArticle.slug > slug))
            )
        ordering = (GuideArticleLocale.published_at.desc(), GuideArticle.slug)
    rows = list(await session.execute(query.order_by(*ordering).limit(size + 1)))
    has_more = len(rows) > size
    rows = rows[:size]
    topics = await _topic_options_for(session, [article.id for article, _ in rows], locale)
    articles: list[PublicSummary] = []
    for article, row in rows:
        published = await _published_document(session, row)
        if published is None:
            continue
        articles.append(
            PublicSummary(
                slug=article.slug,
                kind=cast(Kind, article.kind),
                destination_id=article.destination_id,
                destination_label=destination_label(article.destination_id, locale),
                topics=topics.get(article.id, []),
                title=published.title,
                description=published.description,
                hero=published.hero,
                published_at=published.published_at,
                valid_until=article.valid_until,
                news_date=article.news_date,
                source_count=len(published.sources),
                featured=article.featured,
            )
        )
    last = rows[-1] if rows and has_more else None
    next_cursor: str | None = None
    if last is not None:
        last_article, last_row = last
        last_stamp = last_row.published_at or last_row.updated_at
        if sort == "curated":
            next_cursor = _encode_curated_cursor(
                last_article.featured, last_article.display_order, last_stamp, last_article.slug
            )
        elif sort == "news":
            next_cursor = _encode_news_cursor(last_article.news_date, last_stamp, last_article.slug)
        else:
            next_cursor = _encode_cursor(last_stamp, last_article.slug)
    return PublicList(articles=articles, next_cursor=next_cursor)


def _epoch(stamp: datetime | None) -> float:
    if stamp is None:
        return 0.0
    aware = stamp.replace(tzinfo=UTC) if stamp.tzinfo is None else stamp
    return aware.timestamp()


def _parse_article_route(path: str) -> tuple[Kind, str] | None:
    """Inverse of ``app.analytics.service.normalize_path`` for public guide routes."""
    parts = [part for part in path.split("/") if part]
    kind: Kind
    if len(parts) == 3 and parts[0] == "guides" and parts[1] in ("intel", "howto"):
        kind = "intel" if parts[1] == "intel" else "howto"
        slug = parts[2]
    elif len(parts) == 2 and parts[0] == "life":
        kind = "life"
        slug = parts[1]
    else:
        return None
    if SLUG_PATTERN.fullmatch(slug) is None:
        return None
    return kind, slug


async def public_trending(
    session: AsyncSession,
    locale: Locale,
    *,
    kind: Kind | None = None,
    section: Section | None = None,
    topic: str | None = None,
    limit: int = 6,
) -> PublicList:
    """Published articles ranked by real non-bot ``page_view`` traffic over the rolling
    window, backfilled with ``curated`` picks when fewer articles have views yet.

    View counts are never returned or invented: this endpoint orders real articles honestly
    and falls back to editorial picks on a cold window.
    """
    kinds = kind_filter(kind, section)
    if kinds is not None and not kinds:
        return PublicList(articles=[], next_cursor=None)
    size = min(max(limit, 1), MAX_TRENDING)
    topic_ids = await topic_ids_including_children(session, topic) if topic else None
    if topic_ids is not None and not topic_ids:
        return PublicList(articles=[], next_cursor=None)

    allowed_kinds: set[Kind] = set(kinds) if kinds is not None else set(KINDS)
    prefixes: list[Any] = []
    if "life" in allowed_kinds:
        prefixes.append(AnalyticsEvent.normalized_path.like("/life/%"))
    if "intel" in allowed_kinds:
        prefixes.append(AnalyticsEvent.normalized_path.like("/guides/intel/%"))
    if "howto" in allowed_kinds:
        prefixes.append(AnalyticsEvent.normalized_path.like("/guides/howto/%"))

    cutoff = datetime.now(UTC) - timedelta(days=TRENDING_WINDOW_DAYS)
    counts: dict[tuple[Kind, str], int] = {}
    with session.no_autoflush:
        stat_rows = await session.execute(
            select(AnalyticsEvent.normalized_path, func.count(AnalyticsEvent.id))
            .where(
                AnalyticsEvent.event_name == "page_view",
                AnalyticsEvent.is_bot.is_(False),
                AnalyticsEvent.occurred_at >= cutoff,
                or_(*prefixes),
            )
            .group_by(AnalyticsEvent.normalized_path)
            .order_by(
                func.count(AnalyticsEvent.id).desc(),
                AnalyticsEvent.normalized_path.asc(),
            )
            .limit(MAX_TRENDING * 4)
        )
        for norm_path, view_count in stat_rows:
            parsed = _parse_article_route(norm_path)
            if parsed is not None and parsed[0] in allowed_kinds and int(view_count) > 0:
                counts[parsed] = int(view_count)

    base_query = (
        select(GuideArticle, GuideArticleLocale)
        .join(GuideArticleLocale, GuideArticleLocale.article_id == GuideArticle.id)
        .where(GuideArticleLocale.locale == locale, *published_filters())
    )
    if kinds:
        base_query = base_query.where(GuideArticle.kind.in_(kinds))
    if topic_ids:
        base_query = base_query.where(
            GuideArticle.id.in_(
                select(GuideArticleTopic.article_id).where(
                    GuideArticleTopic.topic_id.in_(topic_ids)
                )
            )
        )

    selected: list[tuple[GuideArticle, GuideArticleLocale]] = []
    if counts:
        candidate_slugs = sorted({slug for _, slug in counts})
        matched_rows = list(
            await session.execute(base_query.where(GuideArticle.slug.in_(candidate_slugs)))
        )
        ranked = [
            (article, row)
            for article, row in matched_rows
            if counts.get((cast(Kind, article.kind), article.slug), 0) > 0
        ]
        ranked.sort(
            key=lambda pair: (
                -counts[(cast(Kind, pair[0].kind), pair[0].slug)],
                -_epoch(pair[1].published_at),
                pair[0].slug,
            )
        )
        selected.extend(ranked[:size])

    if len(selected) < size:
        needed = size - len(selected)
        seen_ids = [article.id for article, _ in selected]
        backfill_query = base_query
        if seen_ids:
            backfill_query = backfill_query.where(GuideArticle.id.not_in(seen_ids))
        backfill_rows = list(
            await session.execute(
                backfill_query.order_by(
                    GuideArticle.featured.desc(),
                    GuideArticle.display_order,
                    GuideArticleLocale.published_at.desc(),
                    GuideArticle.slug,
                ).limit(needed)
            )
        )
        selected.extend(backfill_rows)

    topics = await _topic_options_for(session, [article.id for article, _ in selected], locale)
    articles: list[PublicSummary] = []
    for article, row in selected:
        published = await _published_document(session, row)
        if published is None:
            continue
        articles.append(
            PublicSummary(
                slug=article.slug,
                kind=cast(Kind, article.kind),
                destination_id=article.destination_id,
                destination_label=destination_label(article.destination_id, locale),
                topics=topics.get(article.id, []),
                title=published.title,
                description=published.description,
                hero=published.hero,
                published_at=published.published_at,
                valid_until=article.valid_until,
                news_date=article.news_date,
                source_count=len(published.sources),
                featured=article.featured,
            )
        )
    return PublicList(articles=articles, next_cursor=None)


async def public_article(
    session: AsyncSession, kind: Kind, slug: str, locale: Locale
) -> PublicArticle:
    article = await session.scalar(
        select(GuideArticle).where(GuideArticle.slug == slug.casefold(), GuideArticle.kind == kind)
    )
    if article is None or not article.is_active:
        return PublicArticle(slug=slug, kind=kind, locale=locale, status="unpublished")
    rows = (await _locale_rows(session, [article.id])).get(article.id, [])
    published_locales = [
        cast(Locale, row.locale) for row in rows if row.published_version is not None
    ]
    row = next((item for item in rows if item.locale == locale), None)
    if row is None or row.published_version is None:
        # An unwritten translation is not a 404: the article exists in other languages and
        # the page links to them. It is simply not published here.
        return PublicArticle(
            slug=article.slug,
            kind=cast(Kind, article.kind),
            locale=locale,
            status="unpublished",
            published_locales=[item for item in LOCALES if item in set(published_locales)],
        )
    topics = (await _topic_options_for(session, [article.id], locale)).get(article.id, [])
    expired = not article_is_live(article)
    document = await _published_document(session, row)
    return PublicArticle(
        slug=article.slug,
        kind=cast(Kind, article.kind),
        locale=locale,
        status="published",
        destination_id=article.destination_id,
        destination_label=destination_label(article.destination_id, locale),
        topics=topics,
        valid_until=article.valid_until,
        news_date=article.news_date,
        expired=expired,
        document=document,
        published_locales=[item for item in LOCALES if item in set(published_locales)],
        partner_links=[] if expired or document is None else partner_link_views(document),
        article_links=[]
        if document is None
        else await resolve_article_links(session, locale, document),
        series=None if expired else await article_navigation(session, kind, slug, locale),
        related=[] if document is None else await links.related_articles(session, article, locale),
        backlinks=[] if document is None else await links.backlinks(session, article.id, locale),
        aliases=await search_aliases(session, article.id, locale),
        term_set=await term_set_for(
            session, locale, article.slug, [topic.slug for topic in topics]
        ),
    )


async def destination_facets(
    session: AsyncSession, locale: Locale, section: Section | None = None
) -> DestinationFacetList:
    """Every destination with a published article in ``locale``, with its country and how
    many articles it has, for the travel hub's "browse by destination" block.

    Counted per locale rather than per article: a city whose only guide is Japanese has
    nothing to show a Korean reader, and a pill that leads to an empty list is worse than
    no pill. Ordered by catalog position, which already groups cities by country.
    """
    kinds = kind_filter(None, section)
    query = (
        select(GuideArticle.destination_id, GuideArticle.id)
        .join(GuideArticleLocale, GuideArticleLocale.article_id == GuideArticle.id)
        .where(
            GuideArticleLocale.locale == locale,
            GuideArticle.destination_id.is_not(None),
            *published_filters(),
        )
    )
    if kinds is not None:
        if not kinds:
            return DestinationFacetList(destinations=[])
        query = query.where(GuideArticle.kind.in_(kinds))
    rows = await session.execute(query)
    articles: dict[str, set[UUID]] = {}
    for destination_id, article_id in rows:
        assert destination_id is not None  # the query keeps rows with a destination only
        articles.setdefault(destination_id, set()).add(article_id)
    facets = [
        DestinationFacet(
            id=profile.id,
            label=city_name(profile, locale),
            country=country_slug(profile.country),
            country_label=country_label(profile, locale),
            count=len(articles[profile.id]),
        )
        for profile in DESTINATIONS
        if profile.id in articles
    ]
    return DestinationFacetList(destinations=facets)


# --- partner links ------------------------------------------------------------


def placement_for(kind: Kind) -> Literal["guide", "life"]:
    """The surface label a click from this article is recorded under, shared with offers."""
    return "life" if kind == "life" else "guide"


def partner_link_views(document: GuideDocument) -> list[PublicPartnerLink]:
    """The partner links in ``document`` a reader may see: a known partner, a URL on its hosts.

    Resolved on every read rather than trusted from the stored revision, so a program
    removed from the registry leaves every article at once. Two blocks with the same URL
    are the same link and share one entry and one key.
    """
    views: dict[str, PublicPartnerLink] = {}
    for block in document.blocks:
        if not isinstance(block, PartnerLinkBlock):
            continue
        if partner_link_problem(block.partner, block.url) is not None:
            continue
        key = link_key(block.url)
        views.setdefault(
            key,
            PublicPartnerLink(
                key=key,
                partner=block.partner,
                display_name=PARTNERS_BY_CODE[block.partner].display_name,
                url=block.url,
            ),
        )
    return list(views.values())


async def _visible_partner_link(
    session: AsyncSession, kind: Kind, slug: str, locale: Locale, key: str
) -> tuple[GuideArticle, PublicPartnerLink] | None:
    article = await session.scalar(
        select(GuideArticle).where(GuideArticle.slug == slug.casefold(), GuideArticle.kind == kind)
    )
    if article is None or not article.is_active or not article_is_live(article):
        return None
    row = await session.scalar(
        select(GuideArticleLocale).where(
            GuideArticleLocale.article_id == article.id, GuideArticleLocale.locale == locale
        )
    )
    document = await _published_document(session, row) if row is not None else None
    if document is None:
        return None
    view = next((item for item in partner_link_views(document) if item.key == key), None)
    return (article, view) if view is not None else None


async def record_partner_click(
    session: AsyncSession, kind: Kind, slug: str, locale: Locale, key: str
) -> None:
    """Count one click on a partner link the reader could actually see.

    The link is looked up in the article's currently published translation, never taken
    from the request, so the endpoint cannot log a click for a partner or URL the article
    does not carry. Drafts, hidden and expired articles, and links since removed all answer
    404. Nothing about the reader is stored: no user, no trip, no search.
    """
    found = await _visible_partner_link(session, kind, slug, locale, key)
    if found is None:
        raise AppError(404, "affiliate_link_not_found", "找不到合作連結")
    article, view = found
    partner = PARTNERS_BY_CODE[view.partner]
    placement = placement_for(kind)
    session.add(
        AffiliateClick(
            user_id=None,
            partner=partner.code,
            brand=partner.code,
            module=partner.category,
            placement=placement,
            destination_id=None,
            # The article that placed the link. It went into destination_summary first, before
            # article_slug existed, because the table is append-only and waiting would have
            # lost the attribution for good; it stays there too, so the click report can read
            # coalesce(article_slug, destination_summary) across both generations of rows.
            destination_summary=article.slug[:128],
            article_slug=article.slug[:120],
            sub_id=coarse_sub_id("cnt", partner.category, None, locale, placement),
            target_host=(urlsplit(view.url).hostname or "")[:255],
            status="clicked",
        )
    )
    await session.commit()


def _encode_sitemap_cursor(published_at: datetime, slug: str, locale: str) -> str:
    """The sitemap's row grain is (article, locale), so its keyset carries one key more than
    the listing's; the encoding is otherwise the same, and just as opaque to the caller."""
    raw = json.dumps([published_at.isoformat(), slug, locale], separators=(",", ":"))
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _decode_sitemap_cursor(cursor: str | None) -> tuple[datetime, str, str] | None:
    if not cursor:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        stamp, slug, locale = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        return datetime.fromisoformat(stamp), str(slug), str(locale)
    except (ValueError, TypeError):
        raise AppError(422, "guide_cursor_invalid", "分頁資訊無效，請重新瀏覽") from None


async def _published_locales(
    session: AsyncSession, article_ids: set[UUID]
) -> dict[UUID, list[Locale]]:
    """Every locale each article is published in, in the site's own locale order."""
    if not article_ids:
        return {}
    rows = await session.execute(
        select(GuideArticleLocale.article_id, GuideArticleLocale.locale)
        .join(GuideArticle, GuideArticle.id == GuideArticleLocale.article_id)
        .where(GuideArticleLocale.article_id.in_(article_ids), *published_filters())
    )
    found: dict[UUID, set[str]] = {}
    for article_id, locale in rows:
        found.setdefault(article_id, set()).add(locale)
    return {
        article_id: [item for item in LOCALES if item in locales]
        for article_id, locales in found.items()
    }


async def sitemap_entries(
    session: AsyncSession,
    *,
    section: Section | None = None,
    locale: Locale | None = None,
    cursor: str | None = None,
    offset: int = 0,
    limit: int = SITEMAP_LIMIT,
) -> SitemapList:
    """Publication-aware enumeration for ``apps/web/app/sitemaps/sitemap.ts``, one page at
    a time.

    Only rows that the list and the article page would also serve. Expired intel and
    withdrawn translations leave here at the same moment they leave the site.

    The web splits the sitemap into children per section and locale, so both filters exist;
    a page holds at most ``SITEMAP_LIMIT`` rows and the caller follows ``next_cursor`` until
    it is None. Newest first, with the slug and the locale as tiebreakers: a batch import
    publishes dozens of rows in the same second, and a keyset on the timestamp alone would
    repeat or skip them across pages.

    ``offset`` skips that many rows before the page -- after the cursor's position when one
    is given. It is what lets a section that outgrew one child file start its second child
    at row 5,000 without paging through the first: the order is total, so an offset into it
    is as stable as the keyset, and a sitemap is rebuilt from the top whenever it is read.
    """
    kinds = kind_filter(None, section)
    size = min(max(limit, 1), SITEMAP_LIMIT)
    skip = max(offset, 0)
    # The current public version's own timestamp rides along as ``modified_at``: the same
    # predicate ``_published_document`` resolves the pointer with, as an outer join so a
    # damaged pointer costs that row its lastmod rather than its place in the file.
    query = (
        select(
            GuideArticle.id,
            GuideArticle.kind,
            GuideArticle.slug,
            GuideArticle.news_date,
            GuideArticleLocale.locale,
            GuideArticleLocale.published_at,
            GuideArticleRevision.created_at,
        )
        .join(GuideArticleLocale, GuideArticleLocale.article_id == GuideArticle.id)
        .outerjoin(
            GuideArticleRevision,
            and_(
                GuideArticleRevision.article_locale_id == GuideArticleLocale.id,
                GuideArticleRevision.version == GuideArticleLocale.published_version,
                GuideArticleRevision.action == "published",
            ),
        )
        .where(
            GuideArticleLocale.published_at.is_not(None),
            *published_filters(),
            *_sitemap_indexable_filters(),
        )
    )
    if kinds:
        query = query.where(GuideArticle.kind.in_(kinds))
    if locale:
        query = query.where(GuideArticleLocale.locale == locale)
    position = _decode_sitemap_cursor(cursor)
    if position is not None:
        stamp, after_slug, after_locale = position
        query = query.where(
            or_(
                GuideArticleLocale.published_at < stamp,
                and_(GuideArticleLocale.published_at == stamp, GuideArticle.slug > after_slug),
                and_(
                    GuideArticleLocale.published_at == stamp,
                    GuideArticle.slug == after_slug,
                    GuideArticleLocale.locale > after_locale,
                ),
            )
        )
    rows = list(
        await session.execute(
            query.order_by(
                GuideArticleLocale.published_at.desc(),
                GuideArticle.slug,
                GuideArticleLocale.locale,
            )
            .offset(skip)
            .limit(size + 1)
        )
    )
    has_more = len(rows) > size
    rows = rows[:size]
    locales = await _published_locales(session, {article_id for article_id, *_ in rows})
    entries = []
    for article_id, kind, slug, _news_date, row_locale, published_at, modified_at in rows:
        entry_locales = locales.get(article_id, [cast(Locale, row_locale)])
        if kind == "life":
            entry_locales = [loc for loc in entry_locales if loc == LIFE_INDEXED_LOCALE] or [
                cast(Locale, row_locale)
            ]
        entries.append(
            SitemapEntry(
                kind=cast(Kind, kind),
                slug=slug,
                locale=cast(Locale, row_locale),
                published_at=published_at,
                modified_at=modified_at or published_at,
                locales=entry_locales,
            )
        )
    last = entries[-1] if entries and has_more else None
    return SitemapList(
        entries=entries,
        next_cursor=(
            _encode_sitemap_cursor(last.published_at, last.slug, last.locale) if last else None
        ),
    )


async def sitemap_summary(session: AsyncSession) -> SitemapSummary:
    """Published rows per kind and locale, from the same predicate the enumeration uses, so
    the index can list only the children that have something and a section hub can tell
    which languages publish it -- one grouped query instead of paging every row."""
    rows = await session.execute(
        select(GuideArticle.kind, GuideArticleLocale.locale, func.count())
        .join(GuideArticleLocale, GuideArticleLocale.article_id == GuideArticle.id)
        .outerjoin(
            GuideArticleRevision,
            and_(
                GuideArticleRevision.article_locale_id == GuideArticleLocale.id,
                GuideArticleRevision.version == GuideArticleLocale.published_version,
                GuideArticleRevision.action == "published",
            ),
        )
        .where(
            GuideArticleLocale.published_at.is_not(None),
            *published_filters(),
            *_sitemap_indexable_filters(),
        )
        .group_by(GuideArticle.kind, GuideArticleLocale.locale)
    )
    counts = [
        SitemapCount(kind=cast(Kind, kind), locale=cast(Locale, locale), count=count)
        for kind, locale, count in rows
    ]
    order = {kind: index for index, kind in enumerate(KINDS)}
    counts.sort(key=lambda item: (order[item.kind], LOCALES.index(item.locale)))
    return SitemapSummary(counts=counts)
