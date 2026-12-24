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

PRODUCTION = "製作檔"


def _no_dot_segments(value: str) -> str:
    if any(part in {".", ".."} for part in value.split("/")):
        raise ValueError("a text's name has no . or .. folder")
    return value


Sha256 = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
# One folder of a Drive path: no slash, no control character, not blank at either end.
Segment = Annotated[
    str, StringConstraints(min_length=1, max_length=200, pattern=r"^[^/\\\x00-\x1f]+$")
]
DriveId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{10,200}$")]
# A text inside the episode folder: 腳本定稿/script.md, review/round-1.md, review/r2/notes.md.
DocName = Annotated[
    str,
    StringConstraints(
        max_length=420,
        pattern=r"^[^/\\\x00-\x1f]+(?:/[^/\\\x00-\x1f]+){1,2}\.[Mm][Dd]$",
    ),
    AfterValidator(_no_dot_segments),
]
SyncStatusValue = Literal["unchanged", "updated", "partial", "failed"]
PartKind = Literal["script", "review", "dubs", "thumbnails", "clips", "stills", "importPackage"]
# The folders `vdrive push-episode` delivers, by the part of the work each one is.
PART_FOLDERS: dict[str, PartKind] = {
    "腳本定稿": "script",
    "review": "review",
    "dubs": "dubs",
    "thumbnails": "thumbnails",
    "flow-clips": "clips",
    "stills": "stills",
    "import_pkg": "importPackage",
}
MAX_DOCS = 12
MAX_DOC_CHARS = 420_000
MAX_PARTS = 80
MAX_REMOVED = 5000


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EpisodePart(Strict):
    """One folder of an episode ("" is the episode folder's own files) and what it holds."""

    name: Annotated[str, StringConstraints(max_length=200, pattern=r"^[^/\\\x00-\x1f]*$")]
    files: Annotated[int, Field(ge=0)]
    bytes: Annotated[int, Field(ge=0)]


class DocIn(Strict):
    name: DocName
    id: DriveId | None = None
    bytes: Annotated[int, Field(ge=0)]
    text: Annotated[str, StringConstraints(max_length=MAX_DOC_CHARS)]


class EpisodeIn(Strict):
    path: Annotated[str, StringConstraints(min_length=1, max_length=900)]
    series: Segment
    category: Segment
    code: Segment
    slug: Segment
    folder_id: DriveId | None = None
    modified: datetime | None = None
    files: Annotated[int, Field(ge=1)]
    bytes: Annotated[int, Field(ge=0)]
    parts: Annotated[list[EpisodePart], Field(max_length=MAX_PARTS)]
    docs: Annotated[list[DocIn], Field(max_length=MAX_DOCS)]

    @model_validator(mode="after")
    def _is_an_episode_folder(self) -> Self:
        expected = f"{self.series}/{self.category}/{self.code}/{PRODUCTION}/{self.slug}"
        if self.path != expected:
            raise ValueError("path is not <series>/<category>/<code>/製作檔/<slug>")
        if len({doc.name for doc in self.docs}) != len(self.docs):
            raise ValueError("duplicate text name")
        if len({part.name for part in self.parts}) != len(self.parts):
            raise ValueError("duplicate folder name")
        return self


class EpisodeUpload(Strict):
    """One episode folder as the worker listed it (tools/video/script-admin/sync.mjs)."""

    fingerprint: Sha256
    episode: EpisodeIn


class Listed(Strict):
    series: Segment
    episodes: Annotated[int, Field(ge=0)]
    # False when Drive has no folder of that name yet.
    found: bool


class SyncReport(Strict):
    """The end of the worker's round: what it listed, what is gone from Drive, or why it failed."""

    status: SyncStatusValue
    error: Annotated[str, StringConstraints(max_length=2000)] | None = None
    listed: Annotated[list[Listed], Field(max_length=40)] = []
    removed: Annotated[
        list[Annotated[str, StringConstraints(min_length=1, max_length=900)]],
        Field(max_length=MAX_REMOVED),
    ] = []
    remaining: Annotated[int, Field(ge=0)] = 0
    # The admin's "read Drive again" this round saw, echoed back so a newer one is kept.
    answered: datetime | None = None

    @model_validator(mode="after")
    def _fits_its_status(self) -> Self:
        if (self.status == "failed") != bool(self.error):
            raise ValueError("a failed round says why, and only a failed round does")
        if self.status == "failed" and (self.removed or self.listed):
            raise ValueError("a failed round lists and removes nothing")
        if (self.status == "partial") != bool(self.remaining):
            raise ValueError("a partial round says how many episodes are left, and only it does")
        return self


class WorkerState(BaseModel):
    """What the worker needs before it lists Drive: what the site holds and whether to hurry."""

    episodes: dict[str, str]
    requested: bool
    requested_at: datetime | None
    checked_at: datetime | None
    status: SyncStatusValue | None


class Ack(BaseModel):
    ok: Literal[True] = True


class SyncView(BaseModel):
    """The line above the scripts: when Drive was last read and what came of it."""

    checked_at: datetime | None
    synced_at: datetime | None
    status: SyncStatusValue | None
    error: str | None
    requested_at: datetime | None
    listed: list[Listed]
    remaining: int
    episodes: int


class Facet(BaseModel):
    name: str
    count: int


class DocOut(BaseModel):
    name: str
    bytes: int
    url: str | None


class SiteVideo(BaseModel):
    """The video of the same slug on the site, when the episode was imported."""

    title: str
    stage: str
    # Dropped by the owner, on YouTube, on YouTube but not public yet, or still being made.
    state: Literal["published", "scheduled", "working", "dropped"]
    youtube_video_id: str | None
    youtube_publish_at: datetime | None


class EpisodeOut(BaseModel):
    path: str
    series: str
    category: str
    code: str
    slug: str
    folder_url: str | None
    modified_at: datetime | None
    synced_at: datetime
    files: int
    bytes: int
    # Which of the named parts the episode folder holds (PART_FOLDERS), for the page's pills.
    has: list[PartKind]
    parts: list[EpisodePart]
    docs: list[DocOut]
    site: SiteVideo | None


class ScriptPage(BaseModel):
    sync: SyncView
    series: list[Facet]
    # The picked series' categories; empty until a series is picked.
    categories: list[Facet]
    items: list[EpisodeOut]
    total: int
    page: int
    page_size: int


class DocText(BaseModel):
    path: str
    name: str
    text: str
