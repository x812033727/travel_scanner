"""HTTP surface of /admin/videos. Operator-only: readers never reach it.

``tool_router`` is what the local pipeline calls with its video tool token, through the web
routes under apps/web/app/api/video/reviews: report a video's state, upload a preview in parts,
submit something for review, and read back the owner's decisions. ``admin_router`` is the page:
the owner lists the videos, opens one, watches its previews and decides, chooses the languages to
add after the final cut, asks for a dub the worker gave up to be made again, or drops the video,
and deletes one already dropped.
"""

from __future__ import annotations

import asyncio
import shutil
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import AwareDatetime
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.service import load_runtime_settings
from app.auth.service import (
    effective_admin_capabilities,
    require_admin_step_up,
    require_capability,
    user_is_suspended,
)
from app.db import get_session
from app.infra import enforce_named_rate_limit, get_redis
from app.models import AdminAuditLog, User, VideoToolToken
from app.problems import AppError
from app.providers.usage_meter import GEMINI_SPEECH_PROVIDER, azure_speech_usage_snapshot
from app.video_media.admin_api import media_store
from app.video_media.settings import get_media_settings
from app.video_reviews import admin_deletion, dub_retry, tool_files
from app.video_reviews import admin_package_zip as package_zip_module
from app.video_reviews import admin_service as service
from app.video_reviews import shelf as shelf_rules
from app.video_reviews.clips import SubmittedReview
from app.video_reviews.schemas import (
    SERIES_SLUG_PATTERN,
    BrowseState,
    CategoryFilter,
    CategoryIn,
    DecisionIn,
    DropIn,
    DubLocale,
    DubLocalesIn,
    FinalRenewalIn,
    FinalRenewalState,
    LocalesIn,
    PartOut,
    ProjectDeletedOut,
    ProjectIn,
    ProjectOut,
    ProjectPage,
    ProjectSummary,
    ReviewOut,
    ShelfFilter,
    VideoFormat,
    YoutubeIn,
)
from app.video_reviews.storage import PART_BYTES, ReviewStore, StorageRefused
from app.video_reviews.store_view import ReviewStoreView
from app.video_shorts.schemas import ShortsFilter, ShortsState
from app.video_speech.admin_api import VideoTool

Session = Annotated[AsyncSession, Depends(get_session)]
ContentReader = Annotated[User, Depends(require_capability("content.read"))]
ContentManager = Annotated[User, Depends(require_capability("content.manage"))]

tool_router = APIRouter(prefix="/video/reviews", tags=["video reviews (pipeline)"])
# A tool reading its own attachments back (review-files): generous, but not unbounded.
DOWNLOADS_PER_HOUR = 600
admin_router = APIRouter(prefix="/admin/videos", tags=["admin video reviews"])


async def _store(session: AsyncSession) -> ReviewStore:
    return service.review_store(await load_runtime_settings(session))


@tool_router.put("/{slug}", response_model=ProjectOut)
async def report_project(
    slug: str, payload: ProjectIn, tool: VideoTool, session: Session
) -> ProjectOut:
    _ = tool
    return await service.upsert_project(session, await _store(session), slug, payload)


@tool_router.get("/{slug}", response_model=ProjectOut)
async def read_project(slug: str, tool: VideoTool, session: Session) -> ProjectOut:
    """The owner's decisions, for `review-pull`."""
    _ = tool
    return await service.project_view(session, slug)


@tool_router.put("/{slug}/files/{sha256}", response_model=PartOut)
async def upload_part(
    slug: str,
    sha256: str,
    request: Request,
    tool: VideoTool,
    session: Session,
    part: Annotated[int, Query(ge=0, le=10_000)],
    parts: Annotated[int, Query(ge=1, le=10_000)],
    size: Annotated[int, Query(ge=1)],
) -> PartOut:
    _ = tool
    body = await request.body()
    if len(body) > PART_BYTES:
        raise AppError(413, "video_review_part_too_large", f"每一段最多 {PART_BYTES} 位元組")
    store = await _store(session)
    try:
        result = store.put_part(slug, sha256, index=part, count=parts, size=size, data=body)
    except StorageRefused as error:
        raise AppError(error.status, error.code, error.detail) from error
    return PartOut(received=result.received, complete=result.complete)


@tool_router.get("/{slug}/files/{sha256}")
async def read_file(slug: str, sha256: str, tool: VideoTool, session: Session) -> FileResponse:
    """A file a pending or approved review of this video lists, for ``review-files`` (byte
    ranges, never cached); a rejected or superseded review's files stay unreadable."""
    await enforce_named_rate_limit(
        "video_review_download", str(tool.id), limit=DOWNLOADS_PER_HOUR, window_seconds=3600
    )
    path, content_type = await tool_files.file_for_tool(
        session, await _store(session), slug, sha256
    )
    return FileResponse(
        path,
        media_type=content_type,
        headers={
            "Cache-Control": "private, no-store",
            "ETag": f'"{sha256}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


async def _tool_owner_with_capability(
    session: AsyncSession, tool: VideoToolToken, capability: str
) -> User:
    """Resolve the active owner who created a video tool token and check ``capability``."""
    user = await session.get(User, tool.created_by_user_id) if tool.created_by_user_id else None
    if user is None:
        raise AppError(
            403,
            "video_tool_token_owner_missing",
            "這個影片工具權杖找不到建立它的帳號，不能代為執行管理員操作；請在後台操作",
        )
    if user_is_suspended(user):
        raise AppError(
            403,
            "video_tool_token_owner_suspended",
            "建立這個影片工具權杖的帳號已被停用，不能代為執行管理員操作",
        )
    capabilities = await effective_admin_capabilities(session, user)
    if capability not in capabilities:
        raise AppError(
            403,
            "admin_capability_required",
            "建立這個影片工具權杖的帳號沒有這項操作權限",
        )
    return user


@tool_router.post("/{slug}/reviews", response_model=ReviewOut, status_code=201)
async def submit(
    slug: str, payload: SubmittedReview, tool: VideoTool, session: Session
) -> ReviewOut:
    # SubmittedReview is ReviewIn with room for an upload package's clip_ files (clips.py).
    return await service.submit_review(session, await _store(session), slug, payload, tool)


@tool_router.post("/{slug}/reviews/{review_id}/decision", response_model=ReviewOut)
async def tool_decide(
    slug: str, review_id: UUID, payload: DecisionIn, tool: VideoTool, session: Session
) -> ReviewOut:
    """Record a review decision on behalf of the owner who created this video tool token.

    Follows ``tool_retry_dub``: requires the token's creator to still exist, not be suspended,
    and hold ``content.manage``; every service refusal still applies and an audit row names the
    token.
    """
    user = await _tool_owner_with_capability(session, tool, "content.manage")
    result = await service.decide(session, slug, review_id, user, payload)
    session.add(
        AdminAuditLog(
            actor_user_id=user.id,
            action="video_tool_review_decision",
            target=f"video_review:{result.id}",
            metadata_json={
                "slug": slug,
                "gate": result.gate,
                "status": result.status,
                "tool_token_id": str(tool.id),
            },
        )
    )
    await session.commit()
    return result


@tool_router.put("/{slug}/languages", response_model=ProjectOut)
async def tool_set_languages(
    slug: str, payload: LocalesIn, tool: VideoTool, session: Session
) -> ProjectOut:
    """Set a video's language choices on behalf of the owner who created this video tool token."""
    user = await _tool_owner_with_capability(session, tool, "content.manage")
    result = await service.set_locales(session, slug, user, payload)
    session.add(
        AdminAuditLog(
            actor_user_id=user.id,
            action="video_tool_locales_set",
            target=f"video_project:{slug}",
            metadata_json={
                "slug": slug,
                "locales": {
                    locale: choice.model_dump() for locale, choice in payload.locales.items()
                },
                "tool_token_id": str(tool.id),
            },
        )
    )
    await session.commit()
    return result


@admin_router.get("", response_model=list[ProjectSummary])
async def list_videos(
    user: ContentReader,
    session: Session,
    format: VideoFormat | None = None,
    series: Annotated[str | None, Query(pattern=SERIES_SLUG_PATTERN)] = None,
    shorts: ShortsFilter | None = None,
    state: ShortsState | None = None,
    limit: Annotated[int | None, Query(ge=1, le=service.LIST_LIMIT)] = None,
    before: AwareDatetime | None = None,
) -> list[ProjectSummary]:
    """The videos, newest first; format or series narrows them (docs/videos/SERIES.md).
    ``shorts=exclude`` leaves the Shorts out, ``shorts=only`` keeps only them, where ``state``
    keeps one state and ``limit`` and ``before`` page through it (docs/videos/SHORTS.md)."""
    _ = user
    if state is not None and shorts != "only":
        raise AppError(422, "video_shorts_state_needs_only", "state 只能跟 shorts=only 一起用")
    # The page is opened a few times a day: enough to let go of the mp4 of a video that has been
    # on YouTube for a week (HANDS-OFF.md), without a scheduler for one rule.
    runtime = await load_runtime_settings(session)
    await service.prune_published_previews(session, service.review_store(runtime))
    return await service.list_projects(
        session,
        video_format=format,
        series_slug=series,
        shorts=shorts,
        state=state,
        limit=limit,
        before=before,
        work_dir=runtime.video_work_dir,
    )


# Declared before /{slug}, which would otherwise take "store" for a video's slug.
@admin_router.get("/store", response_model=ReviewStoreView)
async def review_store_status(user: ContentReader, session: Session) -> ReviewStoreView:
    """How full the preview store is, for the 審片空間 card on the video settings tab."""
    _ = user
    store = await _store(session)
    try:
        disk = shutil.disk_usage(store.root if store.root.exists() else store.root.parent)
        free: int | None = disk.free
        total: int | None = disk.total
    except OSError:
        free = total = None
    return ReviewStoreView(
        used_bytes=await asyncio.to_thread(store.used_bytes),
        max_total_bytes=store.max_total_bytes,
        max_file_bytes=store.max_file_bytes,
        disk_free_bytes=free,
        disk_total_bytes=total,
    )


# Declared before /{slug}, which would otherwise take "browse" for a video's slug.
@admin_router.get("/browse", response_model=ProjectPage)
async def browse_videos(
    user: ContentReader,
    session: Session,
    category: CategoryFilter | None = None,
    shelf: ShelfFilter | None = None,
    series: Annotated[str | None, Query(min_length=1, max_length=40)] = None,
    topic: Annotated[str | None, Query(min_length=1, max_length=40)] = None,
    state: BrowseState | None = None,
    q: Annotated[str | None, Query(max_length=service.BROWSE_QUERY_MAX)] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    limit: Annotated[int, Query(ge=1, le=service.BROWSE_PAGE_LIMIT)] = service.BROWSE_PAGE_SIZE,
) -> ProjectPage:
    """One page of the review tab's catalog (tutorials and dramas; the Shorts only under their
    own shelf), with the counts behind its filters (docs/videos/HANDS-OFF.md §影片分類).
    ``shelf`` is one of the two explainer shows, a category without them, or ``shorts``;
    ``series`` and ``topic`` narrow it (``none`` for the videos without one; migration 0147);
    ``category`` is the older filter, read as the shelf of the same name when no shelf is
    given. ``state`` here is not a Short's."""
    _ = user
    # Videos from before migration 0147 are filed under their show on the first look (shelf.py).
    await shelf_rules.heal(session)
    runtime = await load_runtime_settings(session)
    return await service.browse_projects(
        session,
        category=category,
        shelf_code=shelf,
        series=series,
        topic=topic,
        state=state,
        q=q,
        page=page,
        limit=limit,
        work_dir=runtime.video_work_dir,
    )


@admin_router.get("/{slug}", response_model=ProjectOut)
async def video_detail(slug: str, user: ContentReader, session: Session) -> ProjectOut:
    _ = user
    runtime = await load_runtime_settings(session)
    return await service.project_view(session, slug, runtime.video_work_dir)


@admin_router.post("/{slug}/reviews/{review_id}/decision", response_model=ReviewOut)
async def decide(
    slug: str, review_id: UUID, payload: DecisionIn, user: ContentManager, session: Session
) -> ReviewOut:
    return await service.decide(session, slug, review_id, user, payload)


@admin_router.get("/{slug}/final-renewal", response_model=FinalRenewalState)
async def final_renewal_state(
    slug: str, user: ContentManager, session: Session
) -> FinalRenewalState:
    _ = user
    return await service.final_renewal_state(session, slug)


@admin_router.post("/{slug}/final-renewal", response_model=ReviewOut, status_code=201)
async def renew_final(
    slug: str, payload: FinalRenewalIn, user: ContentManager, session: Session
) -> ReviewOut:
    return await service.renew_final(session, await _store(session), slug, user, payload)


@admin_router.post("/{slug}/drop", response_model=ProjectOut)
async def drop(slug: str, payload: DropIn, user: ContentManager, session: Session) -> ProjectOut:
    """The owner stops this video; the pipeline leaves it and its topic counts as made."""
    return await service.drop_project(session, await _store(session), slug, user, payload)


@admin_router.delete("/{slug}", response_model=ProjectDeletedOut)
async def delete_video(
    slug: str, request: Request, user: ContentManager, session: Session
) -> ProjectDeletedOut:
    """A dropped video, gone for good (admin_deletion.py); YouTube is left as it is."""
    await require_admin_step_up(request, user, "videos.delete")
    return await admin_deletion.delete_project(
        session, await _store(session), media_store(get_media_settings()), slug, user
    )


@admin_router.put("/{slug}/category", response_model=ProjectOut)
async def set_category(
    slug: str, payload: CategoryIn, user: ContentManager, session: Session
) -> ProjectOut:
    """The owner files the video under a category, or under none (null)."""
    return await service.set_category(session, slug, user, payload)


@admin_router.post("/{slug}/retry", response_model=ProjectOut)
async def retry(slug: str, user: ContentManager, session: Session) -> ProjectOut:
    """Ask the worker to resume a blocked video once on its next run."""
    return await service.retry_project(session, slug, user)


@admin_router.post("/{slug}/languages/{locale}/dub/retry", response_model=ProjectOut)
async def retry_dub(
    slug: str, locale: DubLocale, user: ContentManager, session: Session
) -> ProjectOut:
    """Ask the worker to make a skipped dub track again (docs/videos/DUBS.md §再做一次).

    Any of the eight languages a video may add (DubLocale): the worker dubs all of them since
    2026-10-20, es, pt, id, vi and th included; anything else is a 422 like any unknown
    language.

    It only records the request and reads the month's Gemini speech meter; the worker takes it
    on its next round, and the service refuses what the worker could not act on."""
    return await _request_dub_retry(session, slug, user, locale)


@tool_router.post("/{slug}/languages/{locale}/dub/retry", response_model=ProjectOut)
async def tool_retry_dub(
    slug: str, locale: DubLocale, tool: VideoTool, session: Session
) -> ProjectOut:
    """The same request from the video tool, on behalf of the owner who made the token
    (2026-11-01: daily-ai-20261029's Indonesian dub waited on the owner's click after its fix was
    deployed, while the session holding the token could not press it). Every refusal of the
    admin route applies, the speech budget check included; the audit row names the token. A
    token whose maker is gone is refused."""
    user = await session.get(User, tool.created_by_user_id) if tool.created_by_user_id else None
    if user is None:
        raise AppError(
            403,
            "video_tool_token_owner_missing",
            "這個影片工具權杖找不到建立它的帳號，不能代為要求重做配音；請在後台按「再做一次」",
        )
    return await _request_dub_retry(session, slug, user, locale, tool_token_id=tool.id)


async def _request_dub_retry(
    session: AsyncSession,
    slug: str,
    user: User,
    locale: DubLocale,
    *,
    tool_token_id: UUID | None = None,
) -> ProjectOut:
    runtime = await load_runtime_settings(session)
    limit = runtime.video_speech_gemini_monthly_character_limit
    usage = await azure_speech_usage_snapshot(get_redis(), limit, provider=GEMINI_SPEECH_PROVIDER)
    return await service.request_dub_retry(
        session,
        service.review_store(runtime),
        slug,
        user,
        locale,
        work_dir=runtime.video_work_dir,
        speech=dub_retry.SpeechRoom(
            configured=bool(runtime.hotspot_guide_gemini_api_key),
            limit=limit,
            used=usage.used,
            available=usage.available,
        ),
        **({"tool_token_id": tool_token_id} if tool_token_id is not None else {}),
    )


@admin_router.post("/{slug}/youtube", response_model=ProjectOut)
async def link_youtube(
    slug: str, payload: YoutubeIn, user: ContentManager, session: Session
) -> ProjectOut:
    """The owner uploaded the final cut in Studio: the pasted address names the video, and the
    publish time is when it goes public (docs/videos/HANDS-OFF.md §YouTube API 第一步)."""
    video_id = service.youtube_video_id(payload.url)
    if video_id is None:
        raise AppError(
            422,
            "video_youtube_url_invalid",
            "看不出影片 id：貼上 youtu.be、watch?v=、shorts 或 Studio 的網址，或 11 個字元的 id",
        )
    return await service.link_youtube(
        session, slug, user, video_id, payload.publish_at, private_only=payload.private_only
    )


@tool_router.post("/{slug}/youtube", response_model=ProjectOut)
async def tool_link_youtube(
    slug: str, payload: YoutubeIn, tool: VideoTool, session: Session
) -> ProjectOut:
    """Link an uploaded YouTube video ID on behalf of the token's owner (used by
    `mokaair-youtube-studio` MCP after uploading or syncing a video so `/admin/videos`
    transitions the project from「進行中」to「已連結」)."""
    user = await session.get(User, tool.created_by_user_id) if tool.created_by_user_id else None
    if user is None:
        raise AppError(
            403,
            "video_tool_token_owner_missing",
            "這個影片工具權杖找不到建立它的帳號，不能代為連結 YouTube 影片",
        )
    video_id = service.youtube_video_id(payload.url)
    if video_id is None:
        raise AppError(
            422,
            "video_youtube_url_invalid",
            "看不出影片 id：貼上 youtu.be、watch?v=、shorts 或 Studio 的網址，或 11 個字元的 id",
        )
    return await service.link_youtube(
        session,
        slug,
        user,
        video_id,
        payload.publish_at,
        private_only=payload.private_only,
    )


@admin_router.delete("/{slug}/youtube", response_model=ProjectOut)
async def unlink_youtube(slug: str, user: ContentManager, session: Session) -> ProjectOut:
    """The owner re-pushed a remade cut: take the old upload's link off a video that has no
    publish time yet, so the new cut can be uploaded and linked again
    (admin_service.unlink_youtube)."""
    return await service.unlink_youtube(session, slug, user)


@admin_router.put("/{slug}/languages", response_model=ProjectOut)
async def set_languages(
    slug: str, payload: LocalesIn, user: ContentManager, session: Session
) -> ProjectOut:
    """The language panel (docs/videos/LANGUAGES.md): which languages to add after the final cut
    and what of each; an empty choice means only Traditional Chinese."""
    return await service.set_locales(session, slug, user, payload)


@admin_router.put("/{slug}/dubs", response_model=ProjectOut)
async def set_dubs(
    slug: str, payload: DubLocalesIn, user: ContentManager, session: Session
) -> ProjectOut:
    """The dub checkboxes of a page from before the language panel; kept until that page is
    replaced (docs/videos/LANGUAGES.md)."""
    return await service.set_dub_locales(session, slug, user, payload)


@admin_router.get("/{slug}/download")
async def download_final(slug: str, user: ContentManager, session: Session) -> FileResponse:
    """A compilation's 1080p cut, streamed from the worker's volume with byte ranges
    (docs/videos/BINGE.md); the review store holds only its 720p preview."""
    _ = user
    runtime = await load_runtime_settings(session)
    path = await service.download_path(session, runtime.video_work_dir, slug)
    return FileResponse(
        path,
        media_type="video/mp4",
        filename=f"{slug}.mp4",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@admin_router.get("/{slug}/package")
async def package_check(
    slug: str,
    file: Annotated[list[str], Query()],
    user: ContentManager,
    session: Session,
) -> dict[str, Any]:
    """Whether ``package.zip`` with the same entries can be made, asked by the page before it
    hands the link to the browser: ``ok``, the ``missing`` files with ``reason`` (``gone`` or
    ``not_shown``), ``bytes`` and the ``drive_folder`` holding the video when backed up."""
    _ = user
    entries = package_zip_module.parse_entries(file)
    return await service.package_check_for_admin(session, await _store(session), slug, entries)


@admin_router.get("/{slug}/package.zip")
async def package_zip(
    slug: str,
    file: Annotated[list[str], Query()],
    user: ContentManager,
    session: Session,
) -> StreamingResponse:
    """A manual upload package as one stored zip, each entry named by the page
    (``file=<sha256>:<name>``), streamed straight from the review store."""
    _ = user
    entries = package_zip_module.parse_entries(file)
    files = await service.package_files_for_admin(session, await _store(session), slug, entries)
    return StreamingResponse(
        package_zip_module.stream_zip(files, prefix=slug),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{slug}-upload.zip"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@admin_router.get("/{slug}/files/{sha256}")
async def video_file(slug: str, sha256: str, user: ContentReader, session: Session) -> FileResponse:
    """A preview, with byte ranges so the player can seek; never cached outside the browser."""
    _ = user
    path, content_type = await service.file_for_admin(session, await _store(session), slug, sha256)
    return FileResponse(
        path,
        media_type=content_type,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )
