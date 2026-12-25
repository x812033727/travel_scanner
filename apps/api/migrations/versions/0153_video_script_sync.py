"""The episode scripts on Google Drive for the admin.

Revision ID: 0153_video_script_sync
Revises: 0152_news_candidate_tier

Adds `video_script_episodes`, one row for each episode folder the video worker listed on Google
Drive (`AI劇/<series>/<category>/<code>/製作檔/<slug>`): what its folders hold, the texts kept for
reading (gzip) and the worker's fingerprint of its files; and `video_script_sync`, one row for the
sync itself: when Drive was last listed, the last error and a pending "read Drive again" request
from /admin/videos?tab=scripts (apps/api/app/video_scripts/service.py).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0153_video_script_sync"
down_revision: str | None = "0152_news_candidate_tier"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SYNC = "video_script_sync"
EPISODES = "video_script_episodes"


def _offline() -> bool:
    return bool(op.get_context().as_sql)


def _create_sync() -> None:
    op.create_table(
        SYNC,
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(16), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("listed_json", sa.JSON(), nullable=True),
        sa.Column("remaining", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("requested_by", sa.String(320), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_video_script_sync_single_row"),
        sa.CheckConstraint(
            "status IS NULL OR status IN ('unchanged', 'updated', 'partial', 'failed')",
            name="ck_video_script_sync_status",
        ),
    )


def _create_episodes() -> None:
    op.create_table(
        EPISODES,
        sa.Column("path", sa.String(900), primary_key=True),
        sa.Column("series", sa.String(200), nullable=False),
        sa.Column("category", sa.String(200), nullable=False),
        sa.Column("code", sa.String(200), nullable=False),
        sa.Column("slug", sa.String(200), nullable=False),
        sa.Column("folder_id", sa.String(200), nullable=True),
        sa.Column("modified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("files", sa.Integer(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("parts_json", sa.JSON(), nullable=False),
        sa.Column("docs_json", sa.JSON(), nullable=False),
        sa.Column("texts_gzip", sa.LargeBinary(), nullable=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_video_script_episodes_series", EPISODES, ["series"])
    op.create_index("ix_video_script_episodes_slug", EPISODES, ["slug"])


def upgrade() -> None:
    if _offline():
        _create_sync()
        _create_episodes()
        return
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table(SYNC):
        _create_sync()
    if not inspector.has_table(EPISODES):
        _create_episodes()


def downgrade() -> None:
    if _offline():
        op.drop_table(EPISODES)
        op.drop_table(SYNC)
        return
    inspector = sa.inspect(op.get_bind())
    if inspector.has_table(EPISODES):
        op.drop_table(EPISODES)
    if inspector.has_table(SYNC):
        op.drop_table(SYNC)
