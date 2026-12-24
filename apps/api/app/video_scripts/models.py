"""The episode scripts on Google Drive as the admin last received them (migration 0153).

Since Route B (2026-11-25) a finished episode's script lives only on Google Drive, under
``AI劇/<series>/<category>/<code>/製作檔/<slug>/``. The video worker lists those folders with rclone
and reports here (tools/video/script-admin/sync.mjs): one row an episode folder, with what each of
its folders holds and the text of its script and review notes, and one row for the sync itself.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    CheckConstraint,
    DateTime,
    Integer,
    LargeBinary,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

SYNC_ROW_ID = 1


def utcnow() -> datetime:
    return datetime.now(UTC)


class VideoScriptSync(Base):
    __tablename__ = "video_script_sync"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_video_script_sync_single_row"),
        CheckConstraint(
            "status IS NULL OR status IN ('unchanged', 'updated', 'partial', 'failed')",
            name="ck_video_script_sync_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=SYNC_ROW_ID)
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The series folders the last round listed: [{"series", "episodes", "found"}].
    listed_json: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    # Changed episodes the last round left for the next one.
    remaining: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    requested_by: Mapped[str | None] = mapped_column(String(320), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class VideoScriptEpisode(Base):
    __tablename__ = "video_script_episodes"

    # The folder under the remote's root: <series>/<category>/<code>/製作檔/<slug>.
    path: Mapped[str] = mapped_column(String(900), primary_key=True)
    series: Mapped[str] = mapped_column(String(200), index=True)
    category: Mapped[str] = mapped_column(String(200))
    code: Mapped[str] = mapped_column(String(200))
    # The folder's name, which is the video's slug on the site when the episode was imported.
    slug: Mapped[str] = mapped_column(String(200), index=True)
    folder_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    modified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    files: Mapped[int] = mapped_column(Integer)
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    # What each folder of the episode holds: [{"name", "files", "bytes"}], "" for its own files.
    parts_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    # The texts kept for reading: [{"name", "id", "bytes"}], in the order the admin shows them.
    docs_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    # Those texts, gzip JSON {name: text}; read only when one is opened.
    texts_gzip: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True, deferred=True)
    # The worker's hash of every file's size and md5: an unchanged episode is not sent again.
    fingerprint: Mapped[str] = mapped_column(String(64))
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
