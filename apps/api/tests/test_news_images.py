"""A story's hero is the first-party announcement's own share image when it has a usable one."""

from __future__ import annotations

import io
from datetime import UTC, datetime
from typing import cast
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.news_automation import assets, images
from app.news_automation.fetch import SafeNewsFetcher, UnsafeNewsUrl
from app.news_automation.models import NewsCandidate, NewsEvidence, NewsSource
from app.news_automation.policy import hard_policy_problems
from app.news_automation.schemas import FetchResult
from tests.test_news_assets_storage import database, documents, no_object_storage, seed_candidate

PAGE = "https://example.com/a"
PICTURE = "https://cdn.example.net/share.png"


def picture(size: tuple[int, int] = (1200, 630), kind: str = "PNG") -> bytes:
    output = io.BytesIO()
    Image.new("RGB", size, (20, 90, 160)).save(output, format=kind)
    return output.getvalue()


def page(*metas: str) -> bytes:
    return f"<html><head>{''.join(metas)}</head><body><p>Story.</p></body></html>".encode()


class Fetcher:
    """What ``source_hero`` asks of the safe fetcher, answered from a dictionary."""

    def __init__(self, html: bytes, pictures: dict[str, tuple[int, str, bytes]]) -> None:
        self.html = html
        self.pictures = pictures
        self.requested: list[str] = []
        self.robots = True

    async def fetch(self, url: str, **_options: object) -> FetchResult:
        self.requested.append(url)
        return FetchResult(
            url=url,
            status_code=200,
            content_type="text/html",
            body=self.html,
            etag=None,
            last_modified=None,
        )

    async def _robots_allowed(self, _url: str, _hosts: set[str]) -> bool:
        return self.robots

    async def _request(
        self, url: str, hosts: set[str], _headers: dict[str, str], _limit: int
    ) -> httpx.Response:
        self.requested.append(url)
        assert hosts == {httpx.URL(url).host}
        if url not in self.pictures:
            raise UnsafeNewsUrl("refused")
        status, content_type, body = self.pictures[url]
        return httpx.Response(status, headers={"content-type": content_type}, content=body)

    async def close(self) -> None:
        return None


async def evidence_row(
    session: AsyncSession,
    candidate: NewsCandidate,
    *,
    first_party: bool = True,
    enabled: bool = True,
) -> NewsEvidence:
    source = await session.get(NewsSource, candidate.source_id)
    assert source is not None
    source.is_first_party = first_party
    source.enabled = enabled
    row = NewsEvidence(
        candidate_id=candidate.id,
        url=PAGE,
        title="Release",
        excerpt="Story.",
        content_hash="c" * 64,
        role="evidence",
        is_first_party=first_party,
        retrieved_at=datetime.now(UTC),
    )
    session.add(row)
    await session.commit()
    return row


def test_a_page_names_its_share_images_in_the_publishers_order() -> None:
    html = page(
        '<meta name="twitter:image" content="/t.png">',
        '<meta property="og:image" content="https://cdn.example.net/og.png">',
        '<meta property="og:image" content="https://cdn.example.net/second.png">',
        '<meta property="og:image:secure_url" content="http://cdn.example.net/plain.png">',
        '<meta property="og:title" content="https://cdn.example.net/not-an-image.png">',
    )
    assert images.image_candidates(html, PAGE) == [
        "https://cdn.example.net/og.png",
        "https://example.com/t.png",
    ]
    assert images.image_candidates(page(), PAGE) == []


@pytest.mark.parametrize(
    ("body", "usable"),
    [
        (picture(), True),
        (picture((1600, 900), "JPEG"), True),
        (picture((600, 315)), False),  # a thumbnail
        (picture((1000, 1000)), False),  # a logo or avatar
        (picture((2400, 500)), False),  # a banner strip
        (picture(kind="GIF"), False),
        (b"<svg xmlns='http://www.w3.org/2000/svg'/>", False),
        (b"", False),
    ],
    ids=["png", "jpeg", "thumbnail", "square", "strip", "gif", "svg", "empty"],
)
def test_only_a_landscape_picture_of_real_size_becomes_a_hero(body: bytes, usable: bool) -> None:
    hero = images.prepare_hero(body)
    assert (hero is not None) is usable
    if hero is not None:
        with Image.open(io.BytesIO(hero)) as image:
            assert image.format == "WEBP" and image.size == images.HERO_SIZE


async def test_the_first_party_announcements_picture_is_taken_and_credited() -> None:
    factory = await database()
    async with factory() as session:
        candidate = await seed_candidate(session)
        row = await evidence_row(session, candidate)
        fetcher = Fetcher(
            page(f'<meta property="og:image" content="{PICTURE}">'),
            {PICTURE: (200, "image/png", picture())},
        )
        found = await images.source_hero(session, [row], fetcher=cast(SafeNewsFetcher, fetcher))
    assert found is not None
    assert (found.page_url, found.site, found.publisher) == (PAGE, "example.com", "Official")
    assert fetcher.requested == [PAGE, PICTURE]


@pytest.mark.parametrize(
    "case", ["newsroom", "disabled", "robots", "html", "small", "refused", "listing", "no_meta"]
)
async def test_a_story_without_a_usable_picture_gets_none(case: str) -> None:
    factory = await database()
    async with factory() as session:
        candidate = await seed_candidate(session)
        row = await evidence_row(
            session, candidate, first_party=case != "newsroom", enabled=case != "disabled"
        )
        pictures = {PICTURE: (200, "image/png", picture())}
        if case == "html":
            pictures = {PICTURE: (200, "text/html", b"<html></html>")}
        elif case == "small":
            pictures = {PICTURE: (200, "image/png", picture((400, 210)))}
        elif case == "refused":
            pictures = {}
        if case == "listing":
            row.role = "discovery"
        meta = "" if case == "no_meta" else f'<meta property="og:image" content="{PICTURE}">'
        fetcher = Fetcher(page(meta), pictures)
        fetcher.robots = case != "robots"
        found = await images.source_hero(session, [row], fetcher=cast(SafeNewsFetcher, fetcher))
    assert found is None
    if case in {"newsroom", "listing", "disabled"}:
        assert fetcher.requested == []  # the page is not even read


async def test_the_asset_stage_uses_the_source_picture_only_when_switched_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    factory = await database()
    monkeypatch.setattr(assets, "storage", no_object_storage)
    taken = images.SourceImage(
        body=cast(bytes, images.prepare_hero(picture())),
        page_url=PAGE,
        site="example.com",
        publisher="Official",
    )
    finder = AsyncMock(return_value=taken)
    monkeypatch.setattr(assets, "source_hero", finder)
    async with factory() as session:
        candidate = await seed_candidate(session)
        await evidence_row(session, candidate)

        off = await assets.ensure_assets(session, candidate, documents())
        finder.assert_not_awaited()
        hero = off["zh-TW"].hero
        assert hero is not None and hero.credit is not None
        assert hero.credit.license == "Original editorial artwork"

        monkeypatch.setattr(assets, "get_settings", lambda: Mock(news_source_images_enabled=True))
        on = await assets.ensure_assets(session, candidate, documents())
        assert [row.url for row in finder.await_args.args[1]] == [PAGE]
        for locale, document in on.items():
            hero = document.hero
            assert hero is not None and hero.credit is not None
            assert hero.src.startswith(assets.PUBLIC_PREFIX)
            assert (hero.credit.author, hero.credit.license, hero.credit.source_url) == (
                "Official",
                images.SOURCE_IMAGE_LICENSE,
                PAGE,
            )
            before = hard_policy_problems(off[locale], "ai", locale, source_count=1)
            assert hard_policy_problems(document, "ai", locale, source_count=1) == before

        # No picture this time: the story falls back to the brand card, it is not held.
        finder.return_value = None
        again = await assets.ensure_assets(session, candidate, documents())
        hero = again["en"].hero
        assert hero is not None and hero.credit is not None
        assert hero.credit.author == "Mokaair"
