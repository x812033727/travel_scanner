"""What the site answers now that the owner has stopped the host's drama and Shorts lines
(2026-12-25, app/video_automation/retired.py).

The settings still hold both lines switched on, as the site's own did when they stopped: what
stops them is the site's code, so the worker gets nothing for them and nobody can start one by
hand. Brand stories (``kind: "story"``) use the same tables and go on, and what was already made
stays readable. How the stopped code behaves with the switch off is tested where it always was.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import datetime
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import User, VideoToolToken
from app.video_automation import admin_api as automation_api
from app.video_automation import retired
from app.video_automation import settings as settings_service
from app.video_automation.models import (
    VideoDramaEpisode,
    VideoDramaMessage,
    VideoDramaRequest,
    VideoDramaSeries,
)
from app.video_shorts import admin_automation_api as shorts_tool_api
from app.video_shorts import overview
from app.video_shorts import settings as shorts_settings
from app.video_speech import admin_api as speech_api
from tests.test_video_shorts import Site as ShortsRoutesSite
from tests.test_video_shorts import _app as shorts_app
from tests.test_video_shorts import _with_roles, link_channel, runtime
from tests.test_video_shorts import site as shorts_routes_site
from tests.test_video_shorts_publish import (
    HOURS,
    ShortsSite,
    open_shorts_site,
    project_of,
    ready,
    slot_of,
    ticked,
)
from tests.test_video_shorts_publish import now as shorts_now
from tests.test_video_story import WHEN, _episode, _series
from tests.test_video_story import db as story_db
from tests.test_video_story_admin import _app, _user

db = story_db
now = shorts_now
routes_site = shorts_routes_site
shorts_runtime = runtime

Factory = async_sessionmaker[AsyncSession]
OWNER = "/api/v1/admin/video-automation"
TOOL = "/api/v1/video/automation"
REFUSED = (409, "video_drama_line_retired")


@pytest.fixture
def no_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    for module in (automation_api, shorts_tool_api):
        monkeypatch.setattr(module, "enforce_named_rate_limit", AsyncMock())


def _worker(factory: Factory, user: User) -> AsyncClient:
    """The owner's routes and the worker's, on one site."""
    app = _app(factory, user)
    app.include_router(automation_api.tool_router, prefix="/api/v1")
    token = VideoToolToken(id=uuid4(), name="worker", token_hash="h" * 64, token_prefix="mkv_w")
    app.dependency_overrides[speech_api.video_tool] = lambda: token
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://t")


async def _add(factory: Factory, *rows: object) -> None:
    async with factory() as session:
        session.add_all(rows)
        await session.commit()


async def _drama(
    factory: Factory, kind: str = "series", slug: str = "wenjian", line: str = "再快一點"
) -> VideoDramaSeries:
    """An active drama with an episode ready to make and a line from the owner on its bible."""
    series = _series(
        slug=slug,
        kind=kind,
        hands_off=False,
        visual_tier="clips",
        target_minutes=3,
        planned_episodes=1 if kind == "one-off" else 10,
        look=None,
        image_model=None,
    )
    episode = _episode(1)
    episode.series_id = series.id
    subject = "bible" if kind == "one-off" else "setting"
    message = VideoDramaMessage(
        id=uuid4(),
        series_id=series.id,
        subject=subject,
        author="owner",
        body_md=line,
        refers_to="v1",
        created_at=WHEN,
    )
    await _add(factory, series)
    await _add(factory, episode, message)
    return series


async def _story(factory: Factory) -> VideoDramaSeries:
    series = _series(slug="stories-test")
    episode = _episode(1)
    episode.series_id = series.id
    episode.slug = "story-rolling-case"
    await _add(factory, series)
    await _add(factory, episode)
    return series


def test_both_lines_are_stopped_and_a_brand_story_is_not() -> None:
    assert retired.drama_line_stopped() and retired.shorts_line_stopped()
    assert retired.drama_line_stopped("series") and retired.drama_line_stopped("one-off")
    assert not retired.drama_line_stopped("story")


async def test_the_worker_gets_no_drama_work_and_the_brand_story_behind_it(
    db: Factory, no_rate_limit: None
) -> None:
    owner = await _user(db, "owner")
    await _drama(db)
    await _drama(db, "one-off", "one-off-1a2b3c4d")
    await _add(
        db,
        VideoDramaRequest(
            id=uuid4(),
            premise="精衛填海",
            style_preset="cinematic-3d",
            target_minutes=3,
            status="queued",
            created_at=WHEN,
            updated_at=WHEN,
        ),
    )
    async with _worker(db, owner) as client:
        # The queue's own switch is on, and still nothing comes out of it.
        async with db() as session:
            assert (await settings_service.settings_row(session)).drama_enabled is True
        assert (await client.get(f"{TOOL}/drama-requests/next")).json() == {"request": None}
        assert (await client.get(f"{TOOL}/series/next")).json() == {"job": None}
        assert (await client.get(f"{TOOL}/series/messages/next")).json() == {"job": None}

        # A brand story newer than both dramas is what the worker is given.
        await _story(db)
        job = (await client.get(f"{TOOL}/series/next")).json()["job"]
    assert (job["kind"], job["series"]["slug"]) == ("episode", "stories-test")


async def test_the_owner_starts_no_drama_and_can_only_put_one_away(db: Factory) -> None:
    owner = await _user(db, "owner")
    await _drama(db)
    one = f"{OWNER}/series/wenjian"
    asked: list[tuple[str, str, dict[str, object] | None]] = [
        ("POST", f"{OWNER}/drama-requests", {"premise": "精衛填海"}),
        ("POST", f"{OWNER}/series", {"slug": "new-one", "title": "新作品", "premise": "p"}),
        ("POST", f"{one}/docs/setting/decision", {"decision": "approve", "expected_version": 1}),
        ("POST", f"{one}/actions/plan-next-chapter", None),
        ("POST", f"{one}/episodes/1/redo", None),
        ("POST", f"{one}/messages", {"subject": "setting", "body": "再快一點"}),
    ]
    async with _worker(db, owner) as client:
        for method, path, body in asked:
            answer = await client.request(method, path, json=body)
            assert (answer.status_code, answer.json().get("code")) == REFUSED, (path, answer.text)
        # A slug nobody has is still not found, rather than "stopped".
        missing = await client.patch(f"{OWNER}/series/nobody", json={"status": "paused"})
        assert missing.status_code == 404
        # Pausing one and withdrawing it take work away, so both still answer.
        paused = await client.patch(one, json={"status": "paused"})
        assert paused.status_code == 200 and paused.json()["status"] == "paused"
        # What was made and said stays readable.
        assert (await client.get(one)).json()["title"] == "品牌故事（測試）"
        thread = await client.get(f"{one}/messages", params={"subject": "setting"})
        assert [line["body_md"] for line in thread.json()["messages"]] == ["再快一點"]
    async with db() as session:
        assert await session.scalar(select(func.count()).select_from(VideoDramaSeries)) == 1
        assert await session.scalar(select(func.count()).select_from(VideoDramaRequest)) == 0
        episode = await session.scalar(select(VideoDramaEpisode))
        assert episode is not None and episode.status == "ready"


async def test_the_owner_still_steers_a_brand_story(db: Factory) -> None:
    owner = await _user(db, "owner")
    await _story(db)
    one = f"{OWNER}/series/stories-test"
    async with _worker(db, owner) as client:
        paused = await client.patch(one, json={"status": "paused"})
        assert paused.status_code == 200 and paused.json()["status"] == "paused"
        skipped = await client.post(f"{one}/episodes/1/skip")
        assert skipped.status_code == 200


async def test_the_shorts_worker_gets_nothing_and_starts_nothing(
    routes_site: ShortsRoutesSite, no_rate_limit: None
) -> None:
    async with routes_site.session() as session:
        (await shorts_settings.settings_row(session)).enabled = True
        await session.commit()
    app = shorts_app(None, routes_site)
    app.include_router(shorts_tool_api.tool_router, prefix="/api/v1")
    app.dependency_overrides[speech_api.video_tool] = lambda: routes_site.token
    base = f"{TOOL}/shorts/"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
        answer = (await client.get(base + "next")).json()
        assert answer["kind"] is None and answer["holds"] == [retired.SHORTS_DETAIL]
        started = await client.post(base + "lab-one/start")
        assert (started.status_code, started.json()["code"]) == (409, "video_shorts_line_retired")


async def test_the_owner_starts_no_shorts_run_but_sets_what_a_hand_made_short_is_held_to(
    routes_site: ShortsRoutesSite, shorts_runtime: None
) -> None:
    await link_channel(routes_site)
    app = shorts_app(_with_roles("owner"), routes_site)
    base = "/api/v1/admin/video-shorts/"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
        for path, body in (
            ("campaign/start", {"first_day": "2027-01-04"}),
            ("autopublish", {"text_sha256": "0" * 64}),
            ("resume", None),
        ):
            refused = await client.post(base + path, json=body)
            assert (refused.status_code, refused.json()["code"]) == (
                409,
                "video_shorts_line_retired",
            ), path
        # The two that stop something still work.
        assert (await client.post(base + "pause")).status_code == 200
        # A channel with no consent, no stock and no budget asks the owner for nothing.
        async with routes_site.session() as session:
            assert await overview.owner_needs_count(session) == 0
        saved = await client.put(base + "settings", json={"seconds_max": 45, "locales": ["ja"]})
        assert saved.status_code == 200, saved.text
        assert (saved.json()["seconds_max"], saved.json()["locales"]) == (45, ["ja"])


@pytest.fixture
async def calendar_site(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> AsyncIterator[ShortsSite]:
    async with open_shorts_site(monkeypatch, tmp_path, "sqlite") as value:
        yield value


async def test_a_knock_sends_nothing_under_a_consent_that_still_holds(
    calendar_site: ShortsSite, now: datetime
) -> None:
    # Everything the calendar would need: a linked channel, the owner's consent, a locked slot.
    locked = await ready(calendar_site, now)
    answer = await ticked(calendar_site, now)
    assert answer.sent == 0 and calendar_site.launched == []
    assert (await project_of(calendar_site)).youtube_sync is None
    later = await ticked(calendar_site, now + 30 * HOURS)
    assert later.sent == 0 and calendar_site.launched == []
    assert (await slot_of(calendar_site, locked)).status == "locked", "the calendar stands still"
    async with calendar_site.factory() as session:
        row = await shorts_settings.settings_row(session)
        channel = await shorts_settings.channel_facts(session)
        assert shorts_settings.may_publish(row, channel, now) == (False, retired.SHORTS_DETAIL)
