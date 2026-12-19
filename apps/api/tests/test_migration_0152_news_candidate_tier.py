"""0152 adds the news tiers: the settings switch and allowances, and a candidate's tier.

The guard and offline SQL tests run without a database, as in
``test_migration_0125_news_review_judge``.
"""

from __future__ import annotations

import importlib.util
import io
from pathlib import Path
from types import ModuleType
from typing import cast
from unittest.mock import Mock

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Table

from app.db import Base
from app.news_automation.models import NewsAutomationSettings, NewsCandidate

VERSIONS = Path(__file__).resolve().parents[1] / "migrations" / "versions"
MIGRATION = "0152_news_candidate_tier"
SETTINGS = "news_automation_settings"
CANDIDATES = "news_candidates"
NEW_COLUMNS = {"deep_enabled", "deep_daily_ai", "deep_daily_tech", "deep_daily_crypto", "tier"}


def load_migration() -> ModuleType:
    path = VERSIONS / f"{MIGRATION}.py"
    spec = importlib.util.spec_from_file_location(f"migration_{MIGRATION}", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def declared_checks(model: type[Base]) -> dict[str, str]:
    return {
        str(constraint.name): str(constraint.sqltext)
        for constraint in cast(Table, model.__table__).constraints
        if isinstance(constraint, sa.CheckConstraint)
    }


def offline_sql(direction: str) -> str:
    output = io.StringIO()
    context = MigrationContext.configure(
        dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output}
    )
    with Operations.context(context):
        getattr(load_migration(), direction)()
    return output.getvalue()


def test_the_migration_follows_the_head_and_writes_the_checks_the_models_declare() -> None:
    migration = load_migration()
    assert migration.revision == MIGRATION and len(migration.revision) <= 32
    assert migration.down_revision == "0151_video_pool_sync"
    assert declared_checks(NewsCandidate)[migration.TIER_CHECK] == migration.TIERS
    settings = declared_checks(NewsAutomationSettings)
    table = cast(Table, NewsAutomationSettings.__table__)
    for column, default, check in migration.DAILY:
        assert settings[check] == migration.daily_check(column)
        # The server default is the model's, so a row older code writes reads the same.
        assert table.columns[column].default.arg == default
    assert table.columns["deep_enabled"].default.arg is False


def test_a_database_that_already_has_the_tiers_is_left_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    migration = load_migration()
    operations = Mock()
    monkeypatch.setattr(migration, "op", operations)
    monkeypatch.setattr(migration, "_offline", lambda: False)
    monkeypatch.setattr(migration, "_columns", lambda _table: NEW_COLUMNS)
    migration.upgrade()
    assert operations.mock_calls == []


@pytest.mark.parametrize("direction", ["upgrade", "downgrade"])
def test_offline_sql_does_not_inspect_a_database(
    direction: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        sa, "inspect", lambda _connection: pytest.fail("offline SQL must not inspect a database")
    )
    sql = offline_sql(direction)
    if direction == "upgrade":
        for statement in (
            f"ALTER TABLE {SETTINGS} ADD COLUMN deep_enabled BOOLEAN DEFAULT false NOT NULL;",
            f"ALTER TABLE {SETTINGS} ADD COLUMN deep_daily_ai INTEGER DEFAULT 3 NOT NULL;",
            f"ALTER TABLE {SETTINGS} ADD COLUMN deep_daily_tech INTEGER DEFAULT 2 NOT NULL;",
            f"ALTER TABLE {SETTINGS} ADD COLUMN deep_daily_crypto INTEGER DEFAULT 0 NOT NULL;",
            f"ALTER TABLE {SETTINGS} ADD CONSTRAINT ck_news_deep_daily_ai CHECK "
            "(deep_daily_ai BETWEEN 0 AND 10);",
            f"ALTER TABLE {CANDIDATES} ADD COLUMN tier VARCHAR(8);",
            f"ALTER TABLE {CANDIDATES} ADD CONSTRAINT ck_news_candidate_tier CHECK (tier IS NULL",
        ):
            assert statement in sql
        # Every story that exists was written short, and the column is added before it is set.
        assert sql.index("ADD COLUMN tier") < sql.index(f"UPDATE {CANDIDATES} SET tier=")
    else:
        assert f"ALTER TABLE {CANDIDATES} DROP CONSTRAINT ck_news_candidate_tier;" in sql
        for column in NEW_COLUMNS - {"tier"}:
            assert f"ALTER TABLE {SETTINGS} DROP COLUMN {column};" in sql
        assert f"ALTER TABLE {CANDIDATES} DROP COLUMN tier;" in sql
