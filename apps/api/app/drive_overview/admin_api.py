"""HTTP surface of /admin/drive (app/drive_overview/admin_service.py).

Anyone who reads content may look; asking the worker to read Drive again needs
``content.manage``. The worker's two routes take its video tool token, through
apps/web/app/api/video/drive/sync, never an admin session.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.service import require_capability
from app.db import get_session
from app.drive_overview import admin_service as service
from app.drive_overview.schemas import (
    Ack,
    DriveOverview,
    DriveSummary,
    OverviewReport,
    SyncLine,
    WorkerState,
)
from app.models import User
from app.video_speech.admin_api import VideoTool

ContentReader = Annotated[User, Depends(require_capability("content.read"))]
ContentManager = Annotated[User, Depends(require_capability("content.manage"))]
Session = Annotated[AsyncSession, Depends(get_session)]
router = APIRouter(prefix="/admin/drive", tags=["admin-drive"])


@router.get("", response_model=DriveOverview)
async def get_overview(_user: ContentReader, session: Session) -> DriveOverview:
    """The backups, rules, index sheets and database dumps on Drive as last read."""
    return await service.overview(session)


@router.get("/summary", response_model=DriveSummary)
async def get_summary(_user: ContentReader, session: Session) -> DriveSummary:
    """The dashboard's card: the numbers without the lists."""
    return await service.summary(session)


@router.post("/sync", response_model=SyncLine)
async def request_sync(user: ContentManager, session: Session) -> SyncLine:
    return await service.request_sync(session, user)


@router.get("/sync/worker", response_model=WorkerState)
async def worker_state(_tool: VideoTool, session: Session) -> WorkerState:
    return await service.worker_state(session)


@router.post("/sync/worker", response_model=Ack)
async def worker_report(report: OverviewReport, tool: VideoTool, session: Session) -> Ack:
    await service.record_report(session, tool, report)
    return Ack()
