"""The admin's scripts tab follows Google Drive (owner, 2026-12-24).

Since Route B every finished episode's script is on Drive and nothing commits it, so the scripts
packaged in the image (app/video_dramas) stopped on 2026-11-25. The video worker, which has
rclone, lists the episode folders and reports here (tools/video/script-admin/sync.mjs): an episode
whose files changed is sent again with the text of its script and review notes, and the end of a
round names the folders Drive no longer has. The API never reads Drive.
"""

from __future__ import annotations

import gzip
import json
import logging
import zlib
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import undefer

from app.db import escape_like
from app.models import User, VideoProject, VideoToolToken
from app.problems import AppError
from app.video_backup.drive_links import FILE_URL, FOLDER_URL
from app.video_scripts.models import SYNC_ROW_ID, VideoScriptEpisode, VideoScriptSync
from app.video_scripts.schemas import (
    PART_FOLDERS,
    DocOut,
    DocText,
    EpisodeOut,
    EpisodePart,
    EpisodeUpload,
    Facet,
    Listed,
    ScriptPage,
    SiteVideo,
    SyncReport,
    SyncView,
    WorkerState,
)

logger = logging.getLogger(__name__)
SiteState = Literal["published", "scheduled", "working", "dropped"]
# All of an episode's texts inflated; the worker stops at 1.2 MB of files.
MAX_TEXTS_BYTES = 8 * 1024 * 1024


def _now() -> datetime:
    return datetime.now(UTC)


async def _row(session: AsyncSession) -> VideoScriptSync | None:
    return await session.get(VideoScriptSync, SYNC_ROW_ID)


async def _row_for_update(session: AsyncSession) -> VideoScriptSync:
    row = await session.get(VideoScriptSync, SYNC_ROW_ID, with_for_update=True)
    if row is not None:
        return row
    # The first write ever: an admin's request and a worker report may both try to create the
    # row. The loser rolls back (nothing else is pending this early) and locks the winner's.
    session.add(VideoScriptSync(id=SYNC_ROW_ID, remaining=0))
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
    row = await session.get(VideoScriptSync, SYNC_ROW_ID, with_for_update=True)
    if row is None:
        raise AppError(503, "video_scripts_unavailable", "腳本同步狀態暫時無法寫入，請稍後再試")
    return row


async def _view(session: AsyncSession, row: VideoScriptSync | None) -> SyncView:
    counted = (
        await session.execute(
            select(func.count(VideoScriptEpisode.path), func.max(VideoScriptEpisode.synced_at))
        )
    ).one()
    return SyncView(
        checked_at=row.checked_at if row else None,
        synced_at=counted[1],
        status=row.status if row else None,
        error=row.error if row else None,
        requested_at=row.requested_at if row else None,
        listed=[Listed.model_validate(item) for item in (row.listed_json or [])] if row else [],
        remaining=row.remaining if row else 0,
        episodes=int(counted[0] or 0),
    )


def _site_state(site: VideoProject, now: datetime) -> SiteState:
    if site.dropped_at is not None:
        return "dropped"
    if not site.youtube_video_id:
        return "working"
    publish_at = site.youtube_publish_at
    if publish_at is not None and publish_at.tzinfo is None:
        publish_at = publish_at.replace(tzinfo=UTC)
    return "scheduled" if publish_at is not None and publish_at > now else "published"


def _episode(row: VideoScriptEpisode, site: VideoProject | None, now: datetime) -> EpisodeOut:
    parts = [EpisodePart.model_validate(item) for item in row.parts_json or []]
    return EpisodeOut(
        path=row.path,
        series=row.series,
        category=row.category,
        code=row.code,
        slug=row.slug,
        folder_url=FOLDER_URL.format(id=row.folder_id) if row.folder_id else None,
        modified_at=row.modified_at,
        synced_at=row.synced_at,
        files=row.files,
        bytes=row.size_bytes,
        has=[PART_FOLDERS[part.name] for part in parts if part.name in PART_FOLDERS and part.files],
        parts=parts,
        docs=[
            DocOut(
                name=str(item["name"]),
                bytes=int(item.get("bytes") or 0),
                url=FILE_URL.format(id=item["id"]) if item.get("id") else None,
            )
            for item in row.docs_json or []
        ],
        site=SiteVideo(
            title=site.title,
            stage=site.stage,
            state=_site_state(site, now),
            youtube_video_id=site.youtube_video_id,
            youtube_publish_at=site.youtube_publish_at,
        )
        if site is not None
        else None,
    )


async def _facets(session: AsyncSession, column: Any, *where: Any) -> list[Facet]:
    rows = await session.execute(
        select(column, func.count(VideoScriptEpisode.path))
        .where(*where)
        .group_by(column)
        .order_by(column)
    )
    return [Facet(name=str(name), count=int(count)) for name, count in rows.all()]


async def page(
    session: AsyncSession,
    *,
    series: str | None = None,
    category: str | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = 25,
) -> ScriptPage:
    """One page of the episodes on Drive, newest change first, each with its video on the site."""
    filters: list[Any] = []
    if series:
        filters.append(VideoScriptEpisode.series == series)
    if category:
        filters.append(VideoScriptEpisode.category == category)
    needle = (q or "").strip()
    if needle:
        pattern = f"%{escape_like(needle)}%"
        titled = select(VideoProject.slug).where(VideoProject.title.ilike(pattern, escape="\\"))
        filters.append(
            or_(
                VideoScriptEpisode.slug.ilike(pattern, escape="\\"),
                VideoScriptEpisode.code.ilike(pattern, escape="\\"),
                VideoScriptEpisode.category.ilike(pattern, escape="\\"),
                VideoScriptEpisode.slug.in_(titled),
            )
        )
    total = int(
        await session.scalar(select(func.count(VideoScriptEpisode.path)).where(*filters)) or 0
    )
    rows = (
        await session.scalars(
            select(VideoScriptEpisode)
            .where(*filters)
            .order_by(VideoScriptEpisode.modified_at.desc().nulls_last(), VideoScriptEpisode.path)
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
    ).all()
    slugs = [row.slug for row in rows if len(row.slug) <= 80]
    videos = (
        {
            video.slug: video
            for video in (
                await session.scalars(select(VideoProject).where(VideoProject.slug.in_(slugs)))
            ).all()
        }
        if slugs
        else {}
    )
    now = _now()
    return ScriptPage(
        sync=await _view(session, await _row(session)),
        series=await _facets(session, VideoScriptEpisode.series),
        categories=await _facets(
            session, VideoScriptEpisode.category, VideoScriptEpisode.series == series
        )
        if series
        else [],
        items=[_episode(row, videos.get(row.slug), now) for row in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


def _inflate(packed: bytes) -> dict[str, str]:
    inflater = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
    content = inflater.decompress(packed, MAX_TEXTS_BYTES + 1)
    if len(content) > MAX_TEXTS_BYTES or inflater.unconsumed_tail or not inflater.eof:
        raise ValueError("stored episode texts are too large or truncated")
    texts = json.loads(content)
    if not isinstance(texts, dict):
        raise ValueError("stored episode texts are not a mapping")
    return texts


async def document(session: AsyncSession, path: str, name: str) -> DocText:
    row = await session.get(
        VideoScriptEpisode, path, options=[undefer(VideoScriptEpisode.texts_gzip)]
    )
    if row is None or not any(item.get("name") == name for item in row.docs_json or []):
        raise AppError(
            404, "video_script_not_found", "雲端硬碟上找不到這份文件，可能已經改名或移走"
        )
    try:
        text = _inflate(row.texts_gzip or b"")[name]
    except (KeyError, OSError, ValueError, zlib.error) as exc:
        logger.error("Stored episode texts are unreadable (%s)", type(exc).__name__)
        raise AppError(
            503, "video_scripts_unavailable", "這一集的文字讀不出來，請重新讀取雲端硬碟"
        ) from exc
    return DocText(path=path, name=name, text=str(text))


async def view(session: AsyncSession) -> SyncView:
    return await _view(session, await _row(session))


async def request_sync(session: AsyncSession, user: User) -> SyncView:
    """The admin's "read Drive again": the worker lists Drive on its next round."""
    row = await _row_for_update(session)
    row.requested_at = _now()
    row.requested_by = user.email
    await session.commit()
    return await _view(session, row)


async def worker_state(session: AsyncSession) -> WorkerState:
    row = await _row(session)
    held = await session.execute(select(VideoScriptEpisode.path, VideoScriptEpisode.fingerprint))
    return WorkerState(
        episodes={path: fingerprint for path, fingerprint in held.all()},
        requested=bool(row and row.requested_at),
        requested_at=row.requested_at if row else None,
        checked_at=row.checked_at if row else None,
        status=row.status if row else None,
    )


async def upload_episode(
    session: AsyncSession, tool: VideoToolToken, upload: EpisodeUpload
) -> None:
    """One episode folder takes its row; an episode already held is replaced whole."""
    episode = upload.episode
    texts = {doc.name: doc.text for doc in episode.docs}
    values: dict[str, Any] = {
        "series": episode.series,
        "category": episode.category,
        "code": episode.code,
        "slug": episode.slug,
        "folder_id": episode.folder_id,
        "modified_at": episode.modified,
        "files": episode.files,
        "size_bytes": episode.bytes,
        "parts_json": [part.model_dump() for part in episode.parts],
        "docs_json": [{"name": doc.name, "id": doc.id, "bytes": doc.bytes} for doc in episode.docs],
        # Packed at a fixed level, so the same texts always give the same bytes.
        "texts_gzip": gzip.compress(
            json.dumps(texts, ensure_ascii=False).encode(), compresslevel=6, mtime=0
        )
        if texts
        else None,
        "fingerprint": upload.fingerprint,
        "synced_at": _now(),
    }
    row = await session.get(VideoScriptEpisode, episode.path, with_for_update=True)
    if row is None:
        session.add(VideoScriptEpisode(path=episode.path, **values))
    else:
        for key, value in values.items():
            setattr(row, key, value)
    logger.info("Video script sync from %s: %s", tool.name, episode.path)
    await session.commit()


async def record_report(session: AsyncSession, tool: VideoToolToken, report: SyncReport) -> None:
    """The end of the worker's round: what it listed, what Drive no longer has, or its error."""
    row = await _row_for_update(session)
    row.checked_at = _now()
    row.status = report.status
    row.error = report.error if report.status == "failed" else None
    if report.status != "failed":
        row.listed_json = [item.model_dump() for item in report.listed]
        row.remaining = report.remaining
        if report.removed:
            await session.execute(
                delete(VideoScriptEpisode).where(VideoScriptEpisode.path.in_(report.removed))
            )
    # A request is answered by the round that saw it, failed included: the error says why, and
    # the owner can ask again. One made while the round was running waits for the next round.
    if row.requested_at is not None and report.answered == row.requested_at:
        row.requested_at = None
        row.requested_by = None
    logger.info("Video script sync round from %s: %s", tool.name, report.status)
    await session.commit()
