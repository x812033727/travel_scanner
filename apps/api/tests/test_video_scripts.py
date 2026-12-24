"""The admin's episode scripts follow Google Drive through the worker's reports."""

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
from app.models import User, VideoProject
from app.problems import AppError, app_error_handler
from app.video_scripts import service
from app.video_scripts.models import SYNC_ROW_ID, VideoScriptEpisode, VideoScriptSync
from app.video_scripts.router import router
from app.video_scripts.schemas import (
    Ack,
    DocText,
    EpisodeUpload,
    ScriptPage,
    SyncReport,
    SyncView,
    WorkerState,
)
from app.video_speech.admin_api import video_tool

URL = "/api/v1/admin/video-scripts"
WORKER = f"{URL}/drive-sync/worker"
POSTGRES = pytest.mark.skipif(
    os.getenv("RUN_INTEGRATION_TESTS") != "1", reason="requires PostgreSQL"
)
TOOL: Any = SimpleNamespace(name="video-worker")
SYNC = SyncView(
    checked_at=None,
    synced_at=None,
    status=None,
    error=None,
    requested_at=None,
    listed=[],
    remaining=0,
    episodes=0,
)


def _episode(series: str = "奇聞檔案局", slug: str = "curio-h01-lost-colony") -> dict[str, Any]:
    return {
        "path": f"{series}/H-歷史懸案/H01/製作檔/{slug}",
        "series": series,
        "category": "H-歷史懸案",
        "code": "H01",
        "slug": slug,
        "folder_id": "1AbCdEfGhIjKlMnOp",
        "modified": "2026-12-20T03:00:00Z",
        "files": 4,
        "bytes": 5000,
        "parts": [
            {"name": "", "files": 1, "bytes": 900},
            {"name": "dubs", "files": 0, "bytes": 0},
            {"name": "review", "files": 1, "bytes": 100},
            {"name": "腳本定稿", "files": 2, "bytes": 4000},
        ],
        "docs": [
            {
                "name": "腳本定稿/script.md",
                "id": "1ScriptFileId0001",
                "bytes": 30,
                "text": "# 消失的殖民地",
            },
            {"name": "review/round-1.md", "id": None, "bytes": 4, "text": "pass"},
        ],
    }


def _upload(**changes: Any) -> dict[str, Any]:
    return {"fingerprint": "a" * 64, "episode": {**_episode(), **changes}}


def _app(*, role: str | None = "content", tool: bool = True) -> FastAPI:
    application = FastAPI()
    application.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    application.include_router(router, prefix="/api/v1")

    async def session() -> AsyncIterator[None]:
        yield None

    application.dependency_overrides[get_session] = session
    if role is not None:
        user = User(id=uuid4(), email="scripts-owner@example.com", password_hash="unused")
        user.__dict__["_admin_roles_cache"] = frozenset({role})
        application.dependency_overrides[current_user] = lambda: user

    def no_token() -> None:
        raise AppError(401, "video_tool_token_invalid", "no token")

    application.dependency_overrides[video_tool] = (lambda: TOOL) if tool else no_token
    return application


def _client(application: FastAPI) -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=application), base_url="http://test")


@pytest.mark.asyncio
async def test_routes_pass_the_filters_and_keep_the_two_sides_apart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, Any]] = []

    async def page(_session: Any, **filters: Any) -> ScriptPage:
        calls.append(("page", filters))
        return ScriptPage(
            sync=SYNC, series=[], categories=[], items=[], total=0, page=1, page_size=25
        )

    async def document(_session: Any, path: str, name: str) -> DocText:
        calls.append(("document", (path, name)))
        return DocText(path=path, name=name, text="# script")

    async def request_sync(_session: Any, user: User) -> SyncView:
        calls.append(("request", user.email))
        return SYNC

    async def worker_state(_session: Any) -> WorkerState:
        return WorkerState(
            episodes={}, requested=False, requested_at=None, checked_at=None, status=None
        )

    async def upload_episode(_session: Any, _tool: Any, upload: EpisodeUpload) -> None:
        calls.append(("upload", upload.episode.path))

    async def record_report(_session: Any, _tool: Any, report: SyncReport) -> None:
        calls.append(("report", report.status))

    for name, stub in (
        ("page", page),
        ("document", document),
        ("request_sync", request_sync),
        ("worker_state", worker_state),
        ("upload_episode", upload_episode),
        ("record_report", record_report),
    ):
        monkeypatch.setattr(service, name, stub)

    async with _client(_app()) as client:
        listed = await client.get(
            URL, params={"series": "奇聞檔案局", "category": "H-歷史懸案", "q": "h01", "page": 2}
        )
        assert listed.status_code == 200
        assert calls[-1] == (
            "page",
            {
                "series": "奇聞檔案局",
                "category": "H-歷史懸案",
                "q": "h01",
                "page": 2,
                "page_size": 25,
            },
        )
        text = await client.get(
            f"{URL}/document", params={"path": _episode()["path"], "name": "腳本定稿/script.md"}
        )
        assert text.status_code == 200 and text.json()["text"] == "# script"
        # Only a Markdown file one or two folders into the episode can be asked for.
        for name in ("../secret.md", "腳本定稿/video.json", "script.md", "a/b/c/d.md"):
            refused = await client.get(f"{URL}/document", params={"path": "x", "name": name})
            assert refused.status_code == 422, name
        assert (await client.post(f"{URL}/drive-sync")).status_code == 200
        assert calls[-1] == ("request", "scripts-owner@example.com")
        assert (await client.get(WORKER)).status_code == 200
        sent = await client.post(f"{WORKER}/episode", json=_upload())
        assert sent.status_code == 200 and sent.json() == Ack().model_dump()
        assert calls[-1] == ("upload", _episode()["path"])
        done = await client.post(WORKER, json={"status": "unchanged"})
        assert done.status_code == 200 and calls[-1] == ("report", "unchanged")

    # A reader may look but not ask the worker; the worker's routes take no admin session.
    async with _client(_app(role="viewer")) as client:
        assert (await client.get(URL)).status_code == 200
        assert (await client.post(f"{URL}/drive-sync")).status_code == 403
    async with _client(_app(role=None, tool=False)) as client:
        assert (await client.get(URL)).status_code == 401
        assert (await client.get(WORKER)).status_code == 401
        assert (await client.post(f"{WORKER}/episode", json=_upload())).status_code == 401


def test_an_upload_is_an_episode_folder_and_a_report_fits_its_status() -> None:
    assert EpisodeUpload.model_validate(_upload()).episode.slug == "curio-h01-lost-colony"
    for changes in (
        {"path": "奇聞檔案局/H-歷史懸案/H01/curio-h01-lost-colony"},
        {"slug": "other"},
        {"category": "a/b"},
        {"files": 0},
        {"docs": [_episode()["docs"][0], _episode()["docs"][0]]},
        {"docs": [{"name": "腳本定稿/video.json", "bytes": 1, "text": "{}"}]},
        {"parts": [{"name": "a/b", "files": 1, "bytes": 1}]},
    ):
        with pytest.raises(ValidationError):
            EpisodeUpload.model_validate(_upload(**changes))
    assert SyncReport.model_validate({"status": "partial", "remaining": 3}).remaining == 3
    for body in (
        {"status": "failed"},
        {"status": "updated", "error": "x"},
        {"status": "failed", "error": "x", "removed": ["a"]},
        {"status": "partial"},
        {"status": "updated", "remaining": 2},
    ):
        with pytest.raises(ValidationError):
            SyncReport.model_validate(body)


@pytest_asyncio.fixture(loop_scope="module")
async def clean_tables() -> AsyncIterator[None]:
    async def wipe() -> None:
        async with SessionFactory() as session:
            await session.execute(delete(VideoScriptEpisode))
            await session.execute(delete(VideoScriptSync))
            await session.commit()

    await wipe()
    yield
    await wipe()
    await engine.dispose()


@POSTGRES
@pytest.mark.asyncio(loop_scope="module")
async def test_the_worker_rounds_fill_the_page_against_postgres(clean_tables: None) -> None:
    tag = uuid4().hex[:8]
    slug = f"curio-h01-{tag}"
    other = f"sothatswhy-a02-{tag}"
    async with SessionFactory() as session:
        owner = User(email=f"scripts-{tag}@example.com", password_hash="unused")
        session.add(owner)
        session.add(
            VideoProject(
                slug=slug,
                title=f"消失的殖民地 {tag}",
                stage="published",
                checklist=[],
                youtube_video_id="abcdefghijk",
                youtube_publish_at=datetime.now(UTC) + timedelta(days=2),
            )
        )
        await session.commit()

        empty = await service.page(session)
        assert (empty.total, empty.sync.checked_at, empty.sync.episodes) == (0, None, 0)
        state = await service.worker_state(session)
        assert (state.episodes, state.requested, state.status) == ({}, False, None)

        asked = await service.request_sync(session, owner)
        assert asked.requested_at is not None
        state = await service.worker_state(session)
        assert state.requested and state.requested_at == asked.requested_at

        first = EpisodeUpload.model_validate(_upload(**_episode(slug=slug)))
        second = EpisodeUpload.model_validate(
            {
                "fingerprint": "b" * 64,
                "episode": {
                    **_episode("原來如此事務所", other),
                    "category": "A-生活",
                    "code": "A02",
                    "path": f"原來如此事務所/A-生活/A02/製作檔/{other}",
                    "modified": "2026-12-22T03:00:00Z",
                    "docs": [],
                },
            }
        )
        await service.upload_episode(session, TOOL, first)
        await service.upload_episode(session, TOOL, second)
        await service.record_report(
            session,
            TOOL,
            SyncReport(
                status="updated",
                listed=[
                    {"series": "奇聞檔案局", "episodes": 1, "found": True},  # type: ignore[list-item]
                    {"series": "Shorts", "episodes": 0, "found": False},  # type: ignore[list-item]
                ],
                answered=asked.requested_at,
            ),
        )

        everything = await service.page(session)
        assert everything.total == 2
        assert [item.slug for item in everything.items] == [other, slug]  # newest change first
        assert everything.sync.status == "updated" and everything.sync.requested_at is None
        assert everything.sync.episodes == 2 and everything.sync.synced_at is not None
        assert [(facet.name, facet.count) for facet in everything.series] == [
            ("原來如此事務所", 1),
            ("奇聞檔案局", 1),
        ]
        assert everything.categories == []
        assert [item.found for item in everything.sync.listed] == [True, False]

        curio = await service.page(session, series="奇聞檔案局")
        assert [(facet.name, facet.count) for facet in curio.categories] == [("H-歷史懸案", 1)]
        (episode,) = curio.items
        assert episode.folder_url == "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp"
        assert episode.has == ["review", "script"]  # an empty dubs folder is not a dub
        assert [(doc.name, doc.url) for doc in episode.docs] == [
            ("腳本定稿/script.md", "https://drive.google.com/file/d/1ScriptFileId0001/view"),
            ("review/round-1.md", None),
        ]
        assert episode.site is not None and episode.site.state == "scheduled"
        assert episode.site.title == f"消失的殖民地 {tag}"
        assert (await service.page(session, series="原來如此事務所")).items[0].site is None

        # The search reads the folder's names and the site's title of the same slug.
        for needle, expected in (("h01", [slug]), (f"殖民地 {tag}", [slug]), ("a-生活", [other])):
            found = await service.page(session, q=needle)
            assert [item.slug for item in found.items] == expected, needle
        assert (await service.page(session, q="100%_")).total == 0
        paged = await service.page(session, page=2, page_size=1)
        assert (paged.total, [item.slug for item in paged.items]) == (2, [slug])

        text = await service.document(session, first.episode.path, "腳本定稿/script.md")
        assert text.text == "# 消失的殖民地"
        for path, name in ((first.episode.path, "腳本定稿/brief.md"), ("nowhere", "a/b.md")):
            with pytest.raises(AppError) as missing:
                await service.document(session, path, name)
            assert missing.value.status == 404

        # The same folder sent again replaces its row; a failed round keeps what is held and
        # leaves a newer request for the next round.
        changed = _upload(**{**_episode(slug=slug), "files": 9, "docs": []})
        await service.upload_episode(
            session, TOOL, EpisodeUpload.model_validate({**changed, "fingerprint": "c" * 64})
        )
        state = await service.worker_state(session)
        assert state.episodes[first.episode.path] == "c" * 64 and len(state.episodes) == 2
        again = await service.request_sync(session, owner)
        await service.record_report(
            session,
            TOOL,
            SyncReport(status="failed", error="rclone: 403", answered=asked.requested_at),
        )
        failed = await service.view(session)
        assert (failed.status, failed.error, failed.episodes) == ("failed", "rclone: 403", 2)
        assert failed.requested_at == again.requested_at
        assert [item.found for item in failed.listed] == [True, False]

        await service.record_report(
            session,
            TOOL,
            SyncReport(status="updated", removed=[second.episode.path, "never/held"]),
        )
        left = await service.page(session)
        assert [item.slug for item in left.items] == [slug]
        assert left.items[0].files == 9 and left.items[0].docs == []
        row = await session.get(VideoScriptSync, SYNC_ROW_ID)
        assert row is not None and row.error is None and row.requested_by == owner.email

        await session.execute(delete(VideoProject).where(VideoProject.slug == slug))
        await session.delete(owner)
        await session.commit()
