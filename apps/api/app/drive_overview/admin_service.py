"""/admin/drive: what is on Google Drive beyond one video (owner, 2026-12-24).

The backups, rules, index sheets and database dumps all live on Drive, and the admin showed
only the videos' backup card at the foot of a settings tab. The video worker, which has rclone,
reads the rest once an hour and reports here (tools/video/drive-admin/sync.mjs); this module
keeps that one row and joins it with what the site already knows: the videos' backup state and
Drive's free space (app/video_backup) and the scripts tab's episode count (app/video_scripts).
The API never reads Drive.
"""

from __future__ import annotations

import logging
import re
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.drive_overview.models import OVERVIEW_ROW_ID, DriveOverviewRow
from app.drive_overview.schemas import (
    BackupSummary,
    ChangelogEntry,
    DriveOverview,
    DriveSummary,
    DumpRun,
    Dumps,
    OverviewReport,
    Problem,
    RuleFile,
    Rules,
    ScriptsSummary,
    Sheet,
    Sheets,
    Space,
    SyncLine,
    WorkerState,
)
from app.models import User, VideoToolToken
from app.problems import AppError
from app.video_backup import admin_settings as backup_settings
from app.video_backup import admin_status as backup_status
from app.video_backup.drive_links import FILE_URL, FOLDER_URL
from app.video_scripts.models import SYNC_ROW_ID, VideoScriptEpisode, VideoScriptSync

logger = logging.getLogger(__name__)
# Opens a Drive file of any kind in its own editor (a sheet in Sheets).
OPEN_URL = "https://drive.google.com/open?id={id}"
CHANGELOG = "CHANGELOG.md"
CHANGELOG_SHOWN = 40
# The nightly copy runs once a day (ops/backup/offsite.py); a day and a half without one is late.
DUMP_STALE = timedelta(hours=36)
# `vdrive push-rule` writes: - 2026-12-24 14:42Z | `agent` | `folder/file.md` | sha256:`…` | note
ENTRY = re.compile(
    r"^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2})Z \| `([^`]*)` \| `([^`]*)` \| sha256:`([0-9a-f]{6,64})`"
    r" \| (.*)$"
)


def _now() -> datetime:
    return datetime.now(UTC)


def _time(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _run_time(name: Any) -> datetime | None:
    if not isinstance(name, str):
        return None
    try:
        return datetime.strptime(name, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
    except ValueError:
        return None


async def _row(session: AsyncSession) -> DriveOverviewRow | None:
    return await session.get(DriveOverviewRow, OVERVIEW_ROW_ID)


async def _row_for_update(session: AsyncSession) -> DriveOverviewRow:
    row = await session.get(DriveOverviewRow, OVERVIEW_ROW_ID, with_for_update=True)
    if row is not None:
        return row
    # The first write ever: an admin's request and a worker report may both try to create the
    # row. The loser rolls back (nothing else is pending this early) and locks the winner's.
    session.add(DriveOverviewRow(id=OVERVIEW_ROW_ID))
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
    row = await session.get(DriveOverviewRow, OVERVIEW_ROW_ID, with_for_update=True)
    if row is None:
        raise AppError(503, "drive_overview_unavailable", "雲端硬碟狀態暫時無法寫入，請稍後再試")
    return row


def _sync(row: DriveOverviewRow | None) -> SyncLine:
    return SyncLine(
        checked_at=row.checked_at if row else None,
        status=row.status if row else None,
        error=row.error if row else None,
        problems=[Problem.model_validate(item) for item in (row.problems_json or [])]
        if row
        else [],
        requested_at=row.requested_at if row else None,
    )


def changelog_entries(text: str | None) -> list[ChangelogEntry]:
    """The log's entries, newest first. A list line in another form is kept as its text."""
    entries: list[ChangelogEntry] = []
    for line in (text or "").splitlines():
        line = line.rstrip()
        if not line.startswith("- "):
            continue
        match = ENTRY.match(line)
        if match is None:
            entries.append(
                ChangelogEntry(at=None, agent=None, target=None, sha=None, note=line[2:].strip())
            )
            continue
        stamp, agent, target, sha, note = match.groups()
        entries.append(
            ChangelogEntry(
                at=datetime.strptime(stamp, "%Y-%m-%d %H:%M").replace(tzinfo=UTC),
                agent=agent or None,
                target=target or None,
                sha=sha,
                note=note.strip(),
            )
        )
    entries.reverse()
    return entries[:CHANGELOG_SHOWN]


def _rules(row: DriveOverviewRow | None) -> Rules | None:
    stored = row.rules_json if row else None
    if not isinstance(stored, dict):
        return None
    files: list[RuleFile] = []
    changelog_url: str | None = None
    for item in stored.get("files") or []:
        path = str(item.get("path") or "")
        folder, _, name = path.rpartition("/")
        url = FILE_URL.format(id=item["id"]) if item.get("id") else None
        if path == CHANGELOG:
            changelog_url = url
        files.append(
            RuleFile(
                path=path,
                folder=folder,
                name=name,
                bytes=int(item.get("bytes") or 0),
                modified_at=_time(item.get("modified")),
                url=url,
            )
        )
    return Rules(
        found=bool(stored.get("found")),
        read_at=_time(stored.get("at")),
        files=files,
        changelog=changelog_entries(row.changelog if row else None),
        changelog_url=changelog_url,
    )


def _sheets(row: DriveOverviewRow | None) -> Sheets | None:
    stored = row.sheets_json if row else None
    if not isinstance(stored, dict):
        return None
    return Sheets(
        found=bool(stored.get("found")),
        read_at=_time(stored.get("at")),
        files=[
            Sheet(
                name=str(item.get("name") or ""),
                modified_at=_time(item.get("modified")),
                url=OPEN_URL.format(id=item["id"]) if item.get("id") else None,
            )
            for item in stored.get("files") or []
        ],
    )


def _dumps(row: DriveOverviewRow | None, now: datetime) -> Dumps | None:
    stored = row.dumps_json if row else None
    if not isinstance(stored, dict):
        return None
    newest = stored.get("newest") if isinstance(stored.get("newest"), dict) else None
    run = (
        DumpRun(
            name=str(newest.get("name") or ""),
            at=_run_time(newest.get("name")),
            files=int(newest.get("files") or 0),
            bytes=int(newest.get("bytes") or 0),
            folder_url=FOLDER_URL.format(id=newest["folder_id"])
            if newest.get("folder_id")
            else None,
        )
        if newest
        else None
    )
    return Dumps(
        found=bool(stored.get("found")),
        read_at=_time(stored.get("at")),
        runs=int(stored.get("runs") or 0),
        oldest_at=_run_time(stored.get("oldest")),
        newest=run,
        stale=run is None or run.at is None or now - run.at > DUMP_STALE,
    )


async def _backup(session: AsyncSession) -> BackupSummary:
    state = await backup_status.status(session)
    settings = await backup_settings.view(session)
    finished = state.counts.get("done", 0) + state.counts.get("off", 0)
    return BackupSummary(
        enabled=state.enabled,
        path=state.path,
        problem=settings.problem,
        uploaded=state.uploaded,
        backed_up=state.counts.get("done", 0),
        unfinished=state.uploaded - finished,
        overdue=sum(1 for video in state.videos if video.overdue),
        space=Space(
            free_bytes=settings.space.free_bytes,
            total_bytes=settings.space.total_bytes,
            at=settings.space.at,
        ),
    )


async def _scripts(session: AsyncSession) -> ScriptsSummary:
    episodes = await session.scalar(select(func.count(VideoScriptEpisode.path)))
    sync = await session.get(VideoScriptSync, SYNC_ROW_ID)
    return ScriptsSummary(episodes=int(episodes or 0), checked_at=sync.checked_at if sync else None)


async def overview(session: AsyncSession) -> DriveOverview:
    row = await _row(session)
    return DriveOverview(
        sync=_sync(row),
        backup=await _backup(session),
        database=_dumps(row, _now()),
        rules=_rules(row),
        sheets=_sheets(row),
        scripts=await _scripts(session),
    )


async def summary(session: AsyncSession) -> DriveSummary:
    row = await _row(session)
    return DriveSummary(
        sync=_sync(row), backup=await _backup(session), database=_dumps(row, _now())
    )


async def request_sync(session: AsyncSession, user: User) -> SyncLine:
    """The admin's "read Drive again": the worker reads it on its next round."""
    row = await _row_for_update(session)
    row.requested_at = _now()
    row.requested_by = user.email
    await session.commit()
    return _sync(row)


async def worker_state(session: AsyncSession) -> WorkerState:
    row = await _row(session)
    return WorkerState(
        requested=bool(row and row.requested_at),
        requested_at=row.requested_at if row else None,
        checked_at=row.checked_at if row else None,
        status=row.status if row else None,
    )


async def record_report(
    session: AsyncSession, tool: VideoToolToken, report: OverviewReport
) -> None:
    """The end of the worker's round. Each section it read replaces what was held; one it could
    not read keeps the older reading and is named in the problems."""
    row = await _row_for_update(session)
    now = _now()
    stamp = now.isoformat()
    row.checked_at = now
    row.status = report.status
    row.error = report.error if report.status == "failed" else None
    row.problems_json = [problem.model_dump() for problem in report.problems]
    if report.rules is not None:
        row.rules_json = {**report.rules.model_dump(mode="json"), "at": stamp}
    if report.changelog is not None:
        row.changelog = report.changelog
    if report.sheets is not None:
        row.sheets_json = {**report.sheets.model_dump(mode="json"), "at": stamp}
    if report.dumps is not None:
        row.dumps_json = {**report.dumps.model_dump(mode="json"), "at": stamp}
    # A request is answered by the round that saw it, failed included: the error says why, and
    # the owner can ask again. One made while the round was running waits for the next round.
    if row.requested_at is not None and report.answered == row.requested_at:
        row.requested_at = None
        row.requested_by = None
    logger.info("Drive overview round from %s: %s", tool.name, report.status)
    await session.commit()
