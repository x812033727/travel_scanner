from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.service import require_capability
from app.db import get_session
from app.models import User
from app.video_scripts import service
from app.video_scripts.schemas import (
    Ack,
    DocName,
    DocText,
    EpisodeUpload,
    ScriptPage,
    SyncReport,
    SyncView,
    WorkerState,
)
from app.video_speech.admin_api import VideoTool

ContentReader = Annotated[User, Depends(require_capability("content.read"))]
ContentManager = Annotated[User, Depends(require_capability("content.manage"))]
Session = Annotated[AsyncSession, Depends(get_session)]
router = APIRouter(prefix="/admin/video-scripts", tags=["admin-video-scripts"])


@router.get("", response_model=ScriptPage)
async def get_scripts(
    _user: ContentReader,
    session: Session,
    series: Annotated[str | None, Query(max_length=200)] = None,
    category: Annotated[str | None, Query(max_length=200)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> ScriptPage:
    """The episode folders on Google Drive as the worker last listed them, newest change first."""
    return await service.page(
        session, series=series, category=category, q=q, page=page, page_size=page_size
    )


@router.get("/document", response_model=DocText)
async def get_document(
    _user: ContentReader,
    session: Session,
    path: Annotated[str, Query(min_length=1, max_length=900)],
    name: Annotated[DocName, Query()],
) -> DocText:
    """One text of an episode: its script, brief or a review note."""
    return await service.document(session, path, name)


@router.get("/drive-sync", response_model=SyncView)
async def get_drive_sync(_user: ContentReader, session: Session) -> SyncView:
    return await service.view(session)


@router.post("/drive-sync", response_model=SyncView)
async def request_drive_sync(user: ContentManager, session: Session) -> SyncView:
    """Ask the worker to list Google Drive again on its next round; it only reads, never writes."""
    return await service.request_sync(session, user)


# The video worker's side, with its video tool token through apps/web/app/api/video/scripts/sync.
# No admin cookie reaches it.
@router.get("/drive-sync/worker", response_model=WorkerState)
async def worker_drive_sync(_tool: VideoTool, session: Session) -> WorkerState:
    return await service.worker_state(session)


@router.post("/drive-sync/worker/episode", response_model=Ack)
async def upload_drive_episode(upload: EpisodeUpload, tool: VideoTool, session: Session) -> Ack:
    await service.upload_episode(session, tool, upload)
    return Ack()


@router.post("/drive-sync/worker", response_model=Ack)
async def report_drive_sync(report: SyncReport, tool: VideoTool, session: Session) -> Ack:
    await service.record_report(session, tool, report)
    return Ack()
