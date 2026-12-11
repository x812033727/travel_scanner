"""News stories come in two tiers: a few deep ones a day, and briefs.

Revision ID: 0152_news_candidate_tier
Revises: 0151_video_pool_sync

The owner decided on 2026-12-11 that automated news is too thin: a few stories a day are
written long from several websites ("deep") and the rest are short reports ("brief"). The
settings row gains the switch, off until the owner turns it on, and the number of deep
stories each vertical may have per day. A candidate records its tier once its first run has
decided it; every candidate that exists today is a brief, because that is how it was written.

Every step inspects first, as 0125 does, so a database that already has a column is left
alone; offline SQL runs unguarded. Application rollback does not downgrade the database, so
each new column is nullable or has a server default and the older code can still write rows.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0152_news_candidate_tier"
down_revision: str | None = "0151_video_pool_sync"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SETTINGS = "news_automation_settings"
CANDIDATES = "news_candidates"
TIER_CHECK = "ck_news_candidate_tier"
TIERS = "tier IS NULL OR tier IN ('brief','deep')"
# Column, default, check name. The checks are the ones the model declares.
DAILY = (
    ("deep_daily_ai", 3, "ck_news_deep_daily_ai"),
    ("deep_daily_tech", 2, "ck_news_deep_daily_tech"),
    ("deep_daily_crypto", 0, "ck_news_deep_daily_crypto"),
)


def _offline() -> bool:
    return bool(op.get_context().as_sql)


def _columns(table: str) -> set[str]:
    if _offline():
        return set()
    return {column["name"] for column in sa.inspect(op.get_bind()).get_columns(table)}


def daily_check(column: str) -> str:
    return f"{column} BETWEEN 0 AND 10"


def upgrade() -> None:
    settings = _columns(SETTINGS)
    if "deep_enabled" not in settings:
        op.add_column(
            SETTINGS,
            sa.Column(
                "deep_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")
            ),
        )
    for column, default, check in DAILY:
        if column not in settings:
            op.add_column(
                SETTINGS,
                sa.Column(
                    column, sa.Integer(), nullable=False, server_default=sa.text(str(default))
                ),
            )
            op.create_check_constraint(check, SETTINGS, daily_check(column))

    if "tier" not in _columns(CANDIDATES):
        op.add_column(CANDIDATES, sa.Column("tier", sa.String(8), nullable=True))
        op.create_check_constraint(TIER_CHECK, CANDIDATES, TIERS)
        row = sa.table(CANDIDATES, sa.column("tier", sa.String(8)))
        op.execute(row.update().values(tier="brief"))


def downgrade() -> None:
    op.drop_constraint(TIER_CHECK, CANDIDATES, type_="check")
    op.drop_column(CANDIDATES, "tier")
    for column, _default, check in reversed(DAILY):
        op.drop_constraint(check, SETTINGS, type_="check")
        op.drop_column(SETTINGS, column)
    op.drop_column(SETTINGS, "deep_enabled")
