"""What the video worker last read on Google Drive, for /admin/drive.

Revision ID: 0154_drive_overview
Revises: 0153_video_script_sync

Adds `drive_overview`, one row: the rule files under `AI劇/_規則` and the end of their change
log, the index sheets in `_總表` and the nightly database dumps under `主機/資料庫/nightly`, as
tools/video/drive-admin/sync.mjs reported them, with when Drive was last read, what could not be
read and a pending "read Drive again" request (apps/api/app/drive_overview/admin_service.py).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0154_drive_overview"
down_revision: str | None = "0153_video_script_sync"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "drive_overview"


def _offline() -> bool:
    return bool(op.get_context().as_sql)


def _create() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(16), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("problems_json", sa.JSON(), nullable=True),
        sa.Column("rules_json", sa.JSON(), nullable=True),
        sa.Column("changelog", sa.Text(), nullable=True),
        sa.Column("sheets_json", sa.JSON(), nullable=True),
        sa.Column("dumps_json", sa.JSON(), nullable=True),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("requested_by", sa.String(320), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_drive_overview_single_row"),
        sa.CheckConstraint(
            "status IS NULL OR status IN ('ok', 'partial', 'failed')",
            name="ck_drive_overview_status",
        ),
    )


def upgrade() -> None:
    if _offline() or not sa.inspect(op.get_bind()).has_table(TABLE):
        _create()


def downgrade() -> None:
    if _offline() or sa.inspect(op.get_bind()).has_table(TABLE):
        op.drop_table(TABLE)
