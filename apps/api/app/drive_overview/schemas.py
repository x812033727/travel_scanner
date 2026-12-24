"""What the worker reports about Google Drive and what /admin/drive shows of it."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

Section = Literal["rules", "changelog", "sheets", "dumps"]
SyncStatus = Literal["ok", "partial", "failed"]
DriveId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{10,200}$")]
# A nightly run's folder, named by ops/backup for the time the dump started.
RunName = Annotated[str, StringConstraints(pattern=r"^[0-9]{8}T[0-9]{6}Z$")]
# The end of the change log the worker sends (it reads 20 kB; four bytes a character at most).
CHANGELOG_MAX = 40_000


def _relative(value: str) -> str:
    parts = value.split("/")
    if value.startswith("/") or any(part in {"", ".", ".."} for part in parts):
        raise ValueError("a path below the folder, with no empty, . or .. part")
    return value


RelativePath = Annotated[
    str,
    StringConstraints(min_length=1, max_length=500, pattern=r"^[^\\\x00-\x1f]+$"),
    AfterValidator(_relative),
]
FileName = Annotated[
    str, StringConstraints(min_length=1, max_length=300, pattern=r"^[^/\\\x00-\x1f]+$")
]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RuleFileIn(Strict):
    path: RelativePath
    bytes: int = Field(ge=0)
    modified: datetime | None = None
    id: DriveId | None = None


class RulesIn(Strict):
    """Every file under ``_規則`` but its ``_history``; ``found`` false when the folder is not
    on Drive."""

    found: bool
    files: list[RuleFileIn] = Field(default_factory=list, max_length=600)


class SheetIn(Strict):
    name: FileName
    modified: datetime | None = None
    id: DriveId | None = None


class SheetsIn(Strict):
    found: bool
    files: list[SheetIn] = Field(default_factory=list, max_length=200)


class DumpRunIn(Strict):
    name: RunName
    files: int = Field(ge=0, le=100_000)
    bytes: int = Field(ge=0)
    folder_id: DriveId | None = None


class DumpsIn(Strict):
    found: bool
    runs: int = Field(default=0, ge=0, le=100_000)
    oldest: RunName | None = None
    newest: DumpRunIn | None = None


class Problem(Strict):
    section: Section
    message: str = Field(min_length=1, max_length=1000)


class OverviewReport(Strict):
    """The end of the worker's round. A section it could not read is left out and named in
    ``problems``; ``failed`` is a round that read nothing at all."""

    status: SyncStatus
    error: str | None = Field(default=None, max_length=2000)
    rules: RulesIn | None = None
    changelog: str | None = Field(default=None, max_length=CHANGELOG_MAX)
    sheets: SheetsIn | None = None
    dumps: DumpsIn | None = None
    problems: list[Problem] = Field(default_factory=list, max_length=8)
    # The admin's request this round saw, so one made while it ran is not marked answered.
    answered: datetime | None = None

    @model_validator(mode="after")
    def _fits_its_status(self) -> Self:
        sections = (self.rules, self.changelog, self.sheets, self.dumps)
        read = any(section is not None for section in sections)
        if self.status == "failed":
            if not self.error or read or self.problems:
                raise ValueError("a failed round carries its error and nothing else")
            return self
        if self.error is not None:
            raise ValueError("only a failed round carries an error")
        if not read:
            raise ValueError("a round that read nothing is failed")
        if (self.status == "partial") != bool(self.problems):
            raise ValueError("a round is partial exactly when a section could not be read")
        return self


class WorkerState(Strict):
    requested: bool
    requested_at: datetime | None
    checked_at: datetime | None
    status: SyncStatus | None


class Ack(Strict):
    ok: bool = True


class SyncLine(Strict):
    checked_at: datetime | None
    status: SyncStatus | None
    error: str | None
    problems: list[Problem]
    requested_at: datetime | None


class Space(Strict):
    free_bytes: int | None
    total_bytes: int | None
    at: datetime | None


class BackupSummary(Strict):
    """The videos on YouTube against their Drive copies (app/video_backup), in numbers."""

    enabled: bool
    path: str
    problem: str | None
    uploaded: int
    backed_up: int
    unfinished: int
    overdue: int
    space: Space


class DumpRun(Strict):
    name: str
    at: datetime | None
    files: int
    bytes: int
    folder_url: str | None


class Dumps(Strict):
    found: bool
    read_at: datetime | None
    runs: int
    oldest_at: datetime | None
    newest: DumpRun | None
    # No run for a day and a half: the nightly copy did not arrive.
    stale: bool


class RuleFile(Strict):
    path: str
    folder: str
    name: str
    bytes: int
    modified_at: datetime | None
    url: str | None


class ChangelogEntry(Strict):
    at: datetime | None
    agent: str | None
    target: str | None
    sha: str | None
    note: str


class Rules(Strict):
    found: bool
    read_at: datetime | None
    files: list[RuleFile]
    changelog: list[ChangelogEntry]
    changelog_url: str | None


class Sheet(Strict):
    name: str
    modified_at: datetime | None
    url: str | None


class Sheets(Strict):
    found: bool
    read_at: datetime | None
    files: list[Sheet]


class ScriptsSummary(Strict):
    episodes: int
    checked_at: datetime | None


class DriveOverview(Strict):
    sync: SyncLine
    backup: BackupSummary
    database: Dumps | None
    rules: Rules | None
    sheets: Sheets | None
    scripts: ScriptsSummary


class DriveSummary(Strict):
    """The dashboard's card: the same numbers without the lists."""

    sync: SyncLine
    backup: BackupSummary
    database: Dumps | None
