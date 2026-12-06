"""The admin's topic pools follow Google Drive through the worker's reports (admin_sync.py)."""

from __future__ import annotations

import base64
import gzip
import json
from collections.abc import AsyncIterator
from datetime import timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.exc import IntegrityError

from app.auth.service import current_user
from app.db import get_session
from app.models import User
from app.problems import AppError, app_error_handler
from app.video_pools import admin_sync, catalog
from app.video_pools.models import VideoPoolSync
from app.video_pools.router import router
from app.video_pools.schemas import SeriesBundle
from app.video_speech.admin_api import video_tool

URL = "/api/v1/admin/video-pools"
WORKER = f"{URL}/drive-sync/worker"
HASH = "a" * 64


class FakeSession:
    """Just enough of AsyncSession for the one sync row."""

    def __init__(self) -> None:
        self.row: VideoPoolSync | None = None
        self.commits = 0

    async def get(self, model: Any, ident: int, **_: Any) -> VideoPoolSync | None:
        assert model is VideoPoolSync and ident == 1
        return self.row

    def add(self, row: VideoPoolSync) -> None:
        self.row = row

    async def scalar(self, statement: Any) -> Any:
        column = statement.selected_columns[0].key
        return getattr(self.row, column) if self.row is not None else None

    async def flush(self) -> None:
        return None

    async def rollback(self) -> None:
        return None

    async def commit(self) -> None:
        self.commits += 1


@pytest.fixture(autouse=True)
def _fresh_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(admin_sync, "_cache", None)
    monkeypatch.setattr(admin_sync, "_image_cache", None)


def _app(db: FakeSession, *, role: str | None = "content", tool: bool = True) -> FastAPI:
    application = FastAPI()
    application.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    application.include_router(router, prefix="/api/v1")

    async def session() -> AsyncIterator[FakeSession]:
        yield db

    application.dependency_overrides[get_session] = session
    if role is not None:
        user = User(id=uuid4(), email="pools-owner@example.com", password_hash="unused")
        user.__dict__["_admin_roles_cache"] = frozenset({role})
        application.dependency_overrides[current_user] = lambda: user

    def no_token() -> None:
        # What video_tool answers when no live token comes with the request.
        raise AppError(401, "video_tool_token_invalid", "no token")

    application.dependency_overrides[video_tool] = (
        (lambda: SimpleNamespace(name="video-worker")) if tool else no_token
    )
    return application


def _client(application: FastAPI) -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=application), base_url="http://test")


def _series(key: str = "curio", revision: str = "2026-12-03-curio-3178") -> dict[str, Any]:
    raw: dict[str, Any] = json.loads(catalog.BUNDLE_PATH.read_text(encoding="utf-8"))
    series: dict[str, Any] = next(item for item in raw["series"] if item["key"] == key)
    series["revision"] = revision
    return series


def _packed(content: dict[str, Any] | bytes) -> str:
    raw = content if isinstance(content, bytes) else json.dumps(content).encode()
    return base64.b64encode(gzip.compress(raw)).decode()


def _upload(
    content: dict[str, Any] | bytes, key: str = "curio", source_hash: str = HASH
) -> dict[str, Any]:
    return {
        "source_hash": source_hash,
        "source": {"key": key, "path": f"AI劇/{key}/pools.json", "md5": "b" * 32},
        "series_gzip_b64": _packed(content),
    }


def _revision(overview: Any, key: str) -> str:
    return str(next(s for s in overview.json()["series"] if s["key"] == key)["revision"])


async def test_the_image_bundle_is_served_until_drive_reports() -> None:
    db = FakeSession()
    async with _client(_app(db)) as client:
        overview = await client.get(URL)
        sync = await client.get(f"{URL}/drive-sync")
    assert overview.status_code == 200
    assert sync.json()["source"] == "image"
    image = {s.key: s.revision for s in catalog.load_bundle().series}
    assert {s["key"]: s["revision"] for s in overview.json()["series"]} == image


async def test_a_series_from_drive_replaces_only_that_series() -> None:
    db = FakeSession()
    image = {s.key: s.revision for s in catalog.load_bundle().series}
    async with _client(_app(db)) as client:
        answer = await client.post(f"{WORKER}/curio", json=_upload(_series()))
        overview = await client.get(URL)
        themes = await client.get(f"{URL}/curio/themes")
        await client.post(
            f"{WORKER}/so-thats-why",
            json=_upload(_series("so-thats-why", "pool-10583"), "so-thats-why", "e" * 64),
        )
        done = await client.post(
            WORKER, json={"status": "updated", "updated": ["curio", "so-thats-why"]}
        )
        both = await client.get(URL)
        sync = await client.get(f"{URL}/drive-sync")
    assert answer.status_code == 200
    assert answer.json() == {
        "source_hashes": {"curio": HASH},
        "requested": False,
        "requested_at": None,
    }
    assert _revision(overview, "curio") == "2026-12-03-curio-3178"
    assert _revision(overview, "so-thats-why") == image["so-thats-why"]
    assert themes.status_code == 200
    assert done.json()["source_hashes"] == {"curio": HASH, "so-thats-why": "e" * 64}
    assert _revision(both, "so-thats-why") == "pool-10583"
    view = sync.json()
    assert view["source"] == "drive" and view["status"] == "updated"
    assert view["revisions"] == {"curio": "2026-12-03-curio-3178", "so-thats-why": "pool-10583"}
    assert [source["key"] for source in view["sources"]] == ["curio", "so-thats-why"]
    assert db.row is not None and db.row.bundle_sha256 and db.row.synced_at and db.row.checked_at


async def test_unchanged_and_failed_rounds_keep_the_bundle() -> None:
    db = FakeSession()
    async with _client(_app(db)) as client:
        await client.post(f"{WORKER}/curio", json=_upload(_series()))
        assert db.row is not None
        synced, sha = db.row.synced_at, db.row.bundle_sha256
        same = await client.post(WORKER, json={"status": "unchanged"})
        failed = await client.post(WORKER, json={"status": "failed", "error": "rclone: 403"})
        overview = await client.get(URL)
        sync = await client.get(f"{URL}/drive-sync")
    assert same.status_code == failed.status_code == 200
    assert (db.row.synced_at, db.row.bundle_sha256) == (synced, sha)
    # A failed round keeps the fingerprints, so the next round downloads only what changed.
    assert failed.json()["source_hashes"] == {"curio": HASH}
    assert _revision(overview, "curio") == "2026-12-03-curio-3178"
    assert sync.json()["status"] == "failed" and sync.json()["error"] == "rclone: 403"


async def test_sync_now_is_answered_by_the_next_round() -> None:
    db = FakeSession()
    async with _client(_app(db)) as client:
        before = await client.get(WORKER)
        asked = await client.post(f"{URL}/drive-sync")
        waiting = await client.get(WORKER)
        seen = waiting.json()["requested_at"]
        await client.post(WORKER, json={"status": "unchanged", "answered": seen})
        after = await client.get(WORKER)
    idle = {"source_hashes": {}, "requested": False, "requested_at": None}
    assert before.json() == idle
    assert asked.status_code == 200 and asked.json()["requested_at"]
    assert waiting.json()["requested"] is True and seen
    assert after.json() == idle


async def test_a_sync_now_made_during_a_round_waits_for_the_next_one() -> None:
    db = FakeSession()
    async with _client(_app(db)) as client:
        await client.post(f"{URL}/drive-sync")
        seen = (await client.get(WORKER)).json()["requested_at"]
        # The owner asks again while the round is reading Drive ...
        assert db.row is not None
        db.row.requested_at = db.row.requested_at + timedelta(seconds=5)
        await client.post(WORKER, json={"status": "unchanged", "answered": seen})
        kept = await client.get(WORKER)
        # ... and a round that saw no request answers none.
        await client.post(WORKER, json={"status": "unchanged"})
        still = await client.get(WORKER)
    assert kept.json()["requested"] is True
    assert still.json()["requested"] is True


async def test_the_first_row_survives_two_writers_creating_it() -> None:
    class RacingSession(FakeSession):
        def __init__(self) -> None:
            super().__init__()
            self.winner = VideoPoolSync(id=1)
            self.raced = False

        async def get(self, model: Any, ident: int, **_: Any) -> VideoPoolSync | None:
            return self.winner if self.raced else None

        async def flush(self) -> None:
            self.raced = True
            raise IntegrityError("INSERT", {}, Exception("duplicate key"))

    db = RacingSession()
    row = await admin_sync._row_for_update(db)  # type: ignore[arg-type]
    assert row is db.winner


async def test_a_merged_bundle_past_the_limit_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    db = FakeSession()
    single = SeriesBundle.model_validate_json(json.dumps(_series())).model_dump_json().encode()
    async with _client(_app(db)) as client:
        assert (await client.get(URL)).status_code == 200  # the image is read under the old cap
        monkeypatch.setattr(catalog, "MAX_BUNDLE_BYTES", len(single) + 4096)
        response = await client.post(f"{WORKER}/curio", json=_upload(single))
    assert response.status_code == 422
    assert response.json()["code"] == "video_pools_bundle_invalid"
    assert db.row is None


@pytest.mark.parametrize(
    "report",
    [
        {"status": "updated"},
        {"status": "unchanged", "updated": ["curio"]},
        {"status": "failed"},
        {"status": "done"},
    ],
)
async def test_rounds_that_do_not_fit_their_status_are_refused(report: dict[str, Any]) -> None:
    db = FakeSession()
    async with _client(_app(db)) as client:
        response = await client.post(WORKER, json=report)
    assert response.status_code == 422
    assert db.row is None


async def test_an_invalid_series_is_refused_and_the_old_one_stays() -> None:
    db = FakeSession()
    broken = _series()
    broken["counts"]["producible"] += 1
    async with _client(_app(db)) as client:
        await client.post(f"{WORKER}/curio", json=_upload(_series()))
        refused = await client.post(f"{WORKER}/curio", json=_upload(broken, source_hash="c" * 64))
        not_gzip = await client.post(
            f"{WORKER}/curio",
            json={**_upload(_series()), "series_gzip_b64": base64.b64encode(b"x").decode()},
        )
        wrong_key = await client.post(f"{WORKER}/so-thats-why", json=_upload(_series()))
        overview = await client.get(URL)
    assert refused.status_code == not_gzip.status_code == wrong_key.status_code == 422
    assert refused.json()["code"] == "video_pools_bundle_invalid"
    assert db.row is not None and db.row.source_hashes == {"curio": HASH}
    assert _revision(overview, "curio") == "2026-12-03-curio-3178"


async def test_a_series_that_inflates_past_the_limit_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(catalog, "MAX_BUNDLE_BYTES", 1024)
    db = FakeSession()
    async with _client(_app(db)) as client:
        response = await client.post(f"{WORKER}/curio", json=_upload(b"{" + b" " * 4096 + b"}"))
    assert response.status_code == 422
    assert db.row is None


async def test_the_parsed_bundle_is_reused_until_its_hash_changes() -> None:
    db = FakeSession()
    async with _client(_app(db)) as client:
        await client.post(f"{WORKER}/curio", json=_upload(_series(revision="rev-one")))
    admin_sync._cache = None
    first = await admin_sync.current_bundle(db)  # type: ignore[arg-type]
    assert await admin_sync.current_bundle(db) is first  # type: ignore[arg-type]
    async with _client(_app(db)) as client:
        await client.post(f"{WORKER}/curio", json=_upload(_series(revision="rev-two")))
    second = await admin_sync.current_bundle(db)  # type: ignore[arg-type]
    assert second is not first
    assert next(s for s in second.series if s.key == "curio").revision == "rev-two"


async def test_who_may_read_ask_and_report() -> None:
    db = FakeSession()
    async with _client(_app(db, role="viewer", tool=False)) as client:
        view = await client.get(f"{URL}/drive-sync")
        ask = await client.post(f"{URL}/drive-sync")
        report = await client.post(WORKER, json={"status": "unchanged"})
        upload = await client.post(f"{WORKER}/curio", json=_upload(_series()))
        state = await client.get(WORKER)
    assert view.status_code == 200
    assert ask.status_code == 403
    # Without a video tool token the worker routes refuse, whatever admin role the caller has.
    assert report.status_code == upload.status_code == state.status_code == 401
    assert db.row is None
