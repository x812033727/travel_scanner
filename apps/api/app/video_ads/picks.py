"""Organic YouTube video picks across authorized channels (filtering >= min_video_publish_date)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.video_ads import connection
from app.video_ads.client import (
    AdsUpstreamError,
    YoutubePicksClient,
    parse_iso_duration,
)
from app.video_ads.errors import AdsRefused
from app.video_ads.models import DEFAULT_MIN_VIDEO_PUBLISH_DATE
from app.video_ads.schemas import (
    AdsChannelPickItem,
    AdsChannelPicksOut,
    AdsChannelSummary,
)


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _int_or_zero(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _int_or_none(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _parse_iso_datetime(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _score_pick(
    *,
    views: int,
    avg_view_pct: float | None,
    subscribers_gained: int | None,
) -> float:
    """Rank organic candidates by retention percentage, healthy views, and sub conversion."""
    retention_component = (avg_view_pct or 0.0) * 2.0
    views_component = min(views, 10_000) / 200.0
    subs_component = min(max(subscribers_gained or 0, 0), 200) * 0.5
    return round(retention_component + views_component + subs_component, 2)


async def fetch_channel_picks(
    session: AsyncSession,
    *,
    channel_id: str | None = None,
    min_age_hours: int = 48,
    max_age_days: int = 14,
    limit: int = 10,
    now: datetime | None = None,
) -> AdsChannelPicksOut:
    row = await connection.connection_row(session)
    min_publish_date = row.min_video_publish_date or DEFAULT_MIN_VIDEO_PUBLISH_DATE
    current_time = now or datetime.now(UTC)
    earliest_allowed = current_time - timedelta(days=max_age_days)
    latest_allowed = current_time - timedelta(hours=min_age_hours)

    async with connection.http_client() as http:
        try:
            token = await connection.access_token(session, http)
            yt = YoutubePicksClient(http, token)
            raw_channels = await yt.list_channels(channel_id=channel_id)
        except AdsRefused:
            raise
        except AdsUpstreamError as error:
            raise AdsRefused(
                502, "video_ads_youtube_failed", f"YouTube API 失敗：{error.message}"
            ) from error
        except httpx.HTTPError as error:
            raise AdsRefused(502, "video_ads_unreachable", "連不到 YouTube API") from error

        summaries: list[AdsChannelSummary] = []
        picks: list[AdsChannelPickItem] = []

        for ch in raw_channels:
            ch_id = str(ch.get("id") or "").strip()
            if not ch_id:
                continue
            snippet = _as_dict(ch.get("snippet"))
            stats = _as_dict(ch.get("statistics"))
            content_details = _as_dict(ch.get("contentDetails"))
            related = _as_dict(content_details.get("relatedPlaylists"))
            uploads_playlist = str(related.get("uploads") or "").strip()
            ch_title = str(snippet.get("title") or ch_id)

            analytics_available = False
            analytics_error: str | None = None
            candidate_videos: list[dict[str, Any]] = []

            if uploads_playlist:
                try:
                    video_ids = await yt.list_playlist_video_ids(uploads_playlist, max_results=35)
                    raw_videos = await yt.list_videos(video_ids)
                except AdsUpstreamError as error:
                    summaries.append(
                        AdsChannelSummary(
                            channel_id=ch_id,
                            title=ch_title,
                            subscriber_count=_int_or_none(stats.get("subscriberCount")),
                            video_count=_int_or_none(stats.get("videoCount")),
                            analytics_available=False,
                            analytics_error=error.message,
                        )
                    )
                    continue

                for video in raw_videos:
                    v_snippet = _as_dict(video.get("snippet"))
                    v_status = _as_dict(video.get("status"))
                    privacy = str(v_status.get("privacyStatus") or "public")
                    if privacy != "public":
                        continue
                    published_at = _parse_iso_datetime(v_snippet.get("publishedAt"))
                    if published_at is None:
                        continue
                    if published_at.date() < min_publish_date:
                        continue
                    if published_at < earliest_allowed or published_at > latest_allowed:
                        continue
                    candidate_videos.append(video)

            metrics_by_video: dict[str, dict[str, float | int]] = {}
            if candidate_videos:
                ids_for_analytics = [
                    str(v.get("id")) for v in candidate_videos if isinstance(v.get("id"), str)
                ]
                try:
                    metrics_by_video = await yt.video_analytics(
                        channel_id=ch_id,
                        video_ids=ids_for_analytics,
                        start_date=max(min_publish_date, earliest_allowed.date()),
                        end_date=current_time.date(),
                    )
                    analytics_available = True
                except (AdsUpstreamError, httpx.HTTPError) as error:
                    analytics_available = False
                    analytics_error = str(error)[:200]

            summaries.append(
                AdsChannelSummary(
                    channel_id=ch_id,
                    title=ch_title,
                    subscriber_count=_int_or_none(stats.get("subscriberCount")),
                    video_count=_int_or_none(stats.get("videoCount")),
                    analytics_available=analytics_available,
                    analytics_error=analytics_error,
                )
            )

            for video in candidate_videos:
                vid = str(video.get("id") or "")
                v_snippet = _as_dict(video.get("snippet"))
                v_stats = _as_dict(video.get("statistics"))
                v_details = _as_dict(video.get("contentDetails"))
                published_at = _parse_iso_datetime(v_snippet.get("publishedAt"))
                if not vid or published_at is None:
                    continue
                age_hours = round((current_time - published_at).total_seconds() / 3600.0, 1)
                views = _int_or_zero(v_stats.get("viewCount"))
                likes = _int_or_zero(v_stats.get("likeCount"))
                comments = _int_or_zero(v_stats.get("commentCount"))
                m = metrics_by_video.get(vid, {})
                avg_pct = (
                    float(m["averageViewPercentage"])
                    if "averageViewPercentage" in m
                    else None
                )
                subs_gained = (
                    int(m["subscribersGained"]) if "subscribersGained" in m else None
                )
                picks.append(
                    AdsChannelPickItem(
                        channel_id=ch_id,
                        channel_title=ch_title,
                        video_id=vid,
                        title=str(v_snippet.get("title") or vid),
                        published_at=published_at,
                        age_hours=age_hours,
                        duration_seconds=parse_iso_duration(
                            str(v_details.get("duration") or "")
                        ),
                        views=views,
                        likes=likes,
                        comments=comments,
                        analytics_views=int(m["views"]) if "views" in m else None,
                        estimated_minutes_watched=(
                            float(m["estimatedMinutesWatched"])
                            if "estimatedMinutesWatched" in m
                            else None
                        ),
                        average_view_duration_seconds=(
                            float(m["averageViewDuration"])
                            if "averageViewDuration" in m
                            else None
                        ),
                        average_view_percentage=avg_pct,
                        subscribers_gained=subs_gained,
                        score=_score_pick(
                            views=views,
                            avg_view_pct=avg_pct,
                            subscribers_gained=subs_gained,
                        ),
                    )
                )

    picks.sort(
        key=lambda item: (
            item.score,
            item.average_view_percentage or -1.0,
            item.views,
        ),
        reverse=True,
    )
    return AdsChannelPicksOut(
        generated_at=current_time,
        min_video_publish_date=min_publish_date,
        min_age_hours=min_age_hours,
        max_age_days=max_age_days,
        channels=summaries,
        picks=picks[:limit],
    )
