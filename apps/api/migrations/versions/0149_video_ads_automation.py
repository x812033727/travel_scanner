"""Google Ads automation connection, audit logs, and video tool token Ads scopes.

Revision ID: 0149_video_ads_automation
Revises: 0148_video_token_flow_access

Adds:
- `ads_read_access` and `ads_operate_access` boolean flags on `video_tool_tokens` (default false)
  so paired cloud sessions (`mkv_...`) can call `/api/video/ads/*` only when explicitly enabled.
- `video_ads_connections` (single row, id = 1), mirroring `video_youtube_connections` with
  encrypted OAuth credentials for the dedicated Google Ads automation GCP project plus server-side
  guardrails (Kill Switch, daily budget hard caps, allowed countries, min video publish date).
- `video_ads_audit_logs` recording every read/write automation action and dry-run.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0149_video_ads_automation"
down_revision: str | None = "0148_video_token_flow_access"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TOKENS = "video_tool_tokens"
CONNECTIONS = "video_ads_connections"
AUDIT_LOGS = "video_ads_audit_logs"
TOKEN_COLUMNS = ("ads_read_access", "ads_operate_access")


def _offline() -> bool:
    return bool(op.get_context().as_sql)


def _create_connections() -> None:
    op.create_table(
        CONNECTIONS,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("client_id", sa.String(255), nullable=True),
        sa.Column("secret_config_encrypted", sa.Text(), nullable=True),
        sa.Column("scope", sa.Text(), nullable=True),
        sa.Column("account_email", sa.String(255), nullable=True),
        sa.Column("mcc_customer_id", sa.String(32), nullable=True),
        sa.Column("gcp_project_number", sa.String(32), nullable=True),
        sa.Column(
            "autopilot_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.Column(
            "daily_total_hard_cap_twd",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("1200"),
        ),
        sa.Column(
            "single_campaign_max_daily_twd",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("500"),
        ),
        sa.Column("allowed_countries", sa.JSON(), nullable=False),
        sa.Column("min_video_publish_date", sa.Date(), nullable=False),
        sa.Column("linked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "linked_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("problem", sa.Text(), nullable=True),
        sa.Column(
            "updated_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_video_ads_connection_single"),
        sa.CheckConstraint(
            "daily_total_hard_cap_twd >= 0", name="ck_video_ads_daily_cap_nonnegative"
        ),
        sa.CheckConstraint(
            "single_campaign_max_daily_twd >= 0", name="ck_video_ads_single_cap_nonnegative"
        ),
    )


def _create_audit_logs() -> None:
    op.create_table(
        AUDIT_LOGS,
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "token_id",
            sa.Uuid(),
            sa.ForeignKey("video_tool_tokens.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("token_label", sa.String(100), nullable=False),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("customer_id", sa.String(32), nullable=True),
        sa.Column("target_id", sa.String(128), nullable=True),
        sa.Column("dry_run", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("before_json", sa.JSON(), nullable=True),
        sa.Column("after_json", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
    )
    op.create_index("ix_video_ads_audit_logs_created_at", AUDIT_LOGS, ["created_at"])
    op.create_index("ix_video_ads_audit_logs_action", AUDIT_LOGS, ["action"])


def upgrade() -> None:
    if _offline():
        for col in TOKEN_COLUMNS:
            op.add_column(
                TOKENS, sa.Column(col, sa.Boolean(), nullable=False, server_default=sa.false())
            )
        _create_connections()
        _create_audit_logs()
        return

    inspector = sa.inspect(op.get_bind())
    existing_token_cols = {column["name"] for column in inspector.get_columns(TOKENS)}
    for col in TOKEN_COLUMNS:
        if col not in existing_token_cols:
            op.add_column(
                TOKENS, sa.Column(col, sa.Boolean(), nullable=False, server_default=sa.false())
            )
    if not inspector.has_table(CONNECTIONS):
        _create_connections()
    if not inspector.has_table(AUDIT_LOGS):
        _create_audit_logs()


def downgrade() -> None:
    if _offline():
        op.drop_table(AUDIT_LOGS)
        op.drop_table(CONNECTIONS)
        for col in reversed(TOKEN_COLUMNS):
            op.drop_column(TOKENS, col)
        return

    inspector = sa.inspect(op.get_bind())
    if inspector.has_table(AUDIT_LOGS):
        op.drop_table(AUDIT_LOGS)
    if inspector.has_table(CONNECTIONS):
        op.drop_table(CONNECTIONS)
    existing_token_cols = {column["name"] for column in inspector.get_columns(TOKENS)}
    for col in reversed(TOKEN_COLUMNS):
        if col in existing_token_cols:
            op.drop_column(TOKENS, col)
