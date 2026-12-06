"""The topic pools' Google Drive copy for the admin.

Revision ID: 0151_video_pool_sync
Revises: 0150_video_ads_cloud_bridge

Adds `video_pool_sync`, one row holding the newest topic-pool bundle the video worker read from
Google Drive (gzip), its source fingerprint, when it was checked and synced, the last error and a
pending "sync now" request from /admin/videos?tab=pools. Until the first report the API keeps
serving the bundle packaged in the image (apps/api/app/video_pools/README.md).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0151_video_pool_sync"
down_revision: str | None = "0150_video_ads_cloud_bridge"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "video_pool_sync"


def _offline() -> bool:
    return bool(op.get_context().as_sql)


def _create() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("bundle_gzip", sa.LargeBinary(), nullable=True),
        sa.Column("bundle_sha256", sa.String(64), nullable=True),
        sa.Column("source_hashes", sa.JSON(), nullable=True),
        sa.Column("sources_json", sa.JSON(), nullable=True),
        sa.Column("revisions_json", sa.JSON(), nullable=True),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(16), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("requested_by", sa.String(320), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_video_pool_sync_single_row"),
        sa.CheckConstraint(
            "status IS NULL OR status IN ('unchanged', 'updated', 'failed')",
            name="ck_video_pool_sync_status",
        ),
    )


def upgrade() -> None:
    if _offline():
        _create()
        return
    if not sa.inspect(op.get_bind()).has_table(TABLE):
        _create()


def downgrade() -> None:
    if _offline():
        op.drop_table(TABLE)
        return
    if sa.inspect(op.get_bind()).has_table(TABLE):
        op.drop_table(TABLE)
