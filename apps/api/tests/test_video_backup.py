"""The video backup: where each video goes in Drive, the owner's card, and the worker's reports.

The site must never read "backed up" for less than the settings ask: a report that lacks a file
the owner's language choice names is stored as partial, and a complete backup reads stale once
the owner asks for more.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.auth.service import current_user
from app.db import Base, get_session
from app.models import (
    AdminAuditLog,
    ProviderConfig,
    User,
    VideoProject,
    VideoReview,
    VideoToolToken,
)
from app.problems import AppError, app_error_handler
from app.video_automation.models import VideoDramaSeries
from app.video_backup import admin_api
from app.video_backup import admin_settings as settings
from app.video_backup import admin_status as status
from app.video_backup.drive_links import drive_links, needs_drive_ids
from app.video_backup.schemas import (
    DriveIdsIn,
    LockIn,
    ProbeAnswerIn,
    ReportIn,
    SettingsIn,
    VdriveReceiptIn,
)
from app.video_backup.target import (
    CURIO_THEME_CATEGORIES,
    SOTHATSWHY_CODE_CATEGORIES,
    PathInvalid,
    expected_parts,
    missing_files,
    normalise_path,
    remote_prefix,
    resolve_target,
)
from app.video_speech.admin_api import video_tool

MODELS = (
    User,
    VideoProject,
    VideoReview,
    ProviderConfig,
    AdminAuditLog,
    VideoToolToken,
    VideoDramaSeries,
)
HASH = "a" * 64
OTHER_HASH = "b" * 64


# --- paths --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "pasted",
    [
        "G:\\我的雲端硬碟\\AI\\備份\\",
        "G:\\My Drive\\AI\\備份",
        "g:/my drive/AI/備份/",
        "/AI/備份/",
        "AI/備份",
        "  AI//備份  ",
        "我的雲端硬碟/AI/備份",
    ],
)
def test_every_way_the_owner_pastes_the_folder_reads_as_one_drive_path(pasted: str) -> None:
    assert normalise_path(pasted) == "AI/備份"


@pytest.mark.parametrize(
    "pasted",
    [
        "",
        "   ",
        "G:\\",
        "G:\\我的雲端硬碟\\",
        "AI/../系統",
        "AI/./備份",
        "AI/備份?",
        "AI/ 備份",
        "AI/備份.",
    ],
)
def test_a_path_that_is_empty_climbs_out_or_cannot_sync_to_windows_is_refused(pasted: str) -> None:
    with pytest.raises(PathInvalid):
        normalise_path(pasted)


def test_the_remote_prefix_is_the_path_below_the_lock_and_nothing_outside_it() -> None:
    assert remote_prefix("AI/備份", "AI/備份") == ""
    assert remote_prefix("AI/備份/影片", "AI/備份") == "影片"
    assert remote_prefix("AI/備份二", "AI/備份") is None, "a sibling that shares the prefix"
    assert remote_prefix("AI", "AI/備份") is None
    assert remote_prefix("AI/備份", None) is None


# --- targets ------------------------------------------------------------------------------------


def project(slug: str, **fields: Any) -> VideoProject:
    values: dict[str, Any] = {
        "title": slug,
        "stage": "published",
        "checklist": [],
        "youtube_video_id": "abcdefghijk",
        "locales": {},
        "dub_retries": {},
        "dub_locales": [],
    }
    values.update(fields)
    return VideoProject(slug=slug, **values)


@pytest.mark.parametrize(
    ("video", "key", "folder", "tier"),
    [
        (
            project("curio-h01", category="explainer"),
            "curio",
            "AI劇/奇聞檔案局/H-歷史懸案/H01",
            "full",
        ),
        (
            project("curio-b01", category="explainer"),
            "curio",
            "AI劇/奇聞檔案局/W-商業與品牌奇聞/B01",
            "full",
        ),
        (
            project("curio-w02-michelin-guide-stars", category="explainer"),
            "curio",
            "AI劇/奇聞檔案局/W-商業與品牌奇聞/W02",
            "full",
        ),
        (
            project("curio-t74-wow-signal", category="explainer"),
            "curio",
            "AI劇/奇聞檔案局/U-外星太空與未知訊號/T74",
            "full",
        ),
        (
            project("sothatswhy-p07-fridge-door", episode_number=7, category="explainer"),
            "sothatswhy",
            "AI劇/原來如此事務所/物理化學與日常材料/P07",
            "full",
        ),
        (
            project("sothatswhy-g638-firefly", category="explainer"),
            "sothatswhy",
            "AI劇/原來如此事務所/生物動物與植物/G638",
            "full",
        ),
        (
            project(
                "ou-de-jianghu-ep-3",
                series_slug="ou-de-jianghu",
                episode_number=3,
                category="anime",
            ),
            "ou-de-jianghu",
            "偶的江湖/003-ou-de-jianghu-ep-3",
            "full",
        ),
        (
            project(
                "lab-short-1",
                format="shorts",
                shorts_line="lab",
                shorts_series="ai-lab",
                category="tutorial",
            ),
            "ai-lab",
            "Shorts/ai-lab/lab-short-1",
            "full",
        ),
        (project("cut-short-1", shorts_line="cut"), "cut", "Shorts/cut/cut-short-1", "full"),
        (project("ai-term-embedding"), "ai-terms", "AI 名詞十分鐘/ai-term-embedding", "full"),
        (project("story-costco", category="story"), "story", "品牌故事/story-costco", "full"),
        (
            project("phone-scanning", category="tutorial"),
            "tutorial",
            "tutorial/phone-scanning",
            "full",
        ),
        (project("jingwei", format="drama", category="drama"), "drama", "drama/jingwei", "full"),
        (
            project("zhong-tian-qu-qi-e033", category="drama"),
            "zhong-tian-qu-qi",
            "AI劇/種田娶妻打天下/第033集",
            "full",
        ),
        (
            project("zhong-tian-qu-qi-e001-005-v2", category="drama"),
            "zhong-tian-qu-qi",
            "AI劇/種田娶妻打天下/第001-005集",
            "full",
        ),
        (
            project("zhong-tian-qu-qi-e001-r2", category="drama"),
            "zhong-tian-qu-qi-r2",
            "AI劇/種田娶妻打天下（真人版）/第001集",
            "full",
        ),
        (
            project("tai-nainai-e004", category="drama"),
            "tai-nainai",
            "AI劇/恁祖媽今年18/第004集",
            "full",
        ),
        (
            project("curio-s01-short", shorts_line="cut", shorts_series="curio"),
            "curio",
            "Shorts/奇聞檔案局/curio-s01-short",
            "full",
        ),
        (project("nothing-said"), "other", "其他/nothing-said", "full"),
    ],
)
def test_each_video_is_filed_under_its_series_with_the_owners_default_tier(
    video: VideoProject, key: str, folder: str, tier: str
) -> None:
    target = resolve_target(video)
    assert (target.series_key, target.folder, target.tier) == (key, folder, tier)
    series_root = (
        "/".join(folder.split("/")[:2]) if folder.startswith("AI劇/") else folder.rsplit("/", 1)[0]
    )
    assert target.shared_folder == f"{series_root}/_共用"


def test_overrides_win_flat_explainer_folders_migrate_and_categorised_ones_survive_a_rename() -> (
    None
):
    video = project("curio-h02", category="explainer")
    named = resolve_target(video, tiers={"curio": "full"}, folder_names={"curio": "奇聞"})
    assert (named.folder, named.tier) == ("AI劇/奇聞/H-歷史懸案/H02", "full")
    video.backup = {"state": "done", "folder": "AI劇/奇聞檔案局/H02"}
    migrating = resolve_target(video)
    assert (migrating.folder, migrating.moved_from) == (
        "AI劇/奇聞檔案局/H-歷史懸案/H02",
        "AI劇/奇聞檔案局/H02",
    )
    video.backup = {"state": "done", "folder": "AI劇/奇聞檔案局/H-歷史懸案/H02"}
    kept = resolve_target(video, tiers={"curio": "off"}, folder_names={"curio": "奇聞"})
    assert (kept.folder, kept.tier, kept.moved_from) == (
        "AI劇/奇聞檔案局/H-歷史懸案/H02",
        "off",
        None,
    )
    stw = project(
        "sothatswhy-p07-fridge-door",
        episode_number=7,
        category="explainer",
        backup={"state": "done", "folder": "AI劇/原來如此事務所/第007集"},
    )
    stw_moved = resolve_target(stw)
    assert (stw_moved.folder, stw_moved.moved_from) == (
        "AI劇/原來如此事務所/物理化學與日常材料/P07",
        "AI劇/原來如此事務所/第007集",
    )


@pytest.mark.skipif(
    not (Path(__file__).resolve().parents[3] / "docs/videos/so-thats-why/pool/themes.json").exists()
    or not (
        Path(__file__).resolve().parents[3] / "docs/videos/history-curiosity/pool/themes.json"
    ).exists(),
    reason=(
        "the topic pools live on Google Drive (題庫-<系列>-latest); "
        "copy them into docs/videos/<series>/pool to run this"
    ),
)
def test_every_committed_pool_theme_is_registered_in_target_category_tables() -> None:
    repo = Path(__file__).resolve().parents[3]
    curio_themes = json.loads(
        (repo / "docs/videos/history-curiosity/pool/themes.json").read_text(encoding="utf-8")
    )["episodes"]
    for theme in curio_themes:
        assert CURIO_THEME_CATEGORIES.get(theme["id"]) == theme["category"], theme["id"]
    stw_themes = json.loads(
        (repo / "docs/videos/so-thats-why/pool/themes.json").read_text(encoding="utf-8")
    )["episodes"]
    for theme in stw_themes:
        assert SOTHATSWHY_CODE_CATEGORIES.get(theme["id"]) == theme["category"], theme["id"]


def test_a_backup_filed_before_ai_drama_moves_there_once_and_a_later_rename_sticks() -> None:
    video = project("zhong-tian-qu-qi-e031", category="drama")
    for earlier in ("drama/zhong-tian-qu-qi-e031", "drama/zhong-tian-qu-qi/zhong-tian-qu-qi-e031"):
        video.backup = {"state": "done", "folder": earlier}
        moving = resolve_target(video)
        assert (moving.folder, moving.moved_from, moving.shared_folder) == (
            "AI劇/種田娶妻打天下/第031集",
            earlier,
            "AI劇/種田娶妻打天下/_共用",
        )
    video.backup = {"state": "done", "folder": moving.folder}
    assert resolve_target(video).moved_from is None, "once moved, the stored folder is the new one"
    # A tier set for the whole category holds for each drama until the drama has its own.
    assert resolve_target(video, tiers={"drama": "off"}).tier == "off"
    own = {"drama": "off", "zhong-tian-qu-qi": "basic"}
    assert resolve_target(video, tiers=own).tier == "basic"
    # The live-action remake falls back to the category's tier too.
    remake = project("zhong-tian-qu-qi-e002-r2", category="drama")
    assert resolve_target(remake, tiers={"drama": "basic"}).tier == "basic"
    # Renaming the drama later does not split its episodes: one under AI劇/ stays.
    kept = resolve_target(video, folder_names={"zhong-tian-qu-qi": "種田"})
    assert (kept.folder, kept.moved_from) == ("AI劇/種田娶妻打天下/第031集", None)


def test_an_older_version_goes_under_old_versions_and_the_latest_holds_the_folder() -> None:
    older = project("curio-h03")
    assert (
        resolve_target(older, superseded=True).folder
        == "AI劇/奇聞檔案局/H-歷史懸案/H03/_舊版/curio-h03"
    )
    # Backed up before 2026-11-10 under its own slug: moved straight into _舊版.
    older.backup = {"state": "done", "folder": "奇聞檔案局/curio-h03"}
    moving = resolve_target(older, superseded=True)
    assert (moving.folder, moving.moved_from) == (
        "AI劇/奇聞檔案局/H-歷史懸案/H03/_舊版/curio-h03",
        "奇聞檔案局/curio-h03",
    )
    # Already in the episode folder (flat or categorised) when the later version came: the later
    # copy put its files under _舊版/<時間>/, so nothing moves and its next backup goes under _舊版.
    for ep_folder in ("AI劇/奇聞檔案局/H03", "AI劇/奇聞檔案局/H-歷史懸案/H03"):
        older.backup = {"state": "done", "folder": ep_folder}
        stays = resolve_target(older, superseded=True)
        assert (stays.folder, stays.moved_from) == (
            "AI劇/奇聞檔案局/H-歷史懸案/H03/_舊版/curio-h03",
            None,
        )
    later = project("curio-h03-v2", backup={"state": "done", "folder": "奇聞檔案局/curio-h03-v2"})
    assert (resolve_target(later).folder, resolve_target(later).moved_from) == (
        "AI劇/奇聞檔案局/H-歷史懸案/H03",
        "奇聞檔案局/curio-h03-v2",
    )
    assert status.superseded_among([older, later, project("curio-h04")]) == {"curio-h03"}


def test_the_chosen_languages_name_the_files_a_backup_must_hold() -> None:
    video = project(
        "curio-h03",
        locales={"en": {"metadata": True, "captions": True, "dub": True}, "ja": {"captions": True}},
    )
    expected = expected_parts(video)
    assert expected == {
        "required": ["final.mp4", "metadata.json"],
        "descriptions": ["en"],
        "captions": ["en", "ja"],
        "dubs": ["en"],
    }
    assert missing_files(None, expected) == [
        "final.mp4",
        "metadata.json",
        "descriptions/en.txt",
        "captions/en.srt",
        "captions/ja.srt",
        "dubs/en",
    ]
    contents = {
        "final": True,
        "metadata": True,
        "descriptions": ["en"],
        "captions": ["en"],
        "dubs": [],
        "skipped": {"captions": ["ja"], "dubs": ["en"]},
    }
    assert missing_files(contents, expected) == [], "a part the package skipped with a reason"
    assert missing_files({**contents, "skipped": {}}, expected) == ["captions/ja.srt", "dubs/en"]


def test_a_short_needs_only_its_final_cut_since_its_package_has_no_metadata_json() -> None:
    short = project("lab-short-2", format="shorts", shorts_line="lab")
    expected = expected_parts(short)
    assert expected["required"] == ["final.mp4"]
    assert missing_files({"final": True}, expected) == []
    assert missing_files({}, expected) == ["final.mp4"]


# --- the database --------------------------------------------------------------------------------


@dataclass
class Site:
    factory: async_sessionmaker[AsyncSession]
    owner: User
    token: VideoToolToken

    async def add(self, video: VideoProject) -> None:
        async with self.factory() as session:
            session.add(video)
            await session.commit()

    async def video(self, slug: str) -> VideoProject:
        async with self.factory() as session:
            found = await session.scalar(select(VideoProject).where(VideoProject.slug == slug))
            assert found is not None
            return found

    async def audits(self, action: str) -> list[AdminAuditLog]:
        async with self.factory() as session:
            rows = await session.scalars(
                select(AdminAuditLog).where(AdminAuditLog.action == action)
            )
            return list(rows.all())

    async def confirm(
        self,
        slug: str,
        status: str = "approved",
        payload: dict[str, Any] | None = None,
        gate: str = "publish",
    ) -> str:
        """The owner's upload confirmation of a video not on YouTube yet, and its languages
        decided: ready to upload (docs/videos/LANGUAGES.md §上架流程)."""
        async with self.factory() as session:
            video = await session.scalar(select(VideoProject).where(VideoProject.slug == slug))
            assert video is not None
            video.locales_decided_at = datetime.now(UTC)
            review = VideoReview(
                id=uuid4(),
                project_id=video.id,
                gate=gate,
                # A new cut, a new confirmation: its own content hash.
                content_sha256=uuid4().hex * 2,
                summary="上架確認",
                payload=payload or {},
                status=status,
                decided_at=datetime.now(UTC),
            )
            session.add(review)
            await session.commit()
            return str(review.id)

    async def supersede(self, slug: str) -> None:
        """A renewed final cut: the upload confirmation is superseded (renew_final)."""
        async with self.factory() as session:
            video = await session.scalar(select(VideoProject).where(VideoProject.slug == slug))
            assert video is not None
            for review in await session.scalars(
                select(VideoReview).where(VideoReview.project_id == video.id)
            ):
                review.status = "superseded"
            await session.commit()


@pytest.fixture
async def site() -> AsyncIterator[Site]:
    engine = create_async_engine("sqlite+aiosqlite://")

    # SQLite drops timezone offsets; PostgreSQL hands back aware datetimes.
    def restore_utc(target: Any, _context: Any, *_more: Any) -> None:
        for column in target.__table__.columns:
            value = getattr(target, column.name)
            if isinstance(value, datetime) and value.tzinfo is None:
                setattr(target, column.name, value.replace(tzinfo=UTC))

    for model in MODELS:
        event.listen(model, "load", restore_utc)
    async with engine.begin() as db:
        await db.run_sync(
            lambda sync_db: Base.metadata.create_all(
                sync_db, tables=[model.__table__ for model in MODELS]
            )
        )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    owner = User(id=uuid4(), email="owner@example.test", password_hash="unused", auth_version=1)
    owner._admin_roles_cache = frozenset({"owner"})  # type: ignore[attr-defined]
    token = VideoToolToken(
        id=uuid4(),
        name="worker",
        token_hash="c" * 64,
        token_prefix="mkv_test",
        created_by_user_id=owner.id,
    )
    async with factory() as session:
        session.add(User(id=owner.id, email=owner.email, password_hash="unused"))
        session.add(token)
        await session.commit()
    yield Site(factory, owner, token)
    for model in MODELS:
        event.remove(model, "load", restore_utc)
    await engine.dispose()


async def save(site: Site, **fields: Any) -> Any:
    async with site.factory() as session:
        current = await settings.view(session)
        return await settings.save(
            session, site.owner, SettingsIn(expected_updated_at=current.updated_at, **fields)
        )


async def lock(site: Site, path: str | None = "AI/備份", problem: str | None = None) -> Any:
    async with site.factory() as session:
        return await settings.record_lock(session, LockIn(lock_path=path, problem=problem))


async def report(site: Site, slug: str, **fields: Any) -> Any:
    async with site.factory() as session:
        return await status.report(session, site.token, slug, ReportIn(**fields))


def done(folder: str, **contents: Any) -> dict[str, Any]:
    return {
        "state": "done",
        "folder": folder,
        "tier": "full",
        "bytes": 1000,
        "files": 4,
        "files_hash": HASH,
        "contents": {"final": True, "metadata": True, "thumbnail": True, **contents},
    }


# --- settings -----------------------------------------------------------------------------------


async def test_the_card_starts_off_at_the_owners_folder_and_saves_a_pasted_pc_path(
    site: Site,
) -> None:
    async with site.factory() as session:
        first = await settings.view(session)
    assert (first.enabled, first.path, first.updated_at) == (False, "AI/備份", None)
    assert first.problem == "備份尚未開啟"
    saved = await save(site, enabled=True, path="G:\\我的雲端硬碟\\AI\\備份\\影片\\")
    assert (saved.enabled, saved.path) == (True, "AI/備份/影片")
    assert saved.problem is not None and "VIDEO_BACKUP_LOCK_PATH" in saved.problem
    [audit] = await site.audits("video_backup_settings_updated")
    assert audit.metadata_json["path"] == "AI/備份/影片" and audit.actor_user_id == site.owner.id
    assert (await lock(site)).problem is None, "inside the lock, the worker may copy"


async def test_a_stale_save_conflicts_but_a_worker_round_never_does(site: Site) -> None:
    saved = await save(site, enabled=True)
    await lock(site)
    async with site.factory() as session:
        await settings.request_test(session, site.owner)
    async with site.factory() as session:
        again = await settings.save(
            session,
            site.owner,
            SettingsIn(expected_updated_at=saved.updated_at, tiers={"curio": "full"}),
        )
    assert again.tiers == {"curio": "full"}
    async with site.factory() as session:
        with pytest.raises(AppError) as conflict:
            await settings.save(
                session, site.owner, SettingsIn(expected_updated_at=saved.updated_at, enabled=False)
            )
    assert conflict.value.code == "video_backup_settings_conflict"


async def test_a_path_outside_the_hosts_lock_is_refused_with_how_to_change_it(site: Site) -> None:
    await lock(site, "G:\\我的雲端硬碟\\AI\\備份")
    with pytest.raises(AppError) as outside:
        await save(site, path="AI/別的")
    assert outside.value.code == "video_backup_path_outside_lock"
    assert "rclone-videos.conf" in outside.value.detail
    with pytest.raises(AppError) as invalid:
        await save(site, path="AI/../備份")
    assert invalid.value.code == "video_backup_path_invalid"
    with pytest.raises(AppError) as name:
        await save(site, folder_names={"curio": "奇聞:檔案"})
    assert name.value.code == "video_backup_folder_name_invalid"


async def test_a_host_without_the_rclone_file_says_so_and_the_worker_gets_no_prefix(
    site: Site,
) -> None:
    await save(site, enabled=True)
    view = await lock(site, None)
    assert view.problem is not None and "rclone-videos.conf" in view.problem
    async with site.factory() as session:
        config = await status.worker_config(session)
    assert (config.remote_prefix, config.problem) == (None, view.problem)
    await lock(site, "AI/備份")
    async with site.factory() as session:
        config = await status.worker_config(session)
    assert (config.remote_prefix, config.problem) == ("", None)


async def test_one_test_request_at_a_time_and_only_its_own_answer_closes_it(site: Site) -> None:
    async with site.factory() as session:
        first = await settings.request_test(session, site.owner)
    async with site.factory() as session:
        second = await settings.request_test(session, site.owner)
    assert first.test.pending_id is not None and second.test.pending_id == first.test.pending_id
    async with site.factory() as session:
        assert (await status.worker_config(session)).test is not None
    answer = ProbeAnswerIn(ok=True, message="寫入並刪除 _probe 成功", free_bytes=10, total_bytes=20)
    async with site.factory() as session:
        with pytest.raises(AppError) as unknown:
            await settings.answer_test(session, uuid4(), answer)
    assert unknown.value.status == 404
    async with site.factory() as session:
        answered = await settings.answer_test(session, first.test.pending_id, answer)
    assert (answered.test.pending_id, answered.test.status) == (None, "success")
    assert (answered.space.free_bytes, answered.space.total_bytes) == (10, 20)
    assert len(await site.audits("video_backup_test_requested")) == 1


# --- reports ------------------------------------------------------------------------------------


async def test_a_complete_report_is_done_and_one_missing_a_chosen_dub_is_partial(
    site: Site,
) -> None:
    await site.add(project("curio-h01", locales={"en": {"metadata": True, "dub": True}}))
    folder = "AI劇/奇聞檔案局/H-歷史懸案/H01"
    short = await report(site, "curio-h01", **done(folder, descriptions=["en"], captions=["en"]))
    assert (short.state, short.complete) == ("partial", False)
    assert short.missing == ["dubs/en"] and short.error and "dubs/en" in short.error
    full = await report(
        site, "curio-h01", **done(folder, descriptions=["en"], captions=["en"], dubs=["en"])
    )
    assert (full.state, full.complete, full.missing, full.error) == ("done", True, [], None)
    assert full.at is not None and full.checked_at is not None
    stored = (await site.video("curio-h01")).backup
    assert (
        stored is not None and stored["files_hash"] == HASH and stored["contents"]["dubs"] == ["en"]
    )


async def test_the_worker_files_the_drive_ids_of_a_backed_up_folder_and_the_admin_links_them(
    site: Site,
) -> None:
    """Owner, 2026-11-18: open a video's Drive folder and its final cut from the admin
    (app/video_backup/drive_links.py)."""
    await site.add(project("curio-h01"))
    folder = "AI劇/奇聞檔案局/H-歷史懸案/H01"

    async def ids(**fields: Any) -> Any:
        async with site.factory() as session:
            return await status.record_drive_ids(session, "curio-h01", DriveIdsIn(**fields))

    async def config_row() -> Any:
        async with site.factory() as session:
            config = await status.worker_config(session)
        return next(video for video in config.videos if video.slug == "curio-h01")

    assert (await config_row()).needs_drive_ids is False, "nothing in Drive to link yet"
    with pytest.raises(AppError) as early:
        await ids(folder=folder, folder_id="F" * 20)
    assert early.value.code == "video_backup_not_done"

    await report(site, "curio-h01", **done(folder))
    assert (await config_row()).needs_drive_ids is True
    with pytest.raises(AppError) as elsewhere:
        await ids(folder="AI劇/奇聞檔案局/H01", folder_id="F" * 20)
    assert elsewhere.value.code == "video_backup_folder_changed"

    view = await ids(folder=folder, folder_id="1AbC_dEf-" + "x" * 20, final_file_id="9" * 25)
    assert view.drive_folder_url == f"https://drive.google.com/drive/folders/1AbC_dEf-{'x' * 20}"
    assert view.drive_final_url == f"https://drive.google.com/file/d/{'9' * 25}/view"
    assert (await config_row()).needs_drive_ids is False
    # A later done report keeps the ids; the catalog row links them too.
    await report(site, "curio-h01", **done(folder))
    async with site.factory() as session:
        again = await status.video_status(session, "curio-h01")
    assert again.drive_folder_url == view.drive_folder_url
    stored = await site.video("curio-h01")
    assert drive_links(stored.backup, folder) == (view.drive_folder_url, view.drive_final_url)
    # A folder with no final.mp4 links the folder alone.
    no_cut = await ids(folder=folder, folder_id="G" * 20)
    assert no_cut.drive_final_url is None and no_cut.drive_folder_url

    # The ids belong to the folder they were read for: once the video is filed elsewhere they
    # are not offered, and the worker is asked for the new folder's.
    assert drive_links(stored.backup, "AI劇/奇聞檔案局/H-歷史懸案/H02") == (None, None)
    moved = {**(stored.backup or {}), "drive": {"folder": "x", "folder_id": "G" * 20}}
    assert needs_drive_ids(moved, folder)


async def test_the_drive_index_lists_every_video_by_series_in_episode_order_with_its_links(
    site: Site,
) -> None:
    """docs/videos/BACKUP.md §每日總表: what the worker writes into <path>/_總表/ every day."""
    await save(site, enabled=True, folder_names={"tai-nainai": "祖媽"})
    await site.add(project("curio-h10", title="H10 題"))
    await site.add(project("curio-h02", title="H02 題"))
    await site.add(project("sothatswhy-p17-gecko-feet", title="壁虎"))
    await site.add(project("tai-nainai-e002", category="drama", youtube_video_id=None))
    await site.add(project("tai-nainai-e001", category="drama"))
    await site.add(
        project("curio-h02-short", shorts_line="cut", shorts_series="curio", category="explainer")
    )
    await site.add(project("gone-early", youtube_video_id=None, dropped_at=datetime.now(UTC)))
    await report(site, "curio-h02", **done("AI劇/奇聞檔案局/H-歷史懸案/H02"))
    async with site.factory() as session:
        await status.record_drive_ids(
            session,
            "curio-h02",
            DriveIdsIn(folder="AI劇/奇聞檔案局/H-歷史懸案/H02", folder_id="F" * 20),
        )
        index = await status.drive_index(session)
    assert index.path == "AI/備份"
    names = [group.name for group in index.groups]
    assert names[-1] == "Shorts", "Shorts last, in a group of their own"
    groups = {group.key: group for group in index.groups}
    assert set(groups) == {"curio", "sothatswhy", "tai-nainai", "Shorts"}
    assert groups["tai-nainai"].name == "祖媽", "the owner's folder name names the sheet"
    curio = groups["curio"].rows
    assert [(row.code, row.topic) for row in curio] == [
        ("H02", "H-歷史懸案"),
        ("H10", "H-歷史懸案"),
    ], "H02 before H10"
    first = curio[0]
    assert first.backup_state == "done" and first.bytes == 1000
    assert first.drive_folder_url == f"https://drive.google.com/drive/folders/{'F' * 20}"
    assert first.youtube_url == "https://www.youtube.com/watch?v=abcdefghijk"
    assert first.state == "published" and first.folder == "AI劇/奇聞檔案局/H-歷史懸案/H02"
    assert curio[1].drive_folder_url is None and curio[1].backup_state == "not_queued"
    dramas = groups["tai-nainai"].rows
    assert [(row.code, row.state) for row in dramas] == [
        ("第001集", "published"),
        ("第002集", "working"),
    ]
    assert dramas[1].youtube_url is None
    assert [row.slug for row in groups["Shorts"].rows] == ["curio-h02-short"]
    assert all(row.slug != "gone-early" for group in index.groups for row in group.rows), (
        "a video dropped before it reached Drive is not listed"
    )


@pytest.mark.parametrize("bad", ["short", "has space in it here", "x" * 201, "a/b/c/d/e/f/g/h"])
def test_a_drive_id_is_letters_digits_dash_and_underscore(bad: str) -> None:
    with pytest.raises(ValidationError):
        DriveIdsIn(folder="AI劇/x", folder_id=bad)
    with pytest.raises(ValidationError):
        DriveIdsIn(folder="AI劇/x", folder_id="F" * 20, extra="no")  # type: ignore[call-arg]


async def test_a_done_backup_reads_stale_once_the_owner_chooses_another_language(
    site: Site,
) -> None:
    await site.add(project("curio-h04"))
    await report(site, "curio-h04", **done("AI劇/奇聞檔案局/H-歷史懸案/H04"))
    async with site.factory() as session:
        video = await session.scalar(select(VideoProject).where(VideoProject.slug == "curio-h04"))
        assert video is not None
        video.locales = {"ja": {"captions": True}}
        await session.commit()
    async with site.factory() as session:
        view = await status.video_status(session, "curio-h04")
    assert (view.state, view.complete, view.missing) == ("stale", False, ["captions/ja.srt"])


async def test_a_fuller_tier_than_the_one_copied_reads_stale(site: Site) -> None:
    await site.add(project("curio-h05"))
    await save(site, tiers={"curio": "basic"})
    await report(site, "curio-h05", **{**done("AI劇/奇聞檔案局/H-歷史懸案/H05"), "tier": "basic"})
    await save(site, tiers={"curio": "full"})
    async with site.factory() as session:
        view = await status.video_status(session, "curio-h05")
    assert (view.state, view.tier, view.copied_tier) == ("stale", "full", "basic")


async def test_reports_the_site_cannot_trust_are_refused(site: Site) -> None:
    await site.add(project("curio-h06"))
    await site.add(project("not-uploaded", youtube_video_id=None))
    cases = [
        ("not-uploaded", done("其他/not-uploaded"), "video_backup_not_ready"),
        ("curio-h06", done("AI劇/奇聞/H-歷史懸案/H06"), "video_backup_folder_changed"),
        (
            "curio-h06",
            {**done("AI劇/奇聞檔案局/H-歷史懸案/H06"), "files_hash": None},
            "video_backup_report_incomplete",
        ),
        (
            "curio-h06",
            {**done("AI劇/奇聞檔案局/H-歷史懸案/H06"), "contents": None},
            "video_backup_report_incomplete",
        ),
        ("curio-h06", done("AI劇/奇聞檔案局/../H06"), "video_backup_folder_invalid"),
    ]
    for slug, fields, code in cases:
        with pytest.raises(AppError) as refused:
            await report(site, slug, **fields)
        assert refused.value.code == code, fields
    await save(site, tiers={"curio": "off"})
    with pytest.raises(AppError) as off:
        await report(site, "curio-h06", **done("AI劇/奇聞檔案局/H-歷史懸案/H06"))
    assert off.value.code == "video_backup_tier_off"


async def test_the_first_folder_sticks_after_the_series_is_renamed(site: Site) -> None:
    await site.add(project("curio-h07"))
    await report(
        site, "curio-h07", state="pending", folder="AI劇/奇聞檔案局/H-歷史懸案/H07", tier="full"
    )
    await save(site, folder_names={"curio": "奇聞"})
    kept = await report(site, "curio-h07", **done("AI劇/奇聞檔案局/H-歷史懸案/H07"))
    assert (kept.folder, kept.state) == ("AI劇/奇聞檔案局/H-歷史懸案/H07", "done")


async def test_failures_are_audited_once_and_quota_blocks_record_the_free_space(
    site: Site,
) -> None:
    await site.add(project("curio-h08"))
    folder = "AI劇/奇聞檔案局/H-歷史懸案/H08"
    for attempts in (3, 4):
        failed = await report(
            site,
            "curio-h08",
            state="failed",
            folder=folder,
            tier="full",
            attempts=attempts,
            error="rclone check: 2 differences",
        )
    assert (failed.state, failed.attempts) == ("failed", 4)
    [audit] = await site.audits("video_backup_failed")
    assert audit.target == "video_backup:curio-h08" and audit.actor_user_id == site.owner.id
    blocked = await report(
        site,
        "curio-h08",
        state="blocked_quota",
        folder=folder,
        tier="full",
        error="剩 1 GB，這次要 3 GB",
        free_bytes=1,
        total_bytes=15,
    )
    assert blocked.state == "blocked_quota"
    async with site.factory() as session:
        assert (await settings.view(session)).space.free_bytes == 1


async def test_the_summary_says_all_backed_up_only_when_every_uploaded_video_is_done(
    site: Site,
) -> None:
    await save(site, enabled=True)
    await site.add(project("curio-a"))
    await site.add(project("curio-b"))
    await site.add(project("draft-only", youtube_video_id=None))
    await site.add(project("dropped", youtube_video_id=None, dropped_at=datetime.now(UTC)))
    await site.confirm("dropped")
    await report(site, "curio-a", **done("AI劇/奇聞檔案局/curio-a"))
    async with site.factory() as session:
        summary = await status.status(session)
    assert (summary.uploaded, summary.all_backed_up) == (2, False)
    assert summary.counts["done"] == 1 and summary.counts["not_queued"] == 1
    assert [video.slug for video in summary.videos] == ["curio-b"]
    await report(site, "curio-b", state="pending", folder="AI劇/奇聞檔案局/curio-b", tier="full")
    async with site.factory() as session:
        video = await session.scalar(select(VideoProject).where(VideoProject.slug == "curio-b"))
        assert video is not None and video.backup is not None
        video.backup = {
            **video.backup,
            "queued_at": (datetime.now(UTC) - timedelta(hours=30)).isoformat(),
        }
        await session.commit()
    async with site.factory() as session:
        late = await status.status(session)
    assert late.videos[0].overdue and late.counts["pending"] == 1
    await report(site, "curio-b", **done("AI劇/奇聞檔案局/curio-b"))
    async with site.factory() as session:
        finished = await status.status(session)
        everything = await status.status(session, everything=True)
    assert finished.all_backed_up and finished.videos == []
    assert [video.slug for video in everything.videos] == ["curio-a", "curio-b"]
    await site.add(project("curio-ready", youtube_video_id=None))
    await site.confirm("curio-ready")
    async with site.factory() as session:
        waiting = await status.status(session)
    assert (waiting.uploaded, waiting.all_backed_up) == (3, False), "ready counts as uploaded"
    assert [video.slug for video in waiting.videos] == ["curio-ready"]


async def test_the_worker_config_lists_every_uploaded_video_with_its_target(site: Site) -> None:
    await save(site, enabled=True)
    await lock(site)
    await site.add(project("curio-h09", locales={"ko": {"captions": True}}))
    await site.add(project("draft", youtube_video_id=None))
    async with site.factory() as session:
        config = await status.worker_config(session)
    [video] = config.videos
    assert (video.slug, video.folder, video.tier) == (
        "curio-h09",
        "AI劇/奇聞檔案局/H-歷史懸案/H09",
        "full",
    )
    assert video.expected.captions == ["ko"] and video.backup is None


async def test_the_worker_moves_a_flat_drama_backup_and_its_report_stores_the_new_folder(
    site: Site,
) -> None:
    await save(site, enabled=True)
    await lock(site)
    await site.add(
        project(
            "zhong-tian-qu-qi-e034",
            category="drama",
            backup={"state": "done", "folder": "drama/zhong-tian-qu-qi-e034"},
        )
    )
    await site.add(
        project(
            "sothatswhy-p07-fridge-door",
            episode_number=7,
            category="explainer",
            backup={"state": "done", "folder": "AI劇/原來如此事務所/第007集"},
        )
    )
    async with site.factory() as session:
        videos = {v.slug: v for v in (await status.worker_config(session)).videos}
    video = videos["zhong-tian-qu-qi-e034"]
    assert (video.folder, video.moved_from) == (
        "AI劇/種田娶妻打天下/第034集",
        "drama/zhong-tian-qu-qi-e034",
    )
    stw = videos["sothatswhy-p07-fridge-door"]
    assert (stw.folder, stw.moved_from) == (
        "AI劇/原來如此事務所/物理化學與日常材料/P07",
        "AI劇/原來如此事務所/第007集",
    )
    await report(site, "zhong-tian-qu-qi-e034", state="pending", folder=video.folder, tier="full")
    await report(
        site, "sothatswhy-p07-fridge-door", state="pending", folder=stw.folder, tier="full"
    )
    async with site.factory() as session:
        moved_map = {v.slug: v for v in (await status.worker_config(session)).videos}
    moved_drama = moved_map["zhong-tian-qu-qi-e034"]
    moved_stw = moved_map["sothatswhy-p07-fridge-door"]
    assert (moved_drama.folder, moved_drama.moved_from) == (video.folder, None)
    assert (moved_stw.folder, moved_stw.moved_from) == (stw.folder, None)


async def test_the_site_files_an_episodes_older_version_under_old_versions_everywhere_alike(
    site: Site,
) -> None:
    await save(site, enabled=True)
    await lock(site)
    await site.add(project("curio-h13"))
    await site.add(project("curio-h13-v2", youtube_video_id=None))
    async with site.factory() as session:
        alone = {video.slug: video.folder for video in (await status.worker_config(session)).videos}
    # The later version is not ready yet: the published one keeps the episode folder.
    assert alone == {"curio-h13": "AI劇/奇聞檔案局/H-歷史懸案/H13"}
    await site.confirm("curio-h13-v2")
    async with site.factory() as session:
        both = {video.slug: video.folder for video in (await status.worker_config(session)).videos}
        one = await status.video_status(session, "curio-h13")
    assert both == {
        "curio-h13": "AI劇/奇聞檔案局/H-歷史懸案/H13/_舊版/curio-h13",
        "curio-h13-v2": "AI劇/奇聞檔案局/H-歷史懸案/H13",
    }
    assert one.folder == both["curio-h13"], "one video's view agrees with the worker's list"
    kept = await report(site, "curio-h13", **done(both["curio-h13"]))
    assert kept.folder == both["curio-h13"]


async def test_a_video_ready_to_upload_is_backed_up_before_youtube_and_again_after_a_revision(
    site: Site,
) -> None:
    await save(site, enabled=True)
    await lock(site)
    await site.add(project("curio-h10", youtube_video_id=None))
    await site.add(project("curio-h11", youtube_video_id=None, locales={"ja": {"dub": True}}))
    await site.add(project("lab-short-2", youtube_video_id=None, shorts_line="lab"))
    await site.add(project("curio-h12", youtube_video_id=None))
    for slug in ("curio-h10", "curio-h11", "lab-short-2"):
        await site.confirm(slug)
    await site.confirm("curio-h12", status="pending")

    async def listed() -> list[tuple[str, str | None]]:
        async with site.factory() as session:
            config = await status.worker_config(session)
        return [(video.slug, video.youtube_video_id) for video in config.videos]

    # curio-h11's Japanese dub is still being made; curio-h12 waits for its confirmation.
    assert await listed() == [("curio-h10", None), ("lab-short-2", None)]
    view = await report(site, "curio-h10", **done("AI劇/奇聞檔案局/H-歷史懸案/H10"))
    assert view.state == "done" and view.youtube_video_id is None
    await site.supersede("curio-h10")
    assert await listed() == [("lab-short-2", None)], "a revision waits until it is ready again"
    with pytest.raises(AppError) as refused:
        await report(site, "curio-h10", **done("AI劇/奇聞檔案局/H-歷史懸案/H10"))
    assert refused.value.code == "video_backup_not_ready"
    await site.confirm("curio-h10")
    assert await listed() == [("curio-h10", None), ("lab-short-2", None)]


async def test_an_imported_video_names_its_approved_package_for_the_worker_to_fetch(
    site: Site,
) -> None:
    """`import --publish` from a cloud session leaves video_work empty: the worker is told which
    approved package to fetch from the review store (clips included) before the backup."""
    await save(site, enabled=True)
    await lock(site)
    await site.add(project("zhong-tian-qu-qi-e033", youtube_video_id=None))
    await site.add(project("curio-h13", youtube_video_id=None))
    await site.add(project("drama-short-9", youtube_video_id=None, shorts_line="drama"))
    await site.add(project("lab-short-9", youtube_video_id=None, shorts_line="lab"))
    imported = {"imported": True, "hand_pushed": True}
    await site.confirm("zhong-tian-qu-qi-e033", payload=imported)
    await site.confirm("curio-h13")
    await site.confirm("drama-short-9", payload={"hand_pushed": True})
    await site.confirm("lab-short-9")

    async def packages() -> dict[str, Any]:
        async with site.factory() as session:
            config = await status.worker_config(session)
        return {video.slug: video.review_package for video in config.videos}

    listed = await packages()
    assert listed["curio-h13"] is None, "the worker's own package is in video_work already"
    assert listed["lab-short-9"] is None, "the worker's own Short is in video_work already"
    assert listed["drama-short-9"] is not None, "a Short sent by hand is fetched like an import"
    package = listed["zhong-tian-qu-qi-e033"]
    assert package is not None
    async with site.factory() as session:
        review = await session.scalar(
            select(VideoReview).where(VideoReview.id == UUID(package.review_id))
        )
    assert review is not None and review.content_sha256 == package.content_sha256
    # A renewed cut and a new approved package: the newer one is named.
    await site.supersede("zhong-tian-qu-qi-e033")
    newer = await site.confirm("zhong-tian-qu-qi-e033", payload=imported)
    renewed = (await packages())["zhong-tian-qu-qi-e033"]
    assert renewed is not None and renewed.review_id == newer
    assert renewed.languages_review_id is None, "no language batch yet"


async def test_a_video_vdrive_already_pushed_is_not_fetched_or_copied_again(
    site: Site,
) -> None:
    """奇聞檔案局 and 原來如此事務所 are made locally since 2026-12 and pushed to Drive by
    `vdrive push-episode` (SHA-256 checked); `import --drive-path` records where, and the
    worker skips the video instead of fetching its package and copying it a second time."""
    await save(site, enabled=True)
    await lock(site)
    await site.add(project("curio-h14", youtube_video_id=None))
    await site.confirm("curio-h14", payload={"imported": True, "hand_pushed": True})

    async def row() -> Any:
        async with site.factory() as session:
            config = await status.worker_config(session)
        return next(video for video in config.videos if video.slug == "curio-h14")

    before = await row()
    assert before.review_package is not None and before.vdrive is None
    sums = "a" * 64
    async with site.factory() as session:
        view = await status.record_vdrive_receipt(
            session,
            site.token,
            "curio-h14",
            VdriveReceiptIn(
                path=r"G:\我的雲端硬碟\AI\備份\AI劇\奇聞檔案局\H\H14\製作檔\curio-h14",
                sums_sha256=sums,
                files=37,
            ),
        )
    assert view.state == "done" and view.complete
    assert view.vdrive_path == "AI/備份/AI劇/奇聞檔案局/H/H14/製作檔/curio-h14"
    after = await row()
    assert after.review_package is None, "nothing to fetch: Drive has it"
    assert after.needs_drive_ids is False
    assert after.vdrive is not None and after.vdrive["sums_sha256"] == sums
    assert after.vdrive["files"] == 37
    (audit,) = await site.audits("video_backup_vdrive_recorded")
    assert audit.target == "video_backup:curio-h14"

    # A renewed cut, or a language batch or package sent afterwards, is not in that Drive folder:
    # the receipt no longer counts and the worker backs the video up as before.
    await site.supersede("curio-h14")
    await site.confirm("curio-h14", payload={"imported": True, "hand_pushed": True})
    renewed = await row()
    assert renewed.vdrive is None
    assert renewed.review_package is not None, "the new package is fetched and backed up"
    async with site.factory() as session:
        stale = await status.video_status(session, "curio-h14")
    assert stale.state != "done" and stale.vdrive_path is None
    # The same receipt sent again for the pushed folder binds it to the new reviews.
    async with site.factory() as session:
        await status.record_vdrive_receipt(
            session, site.token, "curio-h14", VdriveReceiptIn(path="AI劇/奇聞檔案局/H14")
        )
    again = await row()
    assert again.vdrive is not None and again.review_package is None
    # A language batch added later voids it the same way.
    await site.confirm("curio-h14", gate="languages", payload={"imported": True})
    assert (await row()).vdrive is None
    with pytest.raises(AppError) as unknown:
        async with site.factory() as session:
            await status.record_vdrive_receipt(
                session, site.token, "curio-h99", VdriveReceiptIn(path="AI劇/x")
            )
    assert unknown.value.code == "video_backup_video_not_found"
    with pytest.raises(AppError) as climbing:
        async with site.factory() as session:
            await status.record_vdrive_receipt(
                session, site.token, "curio-h14", VdriveReceiptIn(path="AI劇/../x")
            )
    assert climbing.value.code == "video_backup_folder_invalid"


async def test_a_video_pushed_by_hand_names_its_package_and_its_newest_language_batch(
    site: Site,
) -> None:
    """`review-push` from a cloud session (owner, 2026-11-03): its files are only in the review
    store until the worker fetches them, the language batch approved after the upload
    confirmation included, so the host holds the whole video before it goes up."""
    await save(site, enabled=True)
    await lock(site)
    await site.add(project("curio-b01", youtube_video_id=None))
    await site.add(project("curio-h14", youtube_video_id=None))
    publish = await site.confirm("curio-b01", payload={"hand_pushed": True})
    await site.confirm("curio-h14")
    await site.confirm("curio-h14", gate="languages")

    async def packages() -> dict[str, Any]:
        async with site.factory() as session:
            config = await status.worker_config(session)
        return {video.slug: video.review_package for video in config.videos}

    listed = await packages()
    assert listed["curio-h14"] is None, "the worker's own batches are in video_work already"
    package = listed["curio-b01"]
    assert package is not None and package.review_id == publish
    assert (package.languages_review_id, package.languages_sha256) == (None, None)

    await site.confirm(
        "curio-b01", gate="languages", status="pending", payload={"hand_pushed": True}
    )
    assert (await packages())["curio-b01"].languages_review_id is None, "only an approved batch"
    first = await site.confirm("curio-b01", gate="languages", payload={"hand_pushed": True})
    second = await site.confirm("curio-b01", gate="languages", payload={"hand_pushed": True})
    named = (await packages())["curio-b01"]
    assert named is not None and named.review_id == publish
    assert named.languages_review_id == second != first, "the newest approved batch"
    assert named.files == 0, "the reviews' files, counted: the worker fetches again when it grows"
    async with site.factory() as session:
        batch = await session.scalar(select(VideoReview).where(VideoReview.id == UUID(second)))
    assert batch is not None and named.languages_sha256 == batch.content_sha256


async def test_the_worker_hears_of_videos_the_owner_deleted_until_the_slug_is_taken_again(
    site: Site,
) -> None:
    """Owner, 2026-11-03: a deleted video leaves the host whole. The API mounts video_work
    read-only, so the worker is told which slugs to clear (tools/video/automation/tidy.mjs)."""
    now = datetime.now(UTC)

    async def deleted(slug: str, days: int) -> None:
        async with site.factory() as session:
            session.add(
                AdminAuditLog(
                    actor_user_id=site.owner.id,
                    action="video_project_deleted",
                    target=f"video_project:{uuid4()}",
                    metadata_json={"slug": slug},
                    created_at=now - timedelta(days=days),
                )
            )
            await session.commit()

    await deleted("curio-gone", 1)
    await deleted("curio-again", 2)
    await deleted("curio-long-ago", 90)
    await site.add(project("curio-again", youtube_video_id=None))
    async with site.factory() as session:
        config = await status.worker_config(session)
    assert config.deleted == ["curio-gone"], "a slug held again, or deleted long ago, is not named"


# --- the routes ---------------------------------------------------------------------------------


def app_for(site: Site, roles: set[str]) -> FastAPI:
    app = FastAPI()
    app.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
    app.include_router(admin_api.admin_router, prefix="/api/v1")
    app.include_router(admin_api.tool_router, prefix="/api/v1")
    user = User(id=site.owner.id, email="someone@example.test", password_hash="x", auth_version=1)
    user._admin_roles_cache = frozenset(roles)  # type: ignore[attr-defined]

    async def session() -> AsyncIterator[AsyncSession]:
        async with site.factory() as db:
            yield db

    app.dependency_overrides[get_session] = session
    app.dependency_overrides[current_user] = lambda: user
    app.dependency_overrides[video_tool] = lambda: site.token
    return app


async def test_a_reviewer_reads_the_card_and_status_but_cannot_change_or_test(site: Site) -> None:
    transport = ASGITransport(app=app_for(site, {"content"}))
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        read = await client.get("/api/v1/admin/video-backup/settings")
        summary = await client.get("/api/v1/admin/video-backup/status")
        probe = await client.get("/api/v1/admin/video-backup/test")
        put = await client.put(
            "/api/v1/admin/video-backup/settings",
            json={"expected_updated_at": None, "enabled": True},
        )
        test = await client.post("/api/v1/admin/video-backup/test")
    assert (read.status_code, summary.status_code, probe.status_code) == (200, 200, 200)
    assert (put.status_code, test.status_code) == (403, 403)


async def test_the_owner_and_the_worker_go_through_the_routes(site: Site) -> None:
    await site.add(project("curio-route"))
    transport = ASGITransport(app=app_for(site, {"owner"}))
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        saved = await client.put(
            "/api/v1/admin/video-backup/settings",
            json={"expected_updated_at": None, "enabled": True, "path": "G:\\My Drive\\AI\\備份"},
        )
        locked = await client.post(
            "/api/v1/video/automation/backup/lock", json={"lock_path": "AI/備份"}
        )
        config = await client.get("/api/v1/video/automation/backup/config")
        reported = await client.post(
            "/api/v1/video/automation/backup/curio-route/report",
            json=done("AI劇/奇聞檔案局/curio-route"),
        )
        detail = await client.get("/api/v1/admin/video-backup/status/curio-route")
        stray = await client.post(
            "/api/v1/video/automation/backup/Not_A_Slug/report", json=done("x")
        )
        missing = await client.post(
            "/api/v1/video/automation/backup/no-such-video/report", json=done("x")
        )
        listed = await client.get("/api/v1/video/automation/backup/index")
        linked = await client.post(
            "/api/v1/video/automation/backup/curio-route/drive",
            json={"folder": "AI劇/奇聞檔案局/curio-route", "folder_id": "F" * 20},
        )
        pushed = await client.post(
            "/api/v1/video/automation/backup/curio-route/vdrive",
            json={"path": "AI劇/奇聞檔案局/H/curio-route", "files": 3},
        )
    assert saved.status_code == 200 and saved.json()["path"] == "AI/備份"
    assert locked.status_code == 200 and locked.json()["problem"] is None
    assert config.status_code == 200 and config.json()["remote_prefix"] == ""
    assert reported.status_code == 200 and reported.json()["state"] == "done"
    assert detail.status_code == 200 and detail.json()["complete"] is True
    assert stray.status_code == 422
    assert missing.status_code == 404 and missing.json()["code"] == "video_backup_video_not_found"
    assert listed.status_code == 200 and listed.json()["groups"][0]["rows"]
    assert linked.status_code == 200
    assert linked.json()["drive_folder_url"] == f"https://drive.google.com/drive/folders/{'F' * 20}"
    assert pushed.status_code == 200, pushed.text
    assert pushed.json()["vdrive_path"] == "AI劇/奇聞檔案局/H/curio-route"
