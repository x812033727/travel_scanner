"""The topic pools' Google Drive copy as the admin last received it (migration 0151).

Since Route B (2026-11-25) the pools live on Google Drive, and the sessions that grow them upload
each series' admin bundle (``pools.json``) beside it. The video worker reads those files with
rclone and reports here (tools/video/pool-admin/sync.mjs); the admin serves the newest bundle it
holds, and the image's ``data/pools.json`` only until the first report arrives. One row.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, CheckConstraint, DateTime, Integer, LargeBinary, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

SYNC_ROW_ID = 1


def utcnow() -> datetime:
    return datetime.now(UTC)


class VideoPoolSync(Base):
    __tablename__ = "video_pool_sync"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_video_pool_sync_single_row"),
        CheckConstraint(
            "status IS NULL OR status IN ('unchanged', 'updated', 'failed')",
            name="ck_video_pool_sync_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=SYNC_ROW_ID)
    # Both series in one bundle, gzip-compressed (about 9.5 MB of JSON, 3.8 MB packed in 2026-12).
    bundle_gzip: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    bundle_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # The worker's fingerprint of each series' Drive file (path, md5, size), so it can tell an
    # unchanged Drive from a changed one without downloading anything: {series key: sha256}.
    source_hashes: Mapped[dict[str, str] | None] = mapped_column(JSON, nullable=True)
    sources_json: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    revisions_json: Mapped[dict[str, str] | None] = mapped_column(JSON, nullable=True)
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    requested_by: Mapped[str | None] = mapped_column(String(320), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
