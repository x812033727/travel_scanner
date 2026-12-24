"""/admin/drive shows what the worker last read on Google Drive beside what the site knows."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import delete

from app.auth.service import current_user
from app.db import SessionFactory, engine, get_session
from app.drive_overview import admin_service as service
from app.drive_overview.admin_api import router
from app.drive_overview.models import OVERVIEW_ROW_ID, DriveOverviewRow
from app.drive_overview.schemas import (
    BackupSummary,
    DriveOverview,
    DriveSummary,
    OverviewReport,
    ScriptsSummary,
    Space,
    SyncLine,
    WorkerState,
)
from app.models import User
from app.problems import AppError, app_error_handler
from app.video_speech.admin_api import video_tool

URL = "/api/v1/admin/drive"
WORKER = f"{URL}/sync/worker"
POSTGRES = pytest.mark.skipif(
    os.getenv("RUN_INTEGRATION_TESTS") != "1", reason="requires PostgreSQL"
)
TOOL: Any = SimpleNamespace(name="video-worker")
SYNC = SyncLine(checked_at=None, status=None, error=None, problems=[], requested_at=None)
BACKUP = BackupSummary(
    enabled=True,
    path="AI/備份/AI劇",
    problem=None,
    uploaded=12,
    backed_up=10,
    unfinished=2,
    overdue=1,
    space=Space(free_bytes=5, total_bytes=10, at=None),
)
ENTRY = "- 2026-12-24 14:42Z | `gemini` | `通用/lexicon.json` | sha256:`f8605c37223c` | 補登詞條"


def _report(**changes: Any) -> dict[str, Any]:
    return {
        "status": "ok",
        "rules": {
            "found": True,
            "files": [
                {
                    "path": "CHANGELOG.md",
                    "bytes": 48_410,
                    "modified": "2026-12-24T14:42:59Z",
                    "id": "synthetic-changelog-file-id-0001",
                },
                {"path": "通用/lexicon.json", "bytes": 900, "modified": None, "id": None},
            ],
        },
        "changelog": f"# 雲端規則正本異動紀錄\n- 手寫的一行\n{ENTRY}\n",
        "sheets": {
            "found": True,
            "files": [
                {
                    "name": "奇聞檔案局",
                    "modified": "2026-12-22T06:49:57Z",
                    "id": "synthetic-index-sheet-file-id-0002",
                }
            ],
        },
        "dumps": {
            "found": True,
            "runs": 14,
            "oldest": "20261210T201800Z",
            "newest": {
                "name": "20261223T201910Z",
                "files": 3,
                "bytes": 52_000_000,
                "folder_id": "synthetic-nightly-folder-id-0003",
            },
        },
        **changes,
    }


def _app(*, role: str | None = "content", tool: bool = True) -> FastAPI:
    application = FastAPI()
    application.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    application.include_router(router, prefix="/api/v1")

    async def session() -> AsyncIterator[None]:
        yield None

    application.dependency_overrides[get_session] = session
    if role is not None:
        user = User(id=uuid4(), email="drive-owner@example.com", password_hash="unused")
        user.__dict__["_admin_roles_cache"] = frozenset({role})
        application.dependency_overrides[current_user] = lambda: user

    def no_token() -> None:
        raise AppError(401, "video_tool_token_invalid", "no token")

    application.dependency_overrides[video_tool] = (lambda: TOOL) if tool else no_token
    return application


def _client(application: FastAPI) -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=application), base_url="http://test")


@pytest.mark.asyncio
async def test_routes_keep_readers_askers_and_the_worker_apart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, Any]] = []

    async def overview(_session: Any) -> DriveOverview:
        return DriveOverview(
            sync=SYNC,
            backup=BACKUP,
            database=None,
            rules=None,
            sheets=None,
            scripts=ScriptsSummary(episodes=0, checked_at=None),
        )

    async def summary(_session: Any) -> DriveSummary:
        return DriveSummary(sync=SYNC, backup=BACKUP, database=None)

    async def request_sync(_session: Any, user: User) -> SyncLine:
        calls.append(("request", user.email))
        return SYNC

    async def worker_state(_session: Any) -> WorkerState:
        return WorkerState(requested=False, requested_at=None, checked_at=None, status=None)

    async def record_report(_session: Any, _tool: Any, report: OverviewReport) -> None:
        calls.append(("report", report.status))

    for name, stub in (
        ("overview", overview),
        ("summary", summary),
        ("request_sync", request_sync),
        ("worker_state", worker_state),
        ("record_report", record_report),
    ):
        monkeypatch.setattr(service, name, stub)

    async with _client(_app()) as client:
        page = await client.get(URL)
        assert page.status_code == 200 and page.json()["backup"]["unfinished"] == 2
        card = await client.get(f"{URL}/summary")
        assert card.status_code == 200 and set(card.json()) == {"sync", "backup", "database"}
        assert (await client.post(f"{URL}/sync")).status_code == 200
        assert calls[-1] == ("request", "drive-owner@example.com")
        assert (await client.get(WORKER)).status_code == 200
        sent = await client.post(WORKER, json=_report())
        assert sent.status_code == 200 and calls[-1] == ("report", "ok")
        assert (await client.post(WORKER, json={"status": "ok"})).status_code == 422

    # A reader may look but not ask the worker; the worker's routes take no admin session.
    async with _client(_app(role="viewer")) as client:
        assert (await client.get(URL)).status_code == 200
        assert (await client.get(f"{URL}/summary")).status_code == 200
        assert (await client.post(f"{URL}/sync")).status_code == 403
    async with _client(_app(role=None, tool=False)) as client:
        assert (await client.get(URL)).status_code == 401
        assert (await client.get(WORKER)).status_code == 401
        assert (await client.post(WORKER, json=_report())).status_code == 401


def test_a_report_fits_its_status_and_names_only_what_is_below_the_folders() -> None:
    assert OverviewReport.model_validate(_report()).dumps is not None
    partial = _report(
        status="partial", sheets=None, problems=[{"section": "sheets", "message": "403"}]
    )
    assert OverviewReport.model_validate(partial).sheets is None
    failed = {"status": "failed", "error": "rclone is not set"}
    assert OverviewReport.model_validate(failed).error == "rclone is not set"
    for body in (
        {"status": "failed"},
        {**failed, "rules": _report()["rules"]},
        _report(error="x"),
        _report(status="partial"),
        _report(problems=[{"section": "sheets", "message": "403"}]),
        {"status": "ok"},
        _report(rules={"found": True, "files": [{"path": "../up.md", "bytes": 1}]}),
        _report(rules={"found": True, "files": [{"path": "/abs.md", "bytes": 1}]}),
        _report(rules={"found": True, "files": [{"path": "a//b.md", "bytes": 1}]}),
        _report(sheets={"found": True, "files": [{"name": "a/b"}]}),
        _report(dumps={"found": True, "runs": 1, "newest": {"name": "x", "files": 1, "bytes": 1}}),
        _report(changelog="長" * 40_001),
        _report(problems=[{"section": "videos", "message": "x"}], status="partial"),
    ):
        with pytest.raises(ValidationError):
            OverviewReport.model_validate(body)


def test_the_change_log_reads_newest_first_and_keeps_a_line_in_another_form() -> None:
    older = "- 2026-11-25 06:20Z | `agent` | `_規則/通用/a.md` | sha256:`8221b917b75f` | 第一筆"
    text = f"# 標題\n> 說明\n\n## 2026-11-25 — 啟用\n- 建立 `_規則/`\n{older}\n{ENTRY}  \n"
    newest, first, hand = service.changelog_entries(text)
    assert (newest.at, newest.agent, newest.target, newest.sha, newest.note) == (
        datetime(2026, 12, 24, 14, 42, tzinfo=UTC),
        "gemini",
        "通用/lexicon.json",
        "f8605c37223c",
        "補登詞條",
    )
    assert (first.agent, first.note) == ("agent", "第一筆")
    assert (hand.at, hand.agent, hand.note) == (None, None, "建立 `_規則/`")
    assert service.changelog_entries(None) == []
    many = "\n".join(f"- 第 {index} 筆" for index in range(60))
    shown = service.changelog_entries(many)
    assert len(shown) == service.CHANGELOG_SHOWN and shown[0].note == "第 59 筆"


@pytest_asyncio.fixture(loop_scope="module")
async def clean_row() -> AsyncIterator[None]:
    async def wipe() -> None:
        async with SessionFactory() as session:
            await session.execute(delete(DriveOverviewRow))
            await session.commit()

    await wipe()
    yield
    await wipe()
    await engine.dispose()


@POSTGRES
@pytest.mark.asyncio(loop_scope="module")
async def test_the_worker_rounds_fill_the_page_against_postgres(
    clean_row: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    tag = uuid4().hex[:8]
    async with SessionFactory() as session:
        owner = User(email=f"drive-{tag}@example.com", password_hash="unused")
        session.add(owner)
        await session.commit()

        # Before the worker's first round: the site's own numbers, and nothing read from Drive.
        empty = await service.overview(session)
        assert (empty.sync.checked_at, empty.rules, empty.sheets, empty.database) == (
            None,
            None,
            None,
            None,
        )
        assert empty.backup.uploaded >= empty.backup.backed_up >= 0
        assert empty.scripts.episodes >= 0
        state = await service.worker_state(session)
        assert (state.requested, state.checked_at, state.status) == (False, None, None)

        asked = await service.request_sync(session, owner)
        assert asked.requested_at is not None
        assert (await service.worker_state(session)).requested_at == asked.requested_at

        # The newest run is the night before "now", so it is not late.
        monkeypatch.setattr(service, "_now", lambda: datetime(2026, 12, 24, 3, 0, tzinfo=UTC))
        await service.record_report(
            session, TOOL, OverviewReport.model_validate(_report(answered=asked.requested_at))
        )
        page = await service.overview(session)
        assert (page.sync.status, page.sync.problems, page.sync.requested_at) == ("ok", [], None)
        assert page.rules is not None and page.sheets is not None and page.database is not None
        assert [(item.folder, item.name) for item in page.rules.files] == [
            ("", "CHANGELOG.md"),
            ("通用", "lexicon.json"),
        ]
        log = "https://drive.google.com/file/d/synthetic-changelog-file-id-0001/view"
        assert (page.rules.files[0].url, page.rules.changelog_url) == (log, log)
        assert page.rules.files[1].url is None
        assert [entry.note for entry in page.rules.changelog] == ["補登詞條", "手寫的一行"]
        assert page.rules.read_at == datetime(2026, 12, 24, 3, 0, tzinfo=UTC)
        (sheet,) = page.sheets.files
        assert sheet.url == ("https://drive.google.com/open?id=synthetic-index-sheet-file-id-0002")
        newest = page.database.newest
        assert newest is not None and newest.at == datetime(2026, 12, 23, 20, 19, 10, tzinfo=UTC)
        assert newest.folder_url == (
            "https://drive.google.com/drive/folders/synthetic-nightly-folder-id-0003"
        )
        assert (page.database.runs, page.database.stale) == (14, False)
        assert page.database.oldest_at == datetime(2026, 12, 10, 20, 18, tzinfo=UTC)
        card = await service.summary(session)
        assert card.database == page.database and card.backup == page.backup

        # A day and a half later with no newer run, the nightly copy is late.
        later = datetime(2026, 12, 23, 20, 19, 10, tzinfo=UTC) + timedelta(hours=37)
        monkeypatch.setattr(service, "_now", lambda: later)
        late = await service.summary(session)
        assert late.database is not None and late.database.stale

        # A section the next round could not read keeps the older reading and is named; a
        # request made while that round ran is left for the next one.
        again = await service.request_sync(session, owner)
        partial = _report(
            status="partial",
            sheets=None,
            dumps={"found": False},
            problems=[{"section": "sheets", "message": "googleapi: Error 403"}],
            answered=asked.requested_at,
        )
        await service.record_report(session, TOOL, OverviewReport.model_validate(partial))
        kept = await service.overview(session)
        assert kept.sync.status == "partial" and kept.sync.requested_at == again.requested_at
        assert [problem.section for problem in kept.sync.problems] == ["sheets"]
        assert kept.sheets is not None and kept.sheets.files[0].name == "奇聞檔案局"
        assert kept.sheets.read_at == datetime(2026, 12, 24, 3, 0, tzinfo=UTC)
        assert kept.database is not None
        assert (kept.database.found, kept.database.newest, kept.database.stale) == (
            False,
            None,
            True,
        )

        # A failed round keeps everything and says why.
        await service.record_report(
            session,
            TOOL,
            OverviewReport(status="failed", error="rclone: no config", answered=again.requested_at),
        )
        failed = await service.overview(session)
        assert (failed.sync.status, failed.sync.error) == ("failed", "rclone: no config")
        assert failed.sync.problems == [] and failed.sync.requested_at is None
        assert failed.rules is not None and len(failed.rules.files) == 2
        row = await session.get(DriveOverviewRow, OVERVIEW_ROW_ID)
        assert row is not None and row.requested_by is None

        await session.delete(owner)
        await session.commit()
