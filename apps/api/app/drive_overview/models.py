"""What the video worker last read on Google Drive for /admin/drive (migration 0154).

One row: the rule files under ``AI劇/_規則`` and the end of their change log, the index sheets in
``_總表`` and the nightly database dumps under ``主機/資料庫/nightly``, as
tools/video/drive-admin/sync.mjs reported them, with the sync's own state. A section the worker
could not read keeps what it held before.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, CheckConstraint, DateTime, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

OVERVIEW_ROW_ID = 1


def utcnow() -> datetime:
    return datetime.now(UTC)


class DriveOverviewRow(Base):
    __tablename__ = "drive_overview"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_drive_overview_single_row"),
        CheckConstraint(
            "status IS NULL OR status IN ('ok', 'partial', 'failed')",
            name="ck_drive_overview_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=OVERVIEW_ROW_ID)
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The sections the last round could not read: [{"section", "message"}].
    problems_json: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    # Each section as last read, with "at": when. {"found", "at", "files": [...]}.
    rules_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    # The end of _規則/CHANGELOG.md, whole lines.
    changelog: Mapped[str | None] = mapped_column(Text, nullable=True)
    sheets_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    # {"found", "at", "runs", "oldest", "newest": {"name", "files", "bytes", "folder_id"}}.
    dumps_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    requested_by: Mapped[str | None] = mapped_column(String(320), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
