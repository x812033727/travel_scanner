"""HTTP surface of the video automation settings.

``admin_router`` is the settings tab on /admin/videos: anyone who reviews videos can read it,
only an admin who manages settings can change it, since it chooses paid models and budgets.
``tool_router`` is how the worker (or the owner's own copy of the tool) reads the same values
with a video tool token, through apps/web/app/api/video/automation.
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
from typing import Annotated, Any
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.service import load_runtime_settings
from app.ai.jev import (
    VENDOR_MAX_REQUEST_TOKENS,
    JevError,
    JevOutcomeUncertain,
    JevRequestInvalid,
    JevRequestTooLarge,
)
from app.auth.service import require_capability
from app.db import get_session
from app.infra import enforce_named_rate_limit, get_redis
from app.models import User, VideoToolToken
from app.problems import AppError, app_error_handler
from app.video_automation import daily_briefs, retired, run_jobs, slides_requests, story_progress
from app.video_automation import messages as drama_messages
from app.video_automation import requests as drama_requests
from app.video_automation import series as drama_series
from app.video_automation import settings as service
from app.video_automation.ai import StageFailed, run_stage
from app.video_automation.judge import (
    JudgeOutlineIn,
    JudgePolicyIn,
    OutlinePick,
    PolicyVerdict,
    judge_outline,
    judge_policy,
)
from app.video_automation.messages import MessageRefused
from app.video_automation.models import DOC_KINDS
from app.video_automation.requests import RequestRefused
from app.video_automation.schemas import (
    MESSAGE_SUBJECT_PATTERN,
    BingeQuoteOut,
    DailyBriefRequestOut,
    DailyBriefRequestsOut,
    DramaRequestIn,
    DramaRequestOut,
    DramaRequestsOut,
    DramaRequestStart,
    MessageAnswerIn,
    MessageAnswerOut,
    MessageIn,
    MessageJobOut,
    MessageOut,
    MessagesOut,
    NextDailyBriefRequestOut,
    NextDramaRequestOut,
    NextSlidesRequestOut,
    SeriesAction,
    SeriesActionOut,
    SeriesBeatsRead,
    SeriesCompilationStartIn,
    SeriesCompilationStartOut,
    SeriesContextOut,
    SeriesDocDecisionIn,
    SeriesDocEditIn,
    SeriesDocOut,
    SeriesDocSubmitIn,
    SeriesEpisodeEditIn,
    SeriesEpisodeOut,
    SeriesEpisodeRecapIn,
    SeriesEpisodeStartIn,
    SeriesEpisodeStartOut,
    SeriesIn,
    SeriesJobOut,
    SeriesKind,
    SeriesListOut,
    SeriesOut,
    SeriesPatch,
    SeriesSummary,
    SeriesWithdrawnOut,
    SettingsSave,
    SettingsView,
    SettingsWrite,
    SlidesRequestIn,
    SlidesRequestOut,
    SlidesRequestsOut,
    StageJobIn,
    StageJobOut,
    StageModelsWrite,
    StagePromptsOut,
    StageRunIn,
    StageRunOut,
    TopicsOut,
    VisualTier,
)
from app.video_automation.series import SeriesRefused
from app.video_automation.stories import import_story_rows
from app.video_automation.topics import gather_topics
from app.video_budget import service as pilot_budget
from app.video_media.jobs import MediaJobFailed, key_for, series_image_vendor
from app.video_reviews.admin_service import LIST_LIMIT, list_projects, review_store
from app.video_reviews.schemas import ProjectSummary, VideoFormat
from app.video_reviews.storage import ReviewStore
from app.video_shorts.schemas import ShortsFilter, ShortsState
from app.video_speech.admin_api import VideoTool, jev_outcome_uncertain_response
from app.video_speech.checking import CheckUnavailable

# A whole video is a few dozen stage calls; this only stops a runaway loop.
RUNS_PER_HOUR = 120
TOPIC_LOOKUPS_PER_HOUR = 12
# The worker asks every few minutes; this only stops a runaway loop.
REQUEST_CALLS_PER_HOUR = 240
SERIES_CALLS_PER_HOUR = 240
# Two Jev judgements per video at most; this only stops a runaway loop.
JUDGE_CALLS_PER_HOUR = 60
# The request that carries a compiled stories.json to the import: nearly three times the 1.4 MB
# a hundred stories take now (docs/videos/STORY.md), since the file grows with what the fact
# checkers leave each story. It stays under the 5 MiB the site's relay and this API take by
# default (API_PROXY_MAX_BODY_BYTES, API_MAX_REQUEST_BYTES; nginx's client_max_body_size is 6m),
# so a file over it is refused here, by name, rather than by a nameless 413 on the way.
STORY_IMPORT_MAX_BYTES = 4 * 1024 * 1024
PILOT_JEV_MODEL = "jev-1.13.0"
# Keep the published $0.042/M input-token rate in decimal form; app.ai.jev's float
# constant is for approximate reporting and would add a rounding artifact to the hold.
PILOT_JEV_USD_PER_INPUT_TOKEN = Decimal("0.042") / Decimal(1_000_000)
PILOT_JEV_MAX_USD = Decimal(VENDOR_MAX_REQUEST_TOKENS) * PILOT_JEV_USD_PER_INPUT_TOKEN

admin_router = APIRouter(prefix="/admin/video-automation", tags=["admin video automation"])
tool_router = APIRouter(prefix="/video/automation", tags=["video automation (pipeline)"])
Session = Annotated[AsyncSession, Depends(get_session)]
ContentReader = Annotated[User, Depends(require_capability("content.read"))]
ContentManager = Annotated[User, Depends(require_capability("content.manage"))]
SettingsManager = Annotated[User, Depends(require_capability("settings.manage"))]


class ToolSettingsView(SettingsWrite):
    updated_at: datetime | None
    durable_stage_runs: bool = True


async def _pilot_jev_call[JudgeResult: (OutlinePick, PolicyVerdict)](
    session: AsyncSession,
    runtime: Any,
    *,
    slug: str,
    kind: str,
    payload: BaseModel,
    invoke: Callable[[Callable[[dict[str, Any]], Awaitable[None]] | None], Awaitable[JudgeResult]],
) -> JudgeResult:
    """Reserve a pilot's worst-case Jev input before sending, then settle reported tokens.

    A canonical source hash gives a repeated exact request the same operation ID. A lost
    answer cannot be sent again under a new charge until the operator reconciles it.
    """
    if not pilot_budget.is_pilot(slug):
        return await invoke(None)
    if runtime.jev_model != PILOT_JEV_MODEL:
        raise AppError(
            409, "video_budget_price_unknown", "試作影片目前使用的 Jev 模型沒有已核對的價格"
        )
    if not runtime.jev_configured:
        raise AppError(503, "provider_unavailable", "Jev 尚未設定")
    source = json.dumps(
        {"kind": kind, "payload": payload.model_dump(mode="json")},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    operation_id = f"jev:{kind}:{sha256(source.encode('utf-8')).hexdigest()}"
    receipt = await pilot_budget.reserve(
        session,
        slug=slug,
        operation_id=operation_id,
        category="jev",
        provider="typesafe",
        model=runtime.jev_model,
        max_usd=PILOT_JEV_MAX_USD,
    )
    if receipt is None or not receipt.dispatch_allowed:
        raise AppError(
            409, "video_budget_operation_reused", "同一份 Jev 請求已有收據，不能重複送出"
        )
    settled = False
    released = False

    async def settle_usage(usage: dict[str, Any]) -> None:
        nonlocal settled
        input_tokens = usage.get("input_tokens")
        if type(input_tokens) is not int or not 0 < input_tokens <= VENDOR_MAX_REQUEST_TOKENS:
            raise AppError(502, "video_budget_usage_unknown", "Jev 回覆缺少可核對的輸入 token 用量")
        await pilot_budget.settle(
            session,
            slug=slug,
            operation_id=operation_id,
            actual_usd=Decimal(input_tokens) * PILOT_JEV_USD_PER_INPUT_TOKEN,
        )
        settled = True

    try:
        return await invoke(settle_usage)
    except (CheckUnavailable, JevRequestTooLarge):
        # These are proven local refusals. A plain JevRequestInvalid may be an HTTP
        # 400/422 from the vendor after dispatch, with no proof it was unbilled.
        if not settled:
            await pilot_budget.release(
                session,
                slug=slug,
                operation_id=operation_id,
                reason="request_refused_before_dispatch",
            )
            released = True
        raise
    finally:
        if not settled and not released:
            await pilot_budget.mark_uncertain(session, slug=slug, operation_id=operation_id)


@admin_router.get("/settings", response_model=SettingsView)
async def get_video_automation_settings(user: ContentReader, session: Session) -> SettingsView:
    _ = user
    return await service.settings_view(session)


async def _save(session: AsyncSession, user: User, payload: SettingsWrite) -> SettingsView:
    problems = service.settings_problems(payload, await load_runtime_settings(session))
    if problems:
        raise AppError(422, "video_automation_settings_invalid", "；".join(problems))
    return await service.update_settings(session, user, payload)


def _validated(values: dict[str, Any]) -> SettingsWrite:
    """The merged settings as a whole, or 422 naming what does not hold together.

    The bounds and the consistency rules (a shortest length above the longest, no topic
    source) live on ``SettingsWrite``; a save sends only some fields, so they can only be
    checked once what was sent lies over what is stored.
    """
    try:
        return SettingsWrite.model_validate(values)
    except ValidationError as error:
        problems = "；".join(
            f"{'.'.join(str(part) for part in problem['loc'])}: {problem['msg']}"
            if problem["loc"]
            else str(problem["msg"])
            for problem in error.errors()
        )
        raise AppError(422, "video_automation_settings_invalid", problems) from error


@admin_router.put("/settings", response_model=SettingsView)
async def put_video_automation_settings(
    payload: SettingsSave, user: SettingsManager, session: Session
) -> SettingsView:
    """Save the fields the tab sent; the rest keep their stored values (SettingsSave)."""
    current = service.settings_values(await service.settings_row(session)).model_dump()
    return await _save(session, user, _validated(payload.merged_over(current)))


@admin_router.get("/prompts", response_model=StagePromptsOut)
async def get_video_stage_prompts(user: ContentReader, session: Session) -> StagePromptsOut:
    """What each stage was last told, standing instructions included, as the worker sent it."""
    _ = user
    return StagePromptsOut(prompts=await service.stage_prompts(session))


@admin_router.put("/settings/models", response_model=SettingsView)
async def put_video_automation_models(
    payload: StageModelsWrite, user: SettingsManager, session: Session
) -> SettingsView:
    """Change only the stage models, from the AI settings page.

    The drama's models change only when the page sends them: null means the drama follows the
    tutorial's, left out keeps the stored choice (docs/videos/DRAMA-FLOW.md §一).
    """
    current = service.settings_values(await service.settings_row(session)).model_dump()
    sent = payload.model_dump()
    values = {**current, "stage_models": sent["stage_models"]}
    if "drama_stage_models" in payload.model_fields_set:
        values["drama"] = {**current["drama"], "drama_stage_models": sent["drama_stage_models"]}
    return await _save(session, user, _validated(values))


@tool_router.get("/settings", response_model=ToolSettingsView)
async def get_tool_video_automation_settings(tool: VideoTool, session: Session) -> ToolSettingsView:
    _ = tool
    row = await service.settings_row(session)
    await session.commit()
    return ToolSettingsView(**service.settings_values(row).model_dump(), updated_at=row.updated_at)


@tool_router.post("/judge/outline", response_model=OutlinePick)
async def judge_video_outline(
    payload: JudgeOutlineIn, request: Request, tool: VideoTool, session: Session
) -> OutlinePick | JSONResponse:
    """Jev chooses among a brief's outlines against the channel's stance; one Jev call."""
    await enforce_named_rate_limit(
        "video_judge", str(tool.id), limit=JUDGE_CALLS_PER_HOUR, window_seconds=3600
    )
    row = await service.settings_row(session)
    await session.commit()
    stance = (row.channel_stance or "").strip()
    if not row.auto_pick_outline or not stance:
        raise AppError(
            409,
            "video_judge_not_enabled",
            "頻道立場還是空白，或「由 Jev 挑大綱」關著；大綱照舊等站主",
        )
    runtime = await load_runtime_settings(session)
    try:
        return await _pilot_jev_call(
            session,
            runtime,
            slug=payload.slug,
            kind="outline",
            payload=payload,
            invoke=lambda on_usage: judge_outline(
                runtime,
                get_redis(),
                stance,
                payload.brief,
                payload.options,
                session=session,
                slug=payload.slug,
                on_usage=on_usage,
            ),
        )
    except CheckUnavailable as error:
        raise AppError(error.status, error.code, error.detail) from error
    except JevRequestInvalid as error:
        raise AppError(422, "video_judge_invalid", f"Jev 拒絕這個問題（{error}）") from error
    except JevOutcomeUncertain as error:
        return await jev_outcome_uncertain_response(request, error)
    except (JevError, httpx.HTTPError) as error:
        raise AppError(502, "video_judge_upstream_failed", "Jev 暫時無法判斷") from error


@tool_router.post("/judge/policy", response_model=PolicyVerdict)
async def judge_video_policy(
    payload: JudgePolicyIn, request: Request, tool: VideoTool, session: Session
) -> PolicyVerdict | JSONResponse:
    """Jev judges a final cut's narration against the stance (the quality check's policy item)."""
    await enforce_named_rate_limit(
        "video_judge", str(tool.id), limit=JUDGE_CALLS_PER_HOUR, window_seconds=3600
    )
    row = await service.settings_row(session)
    await session.commit()
    stance = (row.channel_stance or "").strip()
    if not stance:
        raise AppError(409, "video_judge_not_enabled", "頻道立場還是空白，Jev 沒有依據可以判斷")
    runtime = await load_runtime_settings(session)
    try:
        return await _pilot_jev_call(
            session,
            runtime,
            slug=payload.slug,
            kind="policy",
            payload=payload,
            invoke=lambda on_usage: judge_policy(
                runtime,
                get_redis(),
                stance,
                payload.viewpoint,
                payload.script,
                session=session,
                slug=payload.slug,
                on_usage=on_usage,
            ),
        )
    except CheckUnavailable as error:
        raise AppError(error.status, error.code, error.detail) from error
    except JevRequestInvalid as error:
        raise AppError(422, "video_judge_invalid", f"Jev 拒絕這個問題（{error}）") from error
    except JevOutcomeUncertain as error:
        return await jev_outcome_uncertain_response(request, error)
    except (JevError, httpx.HTTPError) as error:
        raise AppError(502, "video_judge_upstream_failed", "Jev 暫時無法判斷") from error


@tool_router.post("/run", response_model=StageRunOut)
async def run_video_stage(request: StageRunIn, tool: VideoTool, session: Session) -> StageRunOut:
    """One writing stage with the model the owner chose for it; the model is not the caller's."""
    if pilot_budget.is_pilot(request.slug):
        raise AppError(
            409,
            "video_pilot_durable_required",
            "試作影片的撰稿與查核必須使用可續查的工作識別碼",
        )
    await enforce_named_rate_limit(
        "video_ai_run", str(tool.id), limit=RUNS_PER_HOUR, window_seconds=3600
    )
    # Kept before the run, and committed on its own, so a run the vendor refuses still leaves
    # the owner the prompt to read.
    await service.remember_prompt(session, request)
    await session.commit()
    row = await service.settings_row(session)
    runtime = await load_runtime_settings(session)
    try:
        return await run_stage(session, runtime, row, request, tool.id)
    except StageFailed as error:
        raise AppError(
            error.status,
            error.code,
            error.detail,
            headers={"Retry-After": error.retry_after} if error.retry_after else None,
        ) from error


@tool_router.post("/run/jobs", response_model=StageJobOut)
async def submit_video_stage_job(
    request: StageJobIn, tool: VideoTool, session: Session
) -> StageJobOut:
    """Return the same source-bound receipt on a disconnected or repeated submit."""
    try:
        return await run_jobs.submit_job(session, request, tool.id)
    except StageFailed as error:
        raise AppError(
            error.status,
            error.code,
            error.detail,
            headers={"Retry-After": error.retry_after} if error.retry_after else None,
        ) from error


@tool_router.get("/run/jobs/{job_id}", response_model=StageJobOut)
async def poll_video_stage_job(
    job_id: UUID,
    tool: VideoTool,
    session: Session,
    input_hash: Annotated[str, Query(pattern=r"^[a-f0-9]{64}$")],
) -> StageJobOut:
    """The original credential and receipt's input hash are required to adopt its result."""
    try:
        return await run_jobs.poll_job(session, job_id, tool.id, input_hash)
    except StageFailed as error:
        raise AppError(
            error.status,
            error.code,
            error.detail,
            headers={"Retry-After": error.retry_after} if error.retry_after else None,
        ) from error


@tool_router.get("/videos", response_model=list[ProjectSummary])
async def list_tool_videos(
    tool: VideoTool,
    session: Session,
    format: VideoFormat | None = None,
    shorts: ShortsFilter | None = None,
    state: ShortsState | None = None,
    limit: Annotated[int | None, Query(ge=1, le=LIST_LIMIT)] = None,
    before: AwareDatetime | None = None,
) -> list[ProjectSummary]:
    """Every video on /admin/videos, dropped ones too, so a new draft does not repeat a topic.

    The rounds that make tutorials and dramas ask with ``shorts=exclude``, so ninety days of
    Shorts do not push their videos past the cap; the Shorts round asks with ``shorts=only``
    (docs/videos/SHORTS.md)."""
    _ = tool
    if state is not None and shorts != "only":
        raise AppError(422, "video_shorts_state_needs_only", "state 只能跟 shorts=only 一起用")
    return await list_projects(
        session, video_format=format, shorts=shorts, state=state, limit=limit, before=before
    )


@tool_router.get("/topics", response_model=TopicsOut)
async def get_video_topics(tool: VideoTool, session: Session) -> TopicsOut:
    """Candidate topics for the next draft: the site's recent articles, official pages the
    news writer declined, then a web search."""
    # Retry-After lets the worker put its scheduled draft off until the window opens again
    # (flow.mjs draftWaits) instead of asking every round, which kept the window full.
    await enforce_named_rate_limit(
        "video_topics",
        str(tool.id),
        limit=TOPIC_LOOKUPS_PER_HOUR,
        window_seconds=3600,
        retry_after=True,
    )
    row = await service.settings_row(session)
    runtime = await load_runtime_settings(session)
    return await gather_topics(session, runtime, get_redis(), row)


# The owner's drama requests (docs/videos/DRAMA.md): filed on /admin/videos, claimed by the worker.


def _refused(error: RequestRefused) -> AppError:
    return AppError(error.status, error.code, error.detail)


DRAMA_OFF = "付費生圖與生片還沒開啟：先在影片審核的設定分頁「共用」打開"


async def _refuse_retired_series(session: AsyncSession, slug: str) -> None:
    """409 for a drama's own work while its line is retired (retired.py): a brand story passes,
    and an unknown slug is left to answer 404."""
    if not retired.DRAMA_LINE_RETIRED:
        return
    kind = await drama_series.series_kind(session, slug)
    if kind is not None:
        retired.refuse_drama_line(kind)


def _running_kind() -> str | None:
    """The one kind the worker still takes from the series tables; None while all are made."""
    return retired.RUNNING_SERIES_KIND if retired.DRAMA_LINE_RETIRED else None


@admin_router.get("/drama-requests", response_model=DramaRequestsOut)
async def list_drama_requests(user: ContentReader, session: Session) -> DramaRequestsOut:
    """Every request the owner filed, newest first, with the video each one became."""
    _ = user
    return DramaRequestsOut(requests=await drama_requests.list_requests(session))


@admin_router.post("/drama-requests", response_model=DramaRequestOut, status_code=201)
async def create_drama_request(
    payload: DramaRequestIn, user: ContentManager, session: Session
) -> DramaRequestOut:
    """The owner asks for a one-off drama: a one-episode series whose story bible the worker
    plans on its next round (docs/videos/DRAMA-FLOW.md §二); the answer names the series in
    ``series_slug``. Refused while the drama route is switched off, so nothing queues for a
    worker that will never take it. Refused too when the request names an image model (an
    explainer's own, or the ``image-01`` a cute preset is given) whose vendor has no key on the
    site: the first picture would fail after the planning and the script were paid for. A
    request that names none follows the settings' model and is not looked up here. Refused
    first of all because the whole line is retired (retired.py), and then for 奇聞檔案局 and
    原來如此事務所 (``cute-mystery``/``cute-cartoon``), which were made locally before the rest
    (series.WORKER_RETIRED_PRESETS)."""
    retired.refuse_drama_line()
    preset = drama_series.retired_preset_refusal(payload.style_preset)
    if preset is not None:
        raise _series_refused(preset)
    row = await service.settings_row(session)
    if not row.drama_enabled:
        raise AppError(409, "video_drama_disabled", DRAMA_OFF)
    if payload.image_model is not None:
        try:
            vendor = series_image_vendor(row, payload.image_model)
        except MediaJobFailed as error:
            raise AppError(error.status, error.code, error.detail) from error
        if not key_for(await load_runtime_settings(session), vendor):
            raise AppError(
                409,
                "video_drama_image_model_not_configured",
                f"網站還沒有 {vendor} 的金鑰，圖片模型 {payload.image_model} 畫不了這支解說；"
                f"先到 AI 設定填 {vendor} 的金鑰，或改選別的圖片模型",
            )
    try:
        return await drama_series.create_one_off(session, user, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.delete("/drama-requests/{request_id}", response_model=DramaRequestOut)
async def cancel_drama_request(
    request_id: UUID, user: ContentManager, session: Session
) -> DramaRequestOut:
    """Withdraw a request the worker has not started; a started one is dropped as a video."""
    try:
        return await drama_requests.cancel_request(session, user, request_id)
    except RequestRefused as error:
        raise _refused(error) from error


@tool_router.get("/drama-requests", response_model=DramaRequestsOut)
async def list_active_drama_requests(tool: VideoTool, session: Session) -> DramaRequestsOut:
    """The requests still queued or in the making, oldest first, so a restarted worker can
    tell which of its videos answers which request."""
    await enforce_named_rate_limit(
        "video_drama_requests", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    return DramaRequestsOut(requests=await drama_requests.list_requests(session, active_only=True))


@tool_router.get("/drama-requests/next", response_model=NextDramaRequestOut)
async def next_drama_request(tool: VideoTool, session: Session) -> NextDramaRequestOut:
    """The oldest queued request, or none: what the worker should start before a scheduled draft."""
    await enforce_named_rate_limit(
        "video_drama_requests", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    if retired.drama_line_stopped():
        return NextDramaRequestOut(request=None)
    return NextDramaRequestOut(request=await drama_requests.next_request(session))


@tool_router.post("/drama-requests/{request_id}/start", response_model=DramaRequestOut)
async def start_drama_request(
    request_id: UUID, payload: DramaRequestStart, tool: VideoTool, session: Session
) -> DramaRequestOut:
    """The worker claims a queued request for the video it is about to make."""
    await enforce_named_rate_limit(
        "video_drama_requests", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    try:
        return await drama_requests.start_request(session, tool, request_id, payload.slug)
    except RequestRefused as error:
        raise _refused(error) from error


@tool_router.post("/drama-requests/{request_id}/done", response_model=DramaRequestOut)
async def finish_drama_request(
    request_id: UUID, tool: VideoTool, session: Session
) -> DramaRequestOut:
    """The worker reports the request's video is finished and published."""
    await enforce_named_rate_limit(
        "video_drama_requests", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    try:
        return await drama_requests.finish_request(session, request_id)
    except RequestRefused as error:
        raise _refused(error) from error


# The owner's requests for a slides video of a chosen site article (docs/videos/AUTOMATION.md):
# filed on the tutorials tab of /admin/videos, claimed by the worker once it has planned the video.


@admin_router.get("/slides-requests", response_model=SlidesRequestsOut)
async def list_slides_requests(user: ContentReader, session: Session) -> SlidesRequestsOut:
    """Every request the owner filed, newest first, with what became of the video it started."""
    _ = user
    return SlidesRequestsOut(requests=await slides_requests.list_requests(session))


@admin_router.post("/slides-requests", response_model=SlidesRequestOut, status_code=201)
async def create_slides_request(
    payload: SlidesRequestIn, user: ContentManager, session: Session
) -> SlidesRequestOut:
    """The owner asks for a slides video of one published lifestyle article, made before any
    scheduled draft. Refused while the automatic drafts are switched off, so nothing queues for
    a worker that will never take it."""
    row = await service.settings_row(session)
    if not row.enabled:
        raise AppError(
            409,
            "video_automation_disabled",
            "影片自動化還沒開啟：先在影片審核的設定分頁打開「自動產生草稿」",
        )
    try:
        return await slides_requests.create_request(session, user, payload)
    except RequestRefused as error:
        raise _refused(error) from error


@admin_router.delete("/slides-requests/{request_id}", response_model=SlidesRequestOut)
async def cancel_slides_request(
    request_id: UUID, user: ContentManager, session: Session
) -> SlidesRequestOut:
    """Withdraw a request the worker has not started; a started one is dropped as a video."""
    try:
        return await slides_requests.cancel_request(session, user, request_id)
    except RequestRefused as error:
        raise _refused(error) from error


@tool_router.get("/slides-requests/next", response_model=NextSlidesRequestOut)
async def next_slides_request(tool: VideoTool, session: Session) -> NextSlidesRequestOut:
    """The oldest queued request whose article is still published, or none: what the worker
    should plan before a scheduled draft."""
    await enforce_named_rate_limit(
        "video_slides_requests", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    return NextSlidesRequestOut(request=await slides_requests.next_request(session))


@tool_router.post("/slides-requests/{request_id}/start", response_model=SlidesRequestOut)
async def start_slides_request(
    request_id: UUID, payload: DramaRequestStart, tool: VideoTool, session: Session
) -> SlidesRequestOut:
    """The worker claims a queued request for the video it has just planned."""
    await enforce_named_rate_limit(
        "video_slides_requests", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    try:
        return await slides_requests.start_request(session, tool, request_id, payload.slug)
    except RequestRefused as error:
        raise _refused(error) from error


@tool_router.post("/slides-requests/{request_id}/done", response_model=SlidesRequestOut)
async def finish_slides_request(
    request_id: UUID, tool: VideoTool, session: Session
) -> SlidesRequestOut:
    """The worker reports the request's video is finished and published."""
    await enforce_named_rate_limit(
        "video_slides_requests", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    try:
        return await slides_requests.finish_request(session, request_id)
    except RequestRefused as error:
        raise _refused(error) from error


# The daily AI and tech news brief (app/video_automation/daily_briefs.py): the server files one
# request a day from the previous day's news once the hour comes; the worker makes the video.


@admin_router.get("/daily-briefs", response_model=DailyBriefRequestsOut)
async def list_daily_briefs(user: ContentReader, session: Session) -> DailyBriefRequestsOut:
    """The latest days, newest first: queued, made, skipped with the reason, or cancelled."""
    _ = user
    return DailyBriefRequestsOut(requests=await daily_briefs.list_requests(session))


@tool_router.get("/daily-briefs/next", response_model=NextDailyBriefRequestOut)
async def next_daily_brief(tool: VideoTool, session: Session) -> NextDailyBriefRequestOut:
    """The oldest queued day, filing yesterday's first once the hour has come, or none."""
    await enforce_named_rate_limit(
        "video_daily_briefs", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    return NextDailyBriefRequestOut(request=await daily_briefs.next_request(session))


@tool_router.post("/daily-briefs/{request_id}/start", response_model=DailyBriefRequestOut)
async def start_daily_brief(
    request_id: UUID, payload: DramaRequestStart, tool: VideoTool, session: Session
) -> DailyBriefRequestOut:
    """The worker claims a queued day under the day's own slug, daily-ai-YYYYMMDD."""
    await enforce_named_rate_limit(
        "video_daily_briefs", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    try:
        return await daily_briefs.start_request(session, tool, request_id, payload.slug)
    except RequestRefused as error:
        raise _refused(error) from error


@tool_router.post("/daily-briefs/{request_id}/done", response_model=DailyBriefRequestOut)
async def finish_daily_brief(
    request_id: UUID, tool: VideoTool, session: Session
) -> DailyBriefRequestOut:
    """The worker reports the day's video confirmed for upload."""
    await enforce_named_rate_limit(
        "video_daily_briefs", str(tool.id), limit=REQUEST_CALLS_PER_HOUR, window_seconds=3600
    )
    try:
        return await daily_briefs.finish_request(session, request_id)
    except RequestRefused as error:
        raise _refused(error) from error


# A long drama series (docs/videos/SERIES.md): the owner plans it on /admin/videos, approves its
# documents, and the worker plans the documents and starts the episodes in order.


def _series_refused(error: SeriesRefused) -> AppError:
    return AppError(error.status, error.code, error.detail)


async def _series_limit(tool: VideoToolToken) -> None:
    await enforce_named_rate_limit(
        "video_series", str(tool.id), limit=SERIES_CALLS_PER_HOUR, window_seconds=3600
    )


@admin_router.get("/series", response_model=SeriesListOut)
async def list_video_series(
    user: ContentReader, session: Session, kind: SeriesKind | None = None
) -> SeriesListOut:
    """Every series, newest first; ``kind`` keeps only the long series or the one-offs."""
    _ = user
    return SeriesListOut(series=await drama_series.list_series(session, kind=kind))


@admin_router.post("/series", response_model=SeriesOut, status_code=201)
async def create_video_series(
    payload: SeriesIn, user: ContentManager, session: Session
) -> SeriesOut:
    """The owner starts a series; the worker plans its setting book on its next round. Refused
    while the line is retired (retired.py)."""
    retired.refuse_drama_line()
    row = await service.settings_row(session)
    if not row.drama_enabled:
        raise AppError(409, "video_drama_disabled", DRAMA_OFF)
    try:
        return await drama_series.create_series(session, user, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.get("/series/binge-quote", response_model=BingeQuoteOut)
async def video_series_binge_quote(
    user: ContentReader,
    session: Session,
    total_minutes: int = Query(ge=30, le=480),
    episode_minutes: int = Query(default=3, ge=1, le=8),
    visual_tier: VisualTier = "hybrid",
) -> BingeQuoteOut:
    """What a binge series of these minutes would take, before the owner presses the button
    (docs/videos/BINGE.md); declared before the slug route so the path is never a slug."""
    _ = user
    row = await service.settings_row(session)
    return drama_series.binge_quote(row, total_minutes, episode_minutes, visual_tier)


@admin_router.get("/story-preproduction", response_model=story_progress.StoryPreproductionOut)
async def video_story_preproduction(
    user: ContentReader, session: Session
) -> story_progress.StoryPreproductionOut:
    """Read authored brand-story progress without changing the finished-film count."""
    _ = user
    return await story_progress.story_preproduction(session)


@admin_router.get("/series/{slug}", response_model=SeriesOut)
async def video_series_detail(
    slug: str, user: ContentReader, session: Session, beats: SeriesBeatsRead = "full"
) -> SeriesOut:
    """The series and every episode. ``beats=summary`` keeps only the list fields of each
    episode's beats (a hundred whole story plans are over a megabyte); the default is whole."""
    _ = user
    try:
        return await drama_series.series_view(session, slug, beats=beats)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.get("/series/{slug}/episodes/{number}", response_model=SeriesEpisodeOut)
async def video_series_episode_detail(
    slug: str, number: int, user: ContentReader, session: Session
) -> SeriesEpisodeOut:
    """One episode with its whole beats: the story the owner opens on the story page."""
    _ = user
    try:
        return await drama_series.episode_detail(session, slug, number)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.patch("/series/{slug}", response_model=SeriesOut)
async def patch_video_series(
    slug: str, payload: SeriesPatch, user: ContentManager, session: Session
) -> SeriesOut:
    try:
        return await drama_series.patch_series(session, user, slug, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.delete("/series/{slug}", response_model=SeriesWithdrawnOut)
async def withdraw_video_series(
    slug: str, user: ContentManager, session: Session
) -> SeriesWithdrawnOut:
    """Withdraw a drama before the worker starts any of its episodes (a one-off at its story
    bible, a series at its documents); its queued requests are cancelled with it."""
    try:
        return await drama_series.withdraw_series(session, user, slug)
    except SeriesRefused as error:
        raise _series_refused(error) from error


def _doc_kind(kind: str) -> str:
    if kind not in DOC_KINDS:
        raise AppError(404, "video_series_doc_not_found", "沒有這種文件")
    return kind


@admin_router.post("/series/{slug}/docs/{kind}/decision", response_model=SeriesOut)
@admin_router.post("/series/{slug}/docs/{kind}/{chapter}/decision", response_model=SeriesOut)
async def decide_video_series_doc(
    slug: str,
    kind: str,
    payload: SeriesDocDecisionIn,
    user: ContentManager,
    session: Session,
    chapter: int = 0,
) -> SeriesOut:
    """Approve a document, or send it back with a note the worker rewrites it from."""
    await _refuse_retired_series(session, slug)
    try:
        return await drama_series.decide_doc(
            session,
            user,
            slug,
            _doc_kind(kind),
            chapter,
            payload.decision,
            payload.note,
            expected_version=payload.expected_version,
        )
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.put("/series/{slug}/docs/{kind}", response_model=SeriesOut)
@admin_router.put("/series/{slug}/docs/{kind}/{chapter}", response_model=SeriesOut)
async def edit_video_series_doc(
    slug: str,
    kind: str,
    payload: SeriesDocEditIn,
    user: ContentManager,
    session: Session,
    chapter: int = 0,
) -> SeriesOut:
    """The owner's own version of a document, approved at once when asked."""
    await _refuse_retired_series(session, slug)
    try:
        return await drama_series.edit_doc(session, user, slug, _doc_kind(kind), chapter, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.put("/series/{slug}/episodes/{number}", response_model=SeriesOut)
async def edit_video_series_episode(
    slug: str, number: int, payload: SeriesEpisodeEditIn, user: ContentManager, session: Session
) -> SeriesOut:
    await _refuse_retired_series(session, slug)
    try:
        return await drama_series.edit_episode(session, user, slug, number, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.post("/series/{slug}/actions/{action}", response_model=SeriesActionOut)
async def act_on_video_series(
    slug: str, action: SeriesAction, user: ContentManager, session: Session
) -> SeriesActionOut:
    await _refuse_retired_series(session, slug)
    try:
        view, detail = await drama_series.act(session, user, slug, action)
    except SeriesRefused as error:
        raise _series_refused(error) from error
    return SeriesActionOut(series=view, detail=detail)


@admin_router.post("/series/{slug}/episodes/{number}/skip", response_model=SeriesOut)
async def skip_video_series_episode(
    slug: str, number: int, user: ContentManager, session: Session
) -> SeriesOut:
    try:
        return await drama_series.skip_episode(session, user, slug, number)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.post("/series/{slug}/episodes/{number}/restore", response_model=SeriesOut)
async def restore_video_series_episode(
    slug: str, number: int, user: ContentManager, session: Session
) -> SeriesOut:
    """Bring a skipped story that never started back to ready: the way back from ``/skip``,
    for a story series only (``restore_episode`` says why)."""
    try:
        return await drama_series.restore_episode(session, user, slug, number)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.post("/series/{slug}/episodes/{number}/redo", response_model=SeriesOut)
async def redo_video_series_episode(
    slug: str, number: int, user: ContentManager, session: Session
) -> SeriesOut:
    """Make an episode again under a new video slug: a story whose video was dropped (the way
    back that ``/restore`` refuses), or an episode of a drama series, whose live video is
    dropped first; ``STORY_REDO_LIMIT`` times an episode (``redo_episode`` says why). The
    drama half is refused while its line is retired: it would drop a video nobody remakes."""
    await _refuse_retired_series(session, slug)
    try:
        return await drama_series.redo_episode(
            session, user, slug, number, review_store=lambda: _review_store(session)
        )
    except SeriesRefused as error:
        raise _series_refused(error) from error


async def _review_store(session: AsyncSession) -> ReviewStore:
    """The review area a redo drops the old video's previews from; read only when it drops."""
    return review_store(await load_runtime_settings(session))


# The brand-story backlog (docs/videos/STORY.md §企劃清單與集數列): the admin page's way to what
# the host command video-story-import does. The file's rules, the report and the audit record
# are app.video_automation.stories'; this only carries the file there and the report back.


class StoryImportIn(BaseModel):
    """A compiled stories.json and how to import it, as the host command takes them.

    ``file`` is the whole file as JSON. Anything is let through here, because the file is
    checked in one place only: whatever is wrong with it comes back in the report.
    """

    model_config = ConfigDict(extra="forbid")

    file: Any
    apply: bool = False
    limit: int | None = None


class StoryImportRowsOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    create: list[str]
    update: list[str]
    renumbered: list[str]
    unchanged: list[str]
    started: list[str]
    refused: list[str]


class StoryImportOut(BaseModel):
    """``StoryImportReport.as_dict()``, field for field: what the import did, or would do with
    ``apply``. Extra fields are refused, so the two cannot drift apart unnoticed."""

    model_config = ConfigDict(extra="forbid")

    series: str
    dry_run: bool
    accepted: bool
    written: bool
    series_exists: bool
    series_created: bool
    stories_in_file: int
    stories_imported: int
    create: int
    update: int
    leave_alone: int
    refuse: int
    rows: StoryImportRowsOut
    series_differs: dict[str, dict[str, Any]]
    problems: list[str]
    notes: list[str]


async def _import_refused(request: Request, report: dict[str, Any]) -> JSONResponse:
    """The answer to a file with a problem: the site's problem document (a code, and a detail
    for a caller that reads nothing else) with the whole report beside it, so the page can list
    every problem."""
    problems = report["problems"]
    detail = f"企劃清單有 {len(problems)} 個問題，整份都沒有寫入。第一個：{problems[0]}"
    problem = await app_error_handler(request, AppError(422, "video_story_import_refused", detail))
    return JSONResponse(
        {**json.loads(bytes(problem.body)), **report},
        status_code=422,
        media_type="application/problem+json",
    )


@admin_router.post(
    "/series/{slug}/stories/import",
    response_model=StoryImportOut,
    responses={
        413: {"description": "The request is over STORY_IMPORT_MAX_BYTES."},
        422: {"description": "The file has a problem: a problem document with the report."},
    },
)
async def import_video_series_stories(
    slug: str, payload: StoryImportIn, request: Request, user: ContentReader, session: Session
) -> StoryImportOut | JSONResponse:
    """Check a compiled stories.json for the story series ``slug`` and, with ``apply``, import
    it: the series is created from the file when it does not exist, and each story becomes an
    episode ready to start (``import_story_rows``).

    The dry run is the default and writes nothing, so reading the series is enough for it;
    ``apply`` needs what creating a series needs. A file with a problem, the path's slug not
    being the file's ``series.slug`` among them, is refused whole: nothing is written, and the
    answer is a 422 that carries the report.
    """
    if payload.apply:
        await require_capability("content.manage")(user)
    size = len(await request.body())
    if size > STORY_IMPORT_MAX_BYTES:
        raise AppError(
            413,
            "video_story_import_too_large",
            f"企劃清單最多 {STORY_IMPORT_MAX_BYTES / 1_048_576:.1f} MB，"
            f"這次送來 {size / 1_048_576:.1f} MB",
        )
    try:
        report = await import_story_rows(
            session,
            payload.file,
            series_slug=slug,
            apply=payload.apply,
            limit=payload.limit,
            actor=user,
        )
    except SeriesRefused as error:
        raise _series_refused(error) from error
    answer = report.as_dict()
    if report.problems:
        return await _import_refused(request, answer)
    return StoryImportOut.model_validate(answer)


# The discussion thread on every document and every screenplay (docs/videos/DRAMA-FLOW.md §三):
# the owner writes, the worker's next round answers.


def _message_refused(error: MessageRefused) -> AppError:
    return AppError(error.status, error.code, error.detail)


Subject = Annotated[str, Query(pattern=MESSAGE_SUBJECT_PATTERN, max_length=24)]


@admin_router.get("/series/{slug}/messages", response_model=MessagesOut)
async def list_video_series_messages(
    slug: str, subject: Subject, user: ContentReader, session: Session
) -> MessagesOut:
    """One thread, oldest first: the owner's lines and the model's answers."""
    _ = user
    try:
        return MessagesOut(messages=await drama_messages.list_messages(session, slug, subject))
    except SeriesRefused as error:
        raise _series_refused(error) from error


@admin_router.post("/series/{slug}/messages", response_model=MessageOut, status_code=201)
async def post_video_series_message(
    slug: str, payload: MessageIn, user: ContentManager, session: Session
) -> MessageOut:
    """The owner's line on a document or a screenplay; the model answers on the worker's next
    round. Refused once the document is approved or the screenplay gate is passed, and on a
    drama of the retired line, whose thread stays as a record."""
    await _refuse_retired_series(session, slug)
    try:
        return await drama_messages.post_message(session, user, slug, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error
    except MessageRefused as error:
        raise _message_refused(error) from error


@tool_router.get("/series/messages/next", response_model=MessageJobOut)
async def next_video_series_message(tool: VideoTool, session: Session) -> MessageJobOut:
    """The oldest line waiting for the model, with what the model reads to answer it, or none."""
    await _series_limit(tool)
    return await drama_messages.next_message(session, only_kind=_running_kind())


@tool_router.post("/series/messages/{message_id}/answer", response_model=MessageAnswerOut)
async def answer_video_series_message(
    message_id: UUID, payload: MessageAnswerIn, tool: VideoTool, session: Session
) -> MessageAnswerOut:
    """The model's reply, and the document's new version when the owner asked for a change."""
    await _series_limit(tool)
    try:
        return await drama_messages.answer_message(session, message_id, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error
    except MessageRefused as error:
        raise _message_refused(error) from error


@tool_router.get("/series/next", response_model=SeriesJobOut)
async def next_video_series_job(tool: VideoTool, session: Session) -> SeriesJobOut:
    """The next document to plan or episode to start, or none while every series waits."""
    await _series_limit(tool)
    return await drama_series.next_job(
        session, await service.settings_row(session), only_kind=_running_kind()
    )


@tool_router.get("/series/{slug}/context", response_model=SeriesContextOut)
async def video_series_context(
    slug: str, tool: VideoTool, session: Session, episode: int | None = None
) -> SeriesContextOut:
    await _series_limit(tool)
    try:
        return await drama_series.context_view(
            session, await drama_series._series(session, slug), episode
        )
    except SeriesRefused as error:
        raise _series_refused(error) from error


@tool_router.post("/series/{slug}/docs", response_model=SeriesDocOut, status_code=201)
async def submit_video_series_doc(
    slug: str, payload: SeriesDocSubmitIn, tool: VideoTool, session: Session
) -> SeriesDocOut:
    await _series_limit(tool)
    try:
        return await drama_series.submit_doc(
            session, slug, payload, await service.settings_row(session)
        )
    except SeriesRefused as error:
        raise _series_refused(error) from error


@tool_router.post("/series/{slug}/episodes/{number}/start", response_model=SeriesEpisodeStartOut)
async def start_video_series_episode(
    slug: str, number: int, payload: SeriesEpisodeStartIn, tool: VideoTool, session: Session
) -> SeriesEpisodeStartOut:
    await _series_limit(tool)
    try:
        return await drama_series.start_episode(session, tool, slug, number, payload.slug)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@tool_router.post("/series/{slug}/episodes/{number}/recap", response_model=SeriesEpisodeOut)
async def recap_video_series_episode(
    slug: str, number: int, payload: SeriesEpisodeRecapIn, tool: VideoTool, session: Session
) -> SeriesEpisodeOut:
    await _series_limit(tool)
    try:
        return await drama_series.recap_episode(session, slug, number, payload)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@tool_router.post("/series/{slug}/episodes/{number}/done", response_model=SeriesEpisodeOut)
async def finish_video_series_episode(
    slug: str, number: int, tool: VideoTool, session: Session
) -> SeriesEpisodeOut:
    await _series_limit(tool)
    try:
        return await drama_series.finish_episode(session, slug, number)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@tool_router.post("/series/{slug}/compilation/start", response_model=SeriesCompilationStartOut)
async def start_video_series_compilation(
    slug: str, payload: SeriesCompilationStartIn, tool: VideoTool, session: Session
) -> SeriesCompilationStartOut:
    """The worker starts the compilation of a finished binge series (docs/videos/BINGE.md)."""
    await _series_limit(tool)
    try:
        return await drama_series.start_compilation(session, tool, slug, payload.slug)
    except SeriesRefused as error:
        raise _series_refused(error) from error


@tool_router.post("/series/{slug}/compilation/done", response_model=SeriesSummary)
async def finish_video_series_compilation(
    slug: str, tool: VideoTool, session: Session
) -> SeriesSummary:
    await _series_limit(tool)
    try:
        return await drama_series.finish_compilation(session, slug)
    except SeriesRefused as error:
        raise _series_refused(error) from error
