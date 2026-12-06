"""Each video's backup as the worker reports it, and whether every one is in Drive: the videos
on YouTube and those ready to upload, so a finished video is in Drive before it is uploaded.

``video_projects.backup`` (migration 0135) is the worker's last report. The site does not take
the worker's "done" on trust alone: it counts the report's contents against what the owner's
language choice asks for (target.missing_files), and a backup that lacks a file is recorded as
partial, which keeps the video's files on the host (the worker's tidy waits for done). A
backup that was complete reads "stale" once the owner chooses another language or a fuller
tier, so the page never says done for less than the settings ask.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AdminAuditLog, VideoProject, VideoReview, VideoToolToken
from app.problems import AppError
from app.video_backup import admin_settings as backup_settings
from app.video_backup.admin_settings import parse_time
from app.video_backup.drive_links import (
    BACKED_UP,
    RECEIPT_GATES,
    drive_links,
    needs_drive_ids,
    review_fingerprint,
    vdrive_receipt,
)
from app.video_backup.schemas import (
    BackupState,
    BackupView,
    DriveIdsIn,
    ExpectedParts,
    IndexGroup,
    IndexRow,
    IndexState,
    IndexView,
    ReportIn,
    ReviewPackage,
    StatusView,
    VdriveReceiptIn,
    WorkerConfig,
    WorkerProbe,
    WorkerVideo,
)
from app.video_backup.target import (
    PathInvalid,
    Target,
    ai_episode_parts,
    as_dict,
    expected_parts,
    missing_files,
    normalise_path,
    remote_prefix,
    resolve_target,
    version_stem,
)
from app.video_reviews.admin_service import language_states, locale_choices, ready_to_upload

# A backup should finish in the rounds after the upload; one queued longer is flagged.
OVERDUE_HOURS = 24
QUEUED: frozenset[str] = frozenset({"pending", "failed", "blocked_quota", "partial"})
STATES: tuple[BackupState, ...] = (
    "done",
    "stale",
    "pending",
    "failed",
    "blocked_quota",
    "partial",
    "not_queued",
    "off",
)


def _now() -> datetime:
    return datetime.now(UTC)


def _record(project: VideoProject) -> dict[str, Any]:
    return dict(project.backup) if isinstance(project.backup, dict) else {}


def _target(project: VideoProject, config: dict[str, Any], superseded: bool = False) -> Target:
    return resolve_target(
        project,
        tiers=backup_settings.tiers_of(config),
        folder_names=backup_settings.mapping_of(config, "folder_names"),
        superseded=superseded,
    )


def superseded_among(projects: list[VideoProject]) -> set[str]:
    """The slugs with a later version (-vN) among ``projects``: Drive files them under their
    episode's _舊版/ so the episode folder holds the latest (docs/videos/BACKUP.md §資料夾排法)."""
    newest: dict[str, int] = {}
    for project in projects:
        stem, version = version_stem(project.slug)
        newest[stem] = max(newest.get(stem, 0), version)
    return {
        project.slug
        for project in projects
        if version_stem(project.slug)[1] < newest[version_stem(project.slug)[0]]
    }


async def _superseded(session: AsyncSession, project: VideoProject) -> bool:
    """Whether a later version of ``project`` is one Drive must hold (on YouTube or ready to
    upload): the same rule as ``superseded_among`` over ``_eligible``, for one video."""
    stem, version = version_stem(project.slug)
    rows = await session.scalars(select(VideoProject).where(VideoProject.slug.like(f"{stem}-v%")))
    for other in rows.all():
        other_stem, other_version = version_stem(other.slug)
        if other_stem != stem or other_version <= version:
            continue
        if other.youtube_video_id is not None or await ready_unuploaded(session, other.slug):
            return True
    return False


def _int(value: Any) -> int | None:
    return value if type(value) is int and value >= 0 else None


async def review_fingerprints(
    session: AsyncSession, projects: list[VideoProject]
) -> dict[Any, str]:
    """Each project's review_fingerprint as its reviews stand now, by project id: what a vdrive
    receipt must have been recorded against to still count (drive_links.vdrive_receipt)."""
    ids = [project.id for project in projects]
    if not ids:
        return {}
    rows = await session.execute(
        select(
            VideoReview.project_id, VideoReview.gate, VideoReview.id, VideoReview.content_sha256
        ).where(VideoReview.project_id.in_(ids), VideoReview.gate.in_(RECEIPT_GATES))
    )
    grouped: dict[Any, list[tuple[str, str, str]]] = {project_id: [] for project_id in ids}
    for project_id, gate, review_id, sha in rows.all():
        grouped[project_id].append((gate, str(review_id), sha))
    return {project_id: review_fingerprint(reviews) for project_id, reviews in grouped.items()}


async def _fingerprint(session: AsyncSession, project: VideoProject) -> str:
    return (await review_fingerprints(session, [project]))[project.id]


def backup_view(
    project: VideoProject,
    config: dict[str, Any],
    now: datetime,
    superseded: bool = False,
    fingerprint: str | None = None,
) -> BackupView:
    target = _target(project, config, superseded)
    record = _record(project)
    stored = record.get("state")
    copied_tier: Literal["basic", "full"] | None = (
        "basic"
        if record.get("tier") == "basic"
        else "full"
        if record.get("tier") == "full"
        else None
    )
    missing: list[str] = []
    if isinstance(record.get("missing"), list):
        missing = [item for item in record["missing"] if isinstance(item, str)]
    state: BackupState
    if target.tier == "off":
        state = "off"
    elif stored not in ("pending", "done", "failed", "blocked_quota", "partial"):
        state = "not_queued"
    else:
        state = stored
        if stored in ("done", "partial"):
            # Counted again against today's choice: a language chosen after the backup is missing.
            now_missing = missing_files(record.get("contents"), expected_parts(project))
            missing = sorted(set(missing) | set(now_missing))
            if stored == "done" and (
                now_missing or (target.tier == "full" and copied_tier != "full")
            ):
                state = "stale"
                if target.tier == "full" and copied_tier != "full":
                    missing.append("完整層級的 clips、keyframes、characters 等")
    receipt = vdrive_receipt(record, fingerprint)
    if receipt is not None and state != "off" and not missing:
        # Pushed to Drive by vdrive push-episode (SHA-256 checked, 0 differences) against the
        # reviews as they are now: Drive holds the package, and the worker no longer copies it.
        # What an earlier check found missing still stands.
        state = "done"
    queued_at = parse_time(record.get("queued_at"))
    folder_url, final_url = drive_links(record, target.folder)
    return BackupView(
        slug=project.slug,
        title=project.title,
        youtube_video_id=project.youtube_video_id,
        series_key=target.series_key,
        folder=target.folder,
        tier=target.tier,
        copied_tier=copied_tier,
        state=state,
        complete=state == "done",
        bytes=_int(record.get("bytes")),
        files=_int(record.get("files")),
        files_hash=record.get("files_hash") if isinstance(record.get("files_hash"), str) else None,
        at=parse_time(record.get("at")),
        checked_at=parse_time(record.get("checked_at")),
        queued_at=queued_at,
        reported_at=parse_time(record.get("reported_at")),
        attempts=_int(record.get("attempts")) or 0,
        error=record.get("error") if isinstance(record.get("error"), str) else None,
        missing=missing,
        overdue=state in QUEUED
        and queued_at is not None
        and now - queued_at > timedelta(hours=OVERDUE_HOURS),
        drive_folder_url=folder_url,
        drive_final_url=final_url,
        vdrive_path=receipt["path"] if receipt is not None else None,
    )


async def ready_unuploaded(session: AsyncSession, slug: str | None = None) -> list[VideoProject]:
    """Videos not on YouTube yet that may be uploaded, by the review list's ready_to_upload rule
    (a Short needs only its upload confirmation). A renewed final cut supersedes the
    confirmation, so a video being revised is not among them. It lives here, not beside
    ready_to_upload, because admin_service.py is bound by the duration review receipt."""
    confirmed = (
        select(VideoReview.project_id, func.max(VideoReview.decided_at).label("decided_at"))
        .where(VideoReview.gate == "publish", VideoReview.status == "approved")
        .group_by(VideoReview.project_id)
        .subquery()
    )
    query = (
        select(VideoProject, confirmed.c.decided_at)
        .join(confirmed, confirmed.c.project_id == VideoProject.id)
        .where(VideoProject.youtube_video_id.is_(None), VideoProject.dropped_at.is_(None))
    )
    if slug is not None:
        query = query.where(VideoProject.slug == slug)
    rows = (await session.execute(query)).all()
    batches: dict[Any, list[VideoReview]] = {}
    if rows:
        reviews = await session.scalars(
            select(VideoReview).where(
                VideoReview.project_id.in_([project.id for project, _at in rows]),
                VideoReview.gate == "languages",
                VideoReview.status.in_(("pending", "approved")),
            )
        )
        for review in reviews:
            batches.setdefault(review.project_id, []).append(review)
    return [
        project
        for project, approved_at in rows
        if project.shorts_line is not None
        or ready_to_upload(
            project,
            approved_at,
            language_states(
                locale_choices(project), batches.get(project.id, []), project.dub_retries or {}
            ),
        )
    ]


async def _eligible(session: AsyncSession) -> list[VideoProject]:
    """Every video with a YouTube id and every one ready to upload, oldest first: those are the
    ones Drive must hold. One being revised drops out until it is ready again, so the worker
    copies its new files over the old ones only then (the old ones go to _舊版)."""
    rows = await session.scalars(
        select(VideoProject).where(VideoProject.youtube_video_id.is_not(None))
    )
    projects = [*rows.all(), *await ready_unuploaded(session)]
    return sorted(projects, key=lambda project: (project.created_at, project.slug))


async def status(session: AsyncSession, *, everything: bool = False) -> StatusView:
    row = await backup_settings.settings_row(session)
    config = backup_settings.config_of(row)
    enabled = backup_settings.enabled_of(row)
    now = _now()
    eligible = await _eligible(session)
    older = superseded_among(eligible)
    prints = await review_fingerprints(session, eligible)
    views = [
        backup_view(project, config, now, project.slug in older, prints.get(project.id))
        for project in eligible
    ]
    counts: dict[BackupState, int] = dict.fromkeys(STATES, 0)
    for item in views:
        counts[item.state] += 1
    return StatusView(
        enabled=enabled,
        path=backup_settings.path_of(config),
        uploaded=len(views),
        counts=counts,
        all_backed_up=enabled and all(item.state in ("done", "off") for item in views),
        overdue_hours=OVERDUE_HOURS,
        videos=[item for item in views if everything or item.state not in ("done", "off")],
    )


async def _project(session: AsyncSession, slug: str) -> VideoProject:
    project = await session.scalar(select(VideoProject).where(VideoProject.slug == slug))
    if project is None:
        raise AppError(404, "video_backup_video_not_found", "找不到這支影片")
    return project


async def video_status(session: AsyncSession, slug: str) -> BackupView:
    project = await _project(session, slug)
    config = backup_settings.config_of(await backup_settings.settings_row(session))
    return backup_view(
        project,
        config,
        _now(),
        await _superseded(session, project),
        await _fingerprint(session, project),
    )


async def review_packages(
    session: AsyncSession, projects: list[VideoProject]
) -> dict[Any, ReviewPackage]:
    """Each off-host video's newest approved upload package, by project id, with its newest
    approved language batch.

    A video made on another machine reaches the host only as reviews: `import --publish`
    (tools/video/import/import.mjs, payload ``imported``), `review-push` from a work directory
    the worker did not make (tools/video/review/sync.mjs, payload ``hand_pushed``: a cloud
    session's 奇聞檔案局 episodes, 2026-11-03) and Shorts sent by hand (`shorts/cli.mjs push`,
    ``hand_pushed``). The host's video_work has none of their files, and the backup copies only
    what video_work holds, so the worker fetches these from the review store first; the owner
    wants a whole copy of every video on the host before it goes up (2026-11-03). A package the
    worker made has neither flag and is left out: its files are in video_work already. The
    worker never writes over a work directory it did not fill (review-package.mjs)."""
    ids = [project.id for project in projects]
    if not ids:
        return {}
    rows = await session.scalars(
        select(VideoReview)
        .where(
            VideoReview.project_id.in_(ids),
            VideoReview.gate.in_(("publish", "languages")),
            VideoReview.status == "approved",
        )
        .order_by(VideoReview.decided_at.desc(), VideoReview.created_at.desc())
    )
    newest: dict[tuple[Any, str], VideoReview] = {}
    for review in rows:
        newest.setdefault((review.project_id, review.gate), review)
    packages: dict[Any, ReviewPackage] = {}
    for project_id in ids:
        confirmation = newest.get((project_id, "publish"))
        if confirmation is None:
            continue
        payload = confirmation.payload if isinstance(confirmation.payload, dict) else {}
        if payload.get("imported") is not True and payload.get("hand_pushed") is not True:
            continue
        languages = newest.get((project_id, "languages"))
        packages[project_id] = ReviewPackage(
            review_id=str(confirmation.id),
            content_sha256=confirmation.content_sha256,
            languages_review_id=str(languages.id) if languages is not None else None,
            languages_sha256=languages.content_sha256 if languages is not None else None,
            files=len(confirmation.files or [])
            + (len(languages.files or []) if languages is not None else 0),
        )
    return packages


# How far back the worker is told about deleted videos: far longer than a worker is ever away.
DELETED_WINDOW = timedelta(days=60)


async def deleted_slugs(session: AsyncSession, now: datetime | None = None) -> list[str]:
    """The slugs of the videos the owner deleted within DELETED_WINDOW that no video holds
    again (a deleted slug is free, and a later report may register it anew)."""
    since = (now or _now()) - DELETED_WINDOW
    rows = await session.scalars(
        select(AdminAuditLog).where(
            AdminAuditLog.action == "video_project_deleted", AdminAuditLog.created_at >= since
        )
    )
    slugs = {
        str(row.metadata_json.get("slug"))
        for row in rows
        if isinstance(row.metadata_json, dict) and isinstance(row.metadata_json.get("slug"), str)
    }
    if not slugs:
        return []
    taken = set(
        await session.scalars(select(VideoProject.slug).where(VideoProject.slug.in_(slugs)))
    )
    return sorted(slugs - taken)


async def worker_config(session: AsyncSession) -> WorkerConfig:
    row = await backup_settings.settings_row(session)
    config = backup_settings.config_of(row)
    problem = backup_settings.problem_of(row)
    path = backup_settings.path_of(config)
    lock = backup_settings.lock_of(config)
    pending = as_dict(config.get("test")) or None
    requested_at = parse_time(pending.get("requested_at")) if pending else None
    videos = []
    eligible = await _eligible(session)
    packages = await review_packages(session, eligible)
    prints = await review_fingerprints(session, eligible)
    older = superseded_among(eligible)
    for project in eligible:
        target = _target(project, config, project.slug in older)
        receipt = vdrive_receipt(project.backup, prints.get(project.id))
        videos.append(
            WorkerVideo(
                slug=project.slug,
                youtube_video_id=project.youtube_video_id,
                category=project.category,
                series_key=target.series_key,
                series_slug=project.series_slug,
                episode_number=project.episode_number,
                folder=target.folder,
                shared_folder=target.shared_folder,
                moved_from=target.moved_from,
                tier=target.tier,
                expected=ExpectedParts(**expected_parts(project)),
                backup=project.backup if isinstance(project.backup, dict) else None,
                # A video vdrive already put on Drive is neither fetched nor copied again.
                review_package=packages.get(project.id) if receipt is None else None,
                needs_drive_ids=receipt is None
                and needs_drive_ids(project.backup, target.folder),
                vdrive=receipt,
            )
        )
    return WorkerConfig(
        enabled=backup_settings.enabled_of(row),
        path=path,
        lock_path=lock,
        remote_prefix=remote_prefix(path, lock) if problem is None else None,
        problem=problem,
        test=WorkerProbe(id=pending["id"], requested_at=requested_at)
        if pending and requested_at is not None
        else None,
        videos=videos,
        deleted=await deleted_slugs(session),
    )


def _refuse_incomplete(payload: ReportIn) -> None:
    if payload.files_hash is None or payload.bytes is None or not payload.files:
        raise AppError(
            422,
            "video_backup_report_incomplete",
            "完成或部分完成的備份要附上 files_hash、bytes 與檔案數",
        )
    if payload.contents is None:
        raise AppError(422, "video_backup_report_incomplete", "完成或部分完成的備份要附上 contents")


async def report(
    session: AsyncSession, tool: VideoToolToken, slug: str, payload: ReportIn
) -> BackupView:
    """The worker's account of one video's backup. A "done" that lacks a file the owner's
    choice asks for is stored as partial, with what is missing."""
    project = await _project(session, slug)
    if project.youtube_video_id is None and not await ready_unuploaded(session, slug):
        # Neither on YouTube nor ready: never finished, or being revised since the round began.
        raise AppError(
            409, "video_backup_not_ready", "這支影片還沒上傳 YouTube，也還不能上架，不用備份"
        )
    row = await backup_settings.settings_row(session)
    config = backup_settings.config_of(row)
    superseded = await _superseded(session, project)
    target = _target(project, config, superseded)
    if target.tier == "off":
        raise AppError(409, "video_backup_tier_off", "這個系列設定為不備份")
    try:
        folder = normalise_path(payload.folder)
    except PathInvalid as error:
        raise AppError(422, "video_backup_folder_invalid", str(error)) from None
    if folder != target.folder:
        # The worker read the settings before the owner renamed the series; it reads them again.
        raise AppError(
            409,
            "video_backup_folder_changed",
            f"這支影片的備份資料夾是 {target.folder}，不是 {folder}；請重新讀取設定",
        )
    previous = _record(project)
    now = _now()
    record: dict[str, Any] = {
        **previous,
        "state": payload.state,
        "folder": folder,
        "tier": payload.tier,
        "attempts": payload.attempts,
        "error": payload.error,
        "reported_at": now.isoformat(),
    }
    if payload.state in ("done", "partial"):
        _refuse_incomplete(payload)
        assert payload.contents is not None
        contents = payload.contents.model_dump()
        missing = sorted(
            set(payload.missing) | set(missing_files(contents, expected_parts(project)))
        )
        changed = (
            previous.get("files_hash") != payload.files_hash or previous.get("state") != "done"
        )
        record.update(
            bytes=payload.bytes,
            files=payload.files,
            files_hash=payload.files_hash,
            contents=contents,
            missing=missing,
            checked_at=now.isoformat(),
        )
        if missing:
            record.update(
                state="partial",
                error=payload.error or f"雲端缺少 {len(missing)} 個檔案：{'、'.join(missing[:5])}",
            )
        else:
            record.update(state="done", error=None, attempts=0)
            if changed or not previous.get("at"):
                record["at"] = now.isoformat()
    elif payload.state == "pending":
        if previous.get("state") in (None, "done", "partial") or not previous.get("queued_at"):
            record["queued_at"] = now.isoformat()
    elif payload.state == "failed" and previous.get("state") != "failed":
        session.add(
            AdminAuditLog(
                actor_user_id=tool.created_by_user_id,
                action="video_backup_failed",
                target=f"video_backup:{slug}",
                metadata_json={"error": payload.error, "attempts": payload.attempts},
            )
        )
    record.setdefault("queued_at", now.isoformat())
    project.backup = record
    await backup_settings.record_space(session, payload.free_bytes, payload.total_bytes)
    await session.commit()
    return backup_view(project, config, now, superseded, await _fingerprint(session, project))


async def record_drive_ids(
    session: AsyncSession, slug: str, payload: DriveIdsIn
) -> BackupView:
    """The Drive ids the worker read for a backed-up video's folder (drive_links.py). Refused
    for a folder that is no longer the video's, or one with no checked copy in it."""
    project = await _project(session, slug)
    row = await backup_settings.settings_row(session)
    config = backup_settings.config_of(row)
    superseded = await _superseded(session, project)
    target = _target(project, config, superseded)
    try:
        folder = normalise_path(payload.folder)
    except PathInvalid as error:
        raise AppError(422, "video_backup_folder_invalid", str(error)) from None
    if folder != target.folder:
        raise AppError(
            409,
            "video_backup_folder_changed",
            f"這支影片的備份資料夾是 {target.folder}，不是 {folder}；請重新讀取設定",
        )
    record = _record(project)
    if record.get("state") not in BACKED_UP:
        raise AppError(409, "video_backup_not_done", "這支影片還沒有備份完成，雲端資料夾還不能連結")
    now = _now()
    project.backup = {
        **record,
        "drive": {
            "folder": folder,
            "folder_id": payload.folder_id,
            "final_file_id": payload.final_file_id,
            "at": now.isoformat(),
        },
    }
    await session.commit()
    return backup_view(project, config, now, superseded, await _fingerprint(session, project))


async def record_vdrive_receipt(
    session: AsyncSession, tool: VideoToolToken, slug: str, payload: VdriveReceiptIn
) -> BackupView:
    """Where `vdrive push-episode` put a locally made video on Drive, sent by `import
    --drive-path`. Kept in ``backup["vdrive"]`` with the fingerprint of the video's reviews as
    they are now (drive_links.review_fingerprint); while they stay so, the worker's backup skips
    the video (worker_config sends the receipt, backup.mjs leaves it alone), so the package is
    not copied to Drive a second time. A renewed cut or a batch sent later voids it, until
    `import --drive-path` records the pushed folder again."""
    project = await _project(session, slug)
    try:
        path = normalise_path(payload.path)
    except PathInvalid as error:
        raise AppError(422, "video_backup_folder_invalid", str(error)) from None
    row = await backup_settings.settings_row(session)
    config = backup_settings.config_of(row)
    superseded = await _superseded(session, project)
    fingerprint = await _fingerprint(session, project)
    record = _record(project)
    now = _now()
    project.backup = {
        **record,
        "vdrive": {
            "path": path,
            "sums_sha256": payload.sums_sha256,
            "files": payload.files,
            "reviews": fingerprint,
            "at": now.isoformat(),
        },
    }
    session.add(
        AdminAuditLog(
            actor_user_id=tool.created_by_user_id,
            action="video_backup_vdrive_recorded",
            target=f"video_backup:{slug}",
            metadata_json={"path": path, "sums_sha256": payload.sums_sha256},
        )
    )
    await session.commit()
    return backup_view(project, config, now, superseded, fingerprint)


SHORTS_GROUP = "Shorts"


def _code_sort(code: str) -> tuple[str, int, str]:
    """H2 before H10: the letters, then the number, then the rest."""
    match = re.match(r"^(\D*)(\d+)(.*)$", code)
    return (match[1], int(match[2]), match[3]) if match else (code, 0, "")


async def drive_index(session: AsyncSession) -> IndexView:
    """Every video the owner has not dropped before it reached Drive, grouped by the series
    Drive files it under, each row with its code, topic, state, YouTube and Drive links and
    backup state, in episode order (drive-index.mjs writes one sheet per group)."""
    from app.video_reviews.shelf import load_series_labels

    row = await backup_settings.settings_row(session)
    config = backup_settings.config_of(row)
    now = _now()
    eligible = await _eligible(session)
    older = superseded_among(eligible)
    ready = {project.slug for project in await ready_unuploaded(session)}
    labels = await load_series_labels(session)
    projects = list((await session.scalars(select(VideoProject))).all())
    prints = await review_fingerprints(session, projects)
    groups: dict[str, IndexGroup] = {}
    for project in projects:
        record = _record(project)
        if project.dropped_at is not None and record.get("state") is None:
            continue
        view = backup_view(project, config, now, project.slug in older, prints.get(project.id))
        target = _target(project, config, project.slug in older)
        short = project.shorts_line is not None
        topic, code = (
            (None, project.slug) if short else ai_episode_parts(project, target.series_key)
        )
        state: IndexState = (
            "dropped"
            if project.dropped_at is not None
            else "published"
            if project.youtube_video_id
            else "ready"
            if project.slug in ready
            else "working"
        )
        key = SHORTS_GROUP if short else target.series_key
        group = groups.setdefault(
            key,
            IndexGroup(
                key=key,
                name=SHORTS_GROUP if short else labels.get(key) or key,
                rows=[],
            ),
        )
        group.rows.append(
            IndexRow(
                slug=project.slug,
                code=code,
                topic=topic or project.topic,
                title=project.title,
                state=state,
                youtube_url=f"https://www.youtube.com/watch?v={project.youtube_video_id}"
                if project.youtube_video_id
                else None,
                folder=view.folder,
                backup_state=view.state,
                bytes=view.bytes,
                backed_up_at=view.at,
                drive_folder_url=view.drive_folder_url,
                drive_final_url=view.drive_final_url,
            )
        )
    for group in groups.values():
        group.rows.sort(key=lambda item: (item.topic or "", _code_sort(item.code), item.slug))
    ordered = sorted(groups.values(), key=lambda group: (group.key == SHORTS_GROUP, group.name))
    return IndexView(path=backup_settings.path_of(config), generated_at=now, groups=ordered)
