"""The picture a first-party announcement published with its own story.

Every automated story used to get the same brand card, which the site then hid, so readers
saw no picture at all. The owner decided on 2026-12-11 that a story shows the source's own
image first. This module reads the page of a first-party evidence source again, takes the
image the publisher itself nominated for sharing (``og:image`` / ``twitter:image``), and
turns it into the site's 1600x900 hero, credited and linked to the announcement.

Only first-party pages are read: a company's picture of its own product, on a story about
that announcement. A newsroom's photograph is never taken. Every failure returns None and
the story keeps the brand card: a picture is never a reason to hold a story.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

import httpx
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy.ext.asyncio import AsyncSession

from app.news_automation.fetch import SafeNewsFetcher, UnsafeNewsUrl
from app.news_automation.models import NewsEvidence
from app.news_automation.policy import evidence_site
from app.news_automation.validation import _source_index, source_host

HERO_SIZE = (1600, 900)
MAX_IMAGE_BYTES = 6 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
# Narrower than this is a thumbnail; the hero would be an enlargement of it.
MIN_WIDTH = 800
MIN_HEIGHT = 400
# A share image is landscape. Square or taller is nearly always a logo or an avatar, and a
# strip wider than 3:1 is a banner; neither survives a 16:9 crop.
MIN_ASPECT = 1.2
MAX_ASPECT = 3.0
MAX_CANDIDATES = 3
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
IMAGE_FORMATS = {"JPEG", "PNG", "WEBP"}
# What the site says about the picture's terms; the credit links the page it came from.
SOURCE_IMAGE_LICENSE = "Publisher's press image"
_META_KEYS = ("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src")


@dataclass(frozen=True)
class SourceImage:
    body: bytes  # WebP, HERO_SIZE
    page_url: str
    site: str
    publisher: str


class _MetaImages(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.found: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "meta":
            return
        fields = {name.casefold(): (value or "").strip() for name, value in attrs}
        key = (fields.get("property") or fields.get("name") or "").casefold()
        if key in _META_KEYS and fields.get("content"):
            self.found.setdefault(key, fields["content"])


def image_candidates(html: bytes, base_url: str) -> list[str]:
    """The HTTPS images a page nominates for sharing, the publisher's first choice first."""

    parser = _MetaImages()
    parser.feed(html.decode("utf-8", errors="replace"))
    urls: list[str] = []
    for key in _META_KEYS:
        value = parser.found.get(key)
        if not value:
            continue
        url = urljoin(base_url, value)
        parts = urlsplit(url)
        if parts.scheme == "https" and parts.hostname and url not in urls:
            urls.append(url)
    return urls[:MAX_CANDIDATES]


def prepare_hero(body: bytes) -> bytes | None:
    """The image as the site's hero, or None when it is not a usable landscape picture."""

    try:
        with Image.open(io.BytesIO(body)) as image:
            if image.format not in IMAGE_FORMATS:
                return None
            width, height = image.size
            if width * height > MAX_IMAGE_PIXELS or width < MIN_WIDTH or height < MIN_HEIGHT:
                return None
            if not MIN_ASPECT <= width / height <= MAX_ASPECT:
                return None
            hero = ImageOps.fit(image.convert("RGB"), HERO_SIZE, Image.Resampling.LANCZOS)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return None
    output = io.BytesIO()
    hero.save(output, format="WEBP", quality=84, method=6)
    return output.getvalue()


async def _download(fetcher: SafeNewsFetcher, url: str) -> bytes | None:
    """One image from the host the page named, with the fetcher's address checks.

    A redirect is not followed: the fetcher validates only the host it was given.
    """
    host = (urlsplit(url).hostname or "").casefold().rstrip(".")
    if not await fetcher._robots_allowed(url, {host}):
        return None
    response = await fetcher._request(
        url, {host}, {"Accept": ", ".join(sorted(IMAGE_TYPES))}, MAX_IMAGE_BYTES
    )
    content_type = response.headers.get("content-type", "").split(";", 1)[0].casefold()
    if response.status_code != 200 or content_type not in IMAGE_TYPES:
        return None
    return response.content


async def source_hero(
    session: AsyncSession,
    evidence: list[NewsEvidence],
    *,
    fetcher: SafeNewsFetcher | None = None,
) -> SourceImage | None:
    """The first usable share image among the story's first-party evidence pages."""

    pages = [row for row in evidence if row.role == "evidence" and row.is_first_party]
    if not pages:
        return None
    by_host, allowed_hosts, allowed_redirects = await _source_index(session)
    own_fetcher = fetcher is None
    fetcher = fetcher or SafeNewsFetcher()
    try:
        for row in pages:
            source = by_host.get(source_host(row.url))
            # The page must still belong to an enabled first-party source: the owner's
            # list, not the row, says whose pictures the site may show.
            if source is None or not source.is_first_party:
                continue
            try:
                page = await fetcher.fetch(
                    row.url,
                    allowed_hosts=allowed_hosts,
                    allowed_redirect_hosts=allowed_redirects,
                )
                if page.content_type != "text/html":
                    continue
                for url in image_candidates(page.body, page.url):
                    body = await _download(fetcher, url)
                    hero = prepare_hero(body) if body else None
                    if hero is not None:
                        return SourceImage(
                            body=hero,
                            page_url=row.url,
                            site=evidence_site(row.url),
                            publisher=source.name,
                        )
            except (httpx.HTTPError, UnsafeNewsUrl, OSError, ValueError):
                continue
    finally:
        if own_fetcher:
            await fetcher.close()
    return None
