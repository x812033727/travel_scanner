"""Google Ads Scripts Cloud Bridge snapshots and guardrail-enforced command queue.

Revision ID: 0150_video_ads_cloud_bridge
Revises: 0149_video_ads_automation

Adds:
- `video_ads_snapshots`: latest account & campaign metrics pushed hourly by the Google Ads Script
  Cloud Bridge (`POST /api/v1/video/ads/bridge/sync`), readable by cloud agents via
  `GET /api/v1/video/ads/campaigns`.
- `video_ads_commands`: server-guardrail-validated mutation queue (`set_status`, `set_budget`,
  `set_end_date`) enqueued via `/api/v1/video/ads/campaigns/...` and executed/acknowledged by the
  hourly Google Ads Script without requiring Google Ads API Explorer Access.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0150_video_ads_cloud_bridge"
down_revision: str | None = "0149_video_ads_automation"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SNAPSHOTS = "video_ads_snapshots"
COMMANDS = "video_ads_commands"


def _offline() -> bool:
    return bool(op.get_context().as_sql)


def _create_snapshots() -> None:
    op.create_table(
        SNAPSHOTS,
        sa.Column("customer_id", sa.String(32), primary_key=True),
        sa.Column("account_name", sa.String(200), nullable=True),
        sa.Column("currency_code", sa.String(16), nullable=False, server_default=sa.text("'TWD'")),
        sa.Column("time_zone", sa.String(64), nullable=True),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("today_total_cost", sa.Float(), nullable=False, server_default=sa.text("0")),
        sa.Column("campaigns_json", sa.JSON(), nullable=False),
        sa.Column("summary_json", sa.JSON(), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def _create_commands() -> None:
    op.create_table(
        COMMANDS,
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "token_id",
            sa.Uuid(),
            sa.ForeignKey("video_tool_tokens.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("token_label", sa.String(100), nullable=False),
        sa.Column("customer_id", sa.String(32), nullable=False),
        sa.Column("campaign_id", sa.String(64), nullable=False),
        sa.Column("campaign_name", sa.String(255), nullable=True),
        sa.Column("action", sa.String(32), nullable=False),
        sa.Column("payload_json", sa.JSON(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("status", sa.String(24), nullable=False, server_default=sa.text("'pending'")),
        sa.Column("executed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("result_json", sa.JSON(), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "status IN ('pending', 'applied', 'failed', 'cancelled')",
            name="ck_video_ads_commands_status",
        ),
        sa.CheckConstraint(
            "action IN ('set_status', 'set_budget', 'set_end_date')",
            name="ck_video_ads_commands_action",
        ),
    )
    op.create_index("ix_video_ads_commands_created_at", COMMANDS, ["created_at"])
    op.create_index("ix_video_ads_commands_customer_status", COMMANDS, ["customer_id", "status"])


def upgrade() -> None:
    if _offline():
        _create_snapshots()
        _create_commands()
        return

    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table(SNAPSHOTS):
        _create_snapshots()
    if not inspector.has_table(COMMANDS):
        _create_commands()


def downgrade() -> None:
    if _offline():
        op.drop_table(COMMANDS)
        op.drop_table(SNAPSHOTS)
        return

    inspector = sa.inspect(op.get_bind())
    if inspector.has_table(COMMANDS):
        op.drop_table(COMMANDS)
    if inspector.has_table(SNAPSHOTS):
        op.drop_table(SNAPSHOTS)
