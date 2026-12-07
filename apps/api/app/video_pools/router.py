from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.service import require_capability
from app.db import get_session
from app.models import User
from app.video_pools import admin_sync, catalog
from app.video_pools.schemas import (
    CorePage,
    CoreStatus,
    EpisodePage,
    EpisodeStatus,
    ExpansionPage,
    PoolBundle,
    PoolOverview,
    SeriesKey,
    SeriesUpload,
    SyncReport,
    SyncView,
    ThemeDetail,
    ThemePage,
    ThemeSort,
    ThemeStatus,
    WorkerSyncState,
)
from app.video_speech.admin_api import VideoTool

ContentReader = Annotated[User, Depends(require_capability("content.read"))]
ContentManager = Annotated[User, Depends(require_capability("content.manage"))]
Session = Annotated[AsyncSession, Depends(get_session)]
router = APIRouter(prefix="/admin/video-pools", tags=["admin-video-pools"])


async def current_bundle(session: Session) -> PoolBundle:
    return await admin_sync.current_bundle(session)


Bundle = Annotated[PoolBundle, Depends(current_bundle)]


@router.get("", response_model=PoolOverview)
async def get_pools(_user: ContentReader, bundle: Bundle) -> PoolOverview:
    return catalog.overview(bundle)


@router.get("/drive-sync", response_model=SyncView)
async def get_drive_sync(_user: ContentReader, session: Session) -> SyncView:
    """Where the pools on this page come from, and when the worker last read Google Drive."""
    return await admin_sync.view(session)


@router.post("/drive-sync", response_model=SyncView)
async def request_drive_sync(user: ContentManager, session: Session) -> SyncView:
    """Ask the worker to read Google Drive again on its next round; it only reads, never writes."""
    return await admin_sync.request_sync(session, user)


# The video worker's side, with its video tool token through apps/web/app/api/video/pools/sync.
# It sits on this router so the pools stay one module; no admin cookie reaches it.
@router.get("/drive-sync/worker", response_model=WorkerSyncState)
async def worker_drive_sync(_tool: VideoTool, session: Session) -> WorkerSyncState:
    return await admin_sync.worker_state(session)


@router.post("/drive-sync/worker/{series}", response_model=WorkerSyncState)
async def upload_drive_series(
    upload: SeriesUpload, series: SeriesKey, tool: VideoTool, session: Session
) -> WorkerSyncState:
    return await admin_sync.upload_series(session, tool, series, upload)


@router.post("/drive-sync/worker", response_model=WorkerSyncState)
async def report_drive_sync(
    report: SyncReport, tool: VideoTool, session: Session
) -> WorkerSyncState:
    return await admin_sync.record_report(session, tool, report)


@router.get("/{series}/themes", response_model=ThemePage)
async def get_themes(
    _user: ContentReader,
    bundle: Bundle,
    series: SeriesKey,
    status: Annotated[ThemeStatus, Query()] = "producible",
    category: Annotated[str | None, Query(max_length=100)] = None,
    min_score: Annotated[float | None, Query(ge=1, le=10)] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    sort: Annotated[ThemeSort, Query()] = "rank",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> ThemePage:
    return catalog.list_themes(
        bundle,
        series,
        status=status,
        category=category,
        min_score=min_score,
        q=q,
        sort=sort,
        page=page,
        page_size=page_size,
    )


@router.get("/{series}/cores", response_model=CorePage)
async def get_cores(
    _user: ContentReader,
    bundle: Bundle,
    series: SeriesKey,
    status: Annotated[CoreStatus, Query()] = "passing",
    category: Annotated[str | None, Query(max_length=100)] = None,
    min_score: Annotated[float | None, Query(ge=1, le=10)] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    sort: Annotated[ThemeSort, Query()] = "rank",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> CorePage:
    return catalog.list_cores(
        bundle,
        series,
        status=status,
        category=category,
        min_score=min_score,
        q=q,
        sort=sort,
        page=page,
        page_size=page_size,
    )


@router.get("/{series}/themes/{theme_id}", response_model=ThemeDetail)
async def get_theme(
    _user: ContentReader,
    bundle: Bundle,
    series: SeriesKey,
    theme_id: Annotated[str, Path(max_length=40, pattern=r"^[A-Za-z0-9_-]+$")],
) -> ThemeDetail:
    return catalog.theme_detail(bundle, series, theme_id)


@router.get("/{series}/expansions", response_model=ExpansionPage)
async def get_expansions(_user: ContentReader, bundle: Bundle, series: SeriesKey) -> ExpansionPage:
    return catalog.expansions(bundle, series)


@router.get("/{series}/episodes", response_model=EpisodePage)
async def get_episodes(
    _user: ContentReader,
    session: Session,
    bundle: Bundle,
    series: SeriesKey,
    status: Annotated[EpisodeStatus, Query()] = "published",
    q: Annotated[str | None, Query(max_length=200)] = None,
) -> EpisodePage:
    return await catalog.episodes(session, bundle, series, status=status, q=q)
