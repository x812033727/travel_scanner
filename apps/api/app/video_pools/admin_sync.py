"""The topic pools follow Google Drive (owner, 2026-12-06).

Since Route B the pools are grown in local sessions and uploaded to Drive with their admin bundle
(``題庫-<系列>-latest/…/pools.json``); nothing commits them any more, so the bundle packaged in the
image stopped at 2026-11-24. The video worker, which has rclone, reads both series' bundles from
Drive every round and reports here (tools/video/pool-admin/sync.mjs). The newest report wins;
until one has arrived, the image's ``data/pools.json`` is served as before.

The bundle is kept gzip-compressed in one row and parsed once per process per version: a request
reads only the 64-character hash unless the version changed.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import gzip
import hashlib
import logging
import zlib
from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.models import User, VideoToolToken
from app.problems import AppError
from app.video_pools import catalog
from app.video_pools.models import SYNC_ROW_ID, VideoPoolSync
from app.video_pools.schemas import (
    PoolBundle,
    SeriesBundle,
    SeriesKey,
    SeriesUpload,
    SyncReport,
    SyncSource,
    SyncView,
    WorkerSyncState,
)

logger = logging.getLogger(__name__)

# The newest Drive bundle this process has parsed: (sha256 of the JSON, the bundle).
_cache: tuple[str, PoolBundle] | None = None
# The image's packaged bundle, which never changes while the process lives.
_image_cache: PoolBundle | None = None
_parse_lock = asyncio.Lock()


def _now() -> datetime:
    return datetime.now(UTC)


def _inflate(packed: bytes) -> bytes:
    """gunzip with the same ceiling as the packaged bundle, so a small upload cannot explode."""
    inflater = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
    content = inflater.decompress(packed, catalog.MAX_BUNDLE_BYTES + 1)
    if len(content) > catalog.MAX_BUNDLE_BYTES or inflater.unconsumed_tail:
        raise ValueError("pool bundle exceeds the packaged size limit")
    if not inflater.eof:
        raise ValueError("pool bundle is truncated")
    return content


async def _row(session: AsyncSession) -> VideoPoolSync | None:
    return await session.get(VideoPoolSync, SYNC_ROW_ID)


async def _row_for_update(session: AsyncSession) -> VideoPoolSync:
    row = await session.get(VideoPoolSync, SYNC_ROW_ID, with_for_update=True)
    if row is not None:
        return row
    # The first write ever: an admin "sync now" and a worker report may both try to create the
    # row. The loser rolls back (nothing else is pending this early) and locks the winner's.
    session.add(VideoPoolSync(id=SYNC_ROW_ID))
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
    row = await session.get(VideoPoolSync, SYNC_ROW_ID, with_for_update=True)
    if row is None:
        raise AppError(503, "video_pools_unavailable", "題目池同步狀態暫時無法寫入，請稍後再試")
    return row


async def _image_bundle() -> PoolBundle:
    """The image's packaged bundle, read once per process off the event loop (about 1 s)."""
    global _image_cache
    if _image_cache is None:
        async with _parse_lock:
            if _image_cache is None:
                _image_cache = await run_in_threadpool(catalog.load_bundle)
    return _image_cache


def _parse_stored(packed: bytes) -> PoolBundle:
    return PoolBundle.model_validate_json(_inflate(packed))


async def current_bundle(session: AsyncSession) -> PoolBundle:
    """The bundle the admin shows: the newest one from Drive, or the image's until there is one."""
    global _cache
    sha = await session.scalar(
        select(VideoPoolSync.bundle_sha256).where(VideoPoolSync.id == SYNC_ROW_ID)
    )
    if not sha:
        return await _image_bundle()
    if _cache is not None and _cache[0] == sha:
        return _cache[1]
    packed = await session.scalar(
        select(VideoPoolSync.bundle_gzip).where(VideoPoolSync.id == SYNC_ROW_ID)
    )
    # One parse per process per version, off the event loop: requests that arrive together
    # while it runs wait for it rather than each parsing the same ~10 MB again.
    async with _parse_lock:
        if _cache is not None and _cache[0] == sha:
            return _cache[1]
        try:
            bundle = await run_in_threadpool(_parse_stored, packed or b"")
        except (OSError, ValueError, ValidationError, zlib.error) as exc:
            logger.error("Stored Drive pool bundle is unreadable (%s)", type(exc).__name__)
            raise AppError(
                503, "video_pools_unavailable", "雲端題目池資料包無法讀取，請到題目池分頁重新同步"
            ) from exc
        _cache = (sha, bundle)
    return bundle


def _view(row: VideoPoolSync | None) -> SyncView:
    if row is None:
        return SyncView(
            source="image",
            synced_at=None,
            checked_at=None,
            status=None,
            error=None,
            requested_at=None,
            revisions={},
            sources=[],
        )
    return SyncView(
        source="drive" if row.bundle_sha256 else "image",
        synced_at=row.synced_at,
        checked_at=row.checked_at,
        status=row.status,
        error=row.error,
        requested_at=row.requested_at,
        revisions=dict(row.revisions_json or {}),
        sources=[SyncSource.model_validate(item) for item in row.sources_json or []],
    )


async def view(session: AsyncSession) -> SyncView:
    return _view(await _row(session))


async def request_sync(session: AsyncSession, user: User) -> SyncView:
    """The admin's "sync now": the worker reads Drive in full on its next round."""
    row = await _row_for_update(session)
    row.requested_at = _now()
    row.requested_by = user.email
    await session.commit()
    return _view(row)


async def worker_state(session: AsyncSession) -> WorkerSyncState:
    row = await _row(session)
    return WorkerSyncState(
        source_hashes=dict(row.source_hashes or {}) if row else {},
        requested=bool(row and row.requested_at),
        requested_at=row.requested_at if row else None,
    )


def _invalid(exc: Exception) -> AppError:
    reason = str(exc).splitlines()[0][:300] if str(exc) else type(exc).__name__
    return AppError(422, "video_pools_bundle_invalid", f"雲端題目池資料包驗證失敗：{reason}")


def _decode_series(key: SeriesKey, upload: SeriesUpload) -> SeriesBundle:
    if upload.source.key != key:
        raise AppError(422, "video_pools_bundle_invalid", "上傳的系列和網址不一致")
    try:
        content = _inflate(base64.b64decode(upload.series_gzip_b64, validate=True))
        series = SeriesBundle.model_validate_json(content)
    except (binascii.Error, OSError, ValueError, ValidationError, zlib.error) as exc:
        raise _invalid(exc) from exc
    if series.key != key:
        raise AppError(422, "video_pools_bundle_invalid", "上傳的系列和網址不一致")
    return series


def _merged(base: PoolBundle, series: SeriesBundle) -> PoolBundle:
    try:
        return PoolBundle.model_validate(
            {
                "schema_version": base.schema_version,
                "status": base.status,
                "series": [series if item.key == series.key else item for item in base.series],
            }
        )
    except ValidationError as exc:
        raise _invalid(exc) from exc


def _merge_sources(row: VideoPoolSync, sources: list[SyncSource]) -> None:
    by_key = {item["key"]: item for item in row.sources_json or []}
    for source in sources:
        by_key[source.key] = source.model_dump()
    row.sources_json = [by_key[key] for key in sorted(by_key)]


async def upload_series(
    session: AsyncSession, tool: VideoToolToken, key: SeriesKey, upload: SeriesUpload
) -> WorkerSyncState:
    """One series from Drive takes its place in the bundle; the other series stays as it was.

    One series a request keeps each upload far under the API's body limit. Until both series
    have come from Drive once, the other one is the image's.
    """
    global _cache
    series = _decode_series(key, upload)
    bundle = _merged(await current_bundle(session), series)
    content = bundle.model_dump_json().encode()
    if len(content) > catalog.MAX_BUNDLE_BYTES:
        # Stored, it would fail every later read in every process, and this upload with it.
        raise AppError(
            422,
            "video_pools_bundle_invalid",
            "兩個系列合起來超過題目池資料包的大小上限，請先精簡題庫",
        )
    sha = hashlib.sha256(content).hexdigest()
    row = await _row_for_update(session)
    # Stored re-packed at a fixed level, so the same JSON always gives the same bytes.
    row.bundle_gzip = gzip.compress(content, compresslevel=6, mtime=0)
    row.bundle_sha256 = sha
    row.revisions_json = {item.key: item.revision for item in bundle.series}
    row.source_hashes = {**(row.source_hashes or {}), key: upload.source_hash}
    _merge_sources(row, [upload.source])
    row.synced_at = _now()
    logger.info("Video pool sync from %s: %s %s", tool.name, key, series.revision)
    await session.commit()
    _cache = (sha, bundle)
    return await worker_state(session)


async def record_report(
    session: AsyncSession, tool: VideoToolToken, report: SyncReport
) -> WorkerSyncState:
    """The end of the worker's round: what it uploaded, found unchanged, or why it failed."""
    row = await _row_for_update(session)
    row.checked_at = _now()
    row.status = report.status
    row.error = report.error if report.status == "failed" else None
    if report.sources:
        _merge_sources(row, report.sources)
    # A request is answered by the round that saw it, failed included: the error says why, and
    # the owner can ask again. One made while the round was running waits for the next round.
    if row.requested_at is not None and report.answered == row.requested_at:
        row.requested_at = None
        row.requested_by = None
    logger.info("Video pool sync round from %s: %s", tool.name, report.status)
    await session.commit()
    return await worker_state(session)
