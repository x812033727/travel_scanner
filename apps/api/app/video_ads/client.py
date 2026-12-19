"""Google OAuth, YouTube Data API v3, and YouTube Analytics API client for Ads automation."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from typing import Any, cast

import httpx

AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN = "https://oauth2.googleapis.com/token"  # noqa: S105 -- endpoint URL, not a secret
REVOKE = "https://oauth2.googleapis.com/revoke"
USERINFO = "https://openidconnect.googleapis.com/v1/userinfo"
YOUTUBE_API = "https://www.googleapis.com/youtube/v3"
ANALYTICS_API = "https://youtubeanalytics.googleapis.com/v2"

ADS_SCOPE = "https://www.googleapis.com/auth/adwords"
YOUTUBE_READONLY_SCOPE = "https://www.googleapis.com/auth/youtube.readonly"
ANALYTICS_READONLY_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly"
EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email"
SCOPE = f"{ADS_SCOPE} {YOUTUBE_READONLY_SCOPE} {ANALYTICS_READONLY_SCOPE} {EMAIL_SCOPE}"

TIMEOUT = httpx.Timeout(30.0, connect=10.0)
_ISO_DURATION = re.compile(r"^PT(?:(?P<h>\d+)H)?(?:(?P<m>\d+)M)?(?:(?P<s>\d+)S)?$")


class AdsUpstreamError(Exception):
    def __init__(self, status: int, reason: str, message: str) -> None:
        super().__init__(f"{status} {reason}: {message}")
        self.status = status
        self.reason = reason
        self.message = message


class AdsAuthorizationLost(AdsUpstreamError):
    """Refresh token was revoked or expired by Google."""


@dataclass(frozen=True)
class AdsGrant:
    access_token: str
    refresh_token: str | None
    scope: str


def _parse_error(response: httpx.Response) -> AdsUpstreamError:
    try:
        body = response.json()
    except ValueError:
        body = {}
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(error, dict):
        details = error.get("errors")
        first = details[0] if isinstance(details, list) and details else {}
        reason = str(first.get("reason") or error.get("status") or "error")
        message = str(error.get("message") or first.get("message") or response.reason_phrase)
        return AdsUpstreamError(response.status_code, reason, message)
    if isinstance(error, str):
        message = str(body.get("error_description") or error)
        cls = (
            AdsAuthorizationLost
            if error in ("invalid_grant", "unauthorized_client")
            else AdsUpstreamError
        )
        return cls(response.status_code, error, message)
    return AdsUpstreamError(response.status_code, "error", response.text[:300] or "no body")


def _json(response: httpx.Response) -> dict[str, Any]:
    if response.is_error:
        raise _parse_error(response)
    try:
        body = response.json()
    except ValueError as exc:
        raise AdsUpstreamError(response.status_code, "invalid_json", response.text[:300]) from exc
    return cast(dict[str, Any], body) if isinstance(body, dict) else {}


def parse_iso_duration(value: str | None) -> int | None:
    if not value:
        return None
    match = _ISO_DURATION.match(value.strip())
    if not match:
        return None
    hours = int(match.group("h") or 0)
    minutes = int(match.group("m") or 0)
    seconds = int(match.group("s") or 0)
    return hours * 3600 + minutes * 60 + seconds


async def exchange_code(
    http: httpx.AsyncClient,
    *,
    client_id: str,
    client_secret: str,
    code: str,
    verifier: str,
    redirect_uri: str,
) -> AdsGrant:
    body = _json(
        await http.post(
            TOKEN,
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
                "client_id": client_id,
                "client_secret": client_secret,
                "code_verifier": verifier,
            },
            timeout=TIMEOUT,
        )
    )
    token = body.get("access_token")
    if not isinstance(token, str) or not token:
        raise AdsUpstreamError(502, "no_access_token", "Google answered without an access token")
    refresh = body.get("refresh_token")
    return AdsGrant(
        access_token=token,
        refresh_token=refresh if isinstance(refresh, str) and refresh else None,
        scope=str(body.get("scope") or ""),
    )


async def refresh_access_token(
    http: httpx.AsyncClient,
    *,
    client_id: str,
    client_secret: str,
    refresh_token: str,
) -> str:
    body = _json(
        await http.post(
            TOKEN,
            data={
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
                "client_id": client_id,
                "client_secret": client_secret,
            },
            timeout=TIMEOUT,
        )
    )
    token = body.get("access_token")
    if not isinstance(token, str) or not token:
        raise AdsUpstreamError(502, "no_access_token", "Google answered without an access token")
    return token


async def revoke_token(http: httpx.AsyncClient, token: str) -> bool:
    try:
        response = await http.post(REVOKE, data={"token": token}, timeout=TIMEOUT)
    except httpx.HTTPError:
        return False
    return response.status_code in (200, 400)


async def fetch_userinfo_email(http: httpx.AsyncClient, access_token: str) -> str | None:
    try:
        body = _json(
            await http.get(
                USERINFO,
                headers={"Authorization": f"Bearer {access_token}"},
                timeout=TIMEOUT,
            )
        )
    except (AdsUpstreamError, httpx.HTTPError):
        return None
    email = body.get("email")
    return str(email).strip()[:255] if isinstance(email, str) and email.strip() else None


class YoutubePicksClient:
    """Read-only YouTube Data API v3 & YouTube Analytics v2 queries for organic video picks."""

    def __init__(self, http: httpx.AsyncClient, access_token: str) -> None:
        self.http = http
        self.headers = {"Authorization": f"Bearer {access_token}"}

    async def list_channels(self, *, channel_id: str | None = None) -> list[dict[str, Any]]:
        params: dict[str, Any] = {
            "part": "id,snippet,contentDetails,statistics",
            "maxResults": 50,
        }
        if channel_id:
            params["id"] = channel_id
        else:
            params["mine"] = "true"
        body = _json(
            await self.http.get(
                f"{YOUTUBE_API}/channels",
                params=params,
                headers=self.headers,
                timeout=TIMEOUT,
            )
        )
        items = body.get("items")
        return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []

    async def list_playlist_video_ids(
        self, playlist_id: str, *, max_results: int = 30
    ) -> list[str]:
        target = min(max(max_results, 1), 250)
        ids: list[str] = []
        seen_ids: set[str] = set()
        page_token: str | None = None
        seen_tokens: set[str] = set()

        while len(ids) < target:
            params: dict[str, Any] = {
                "part": "contentDetails",
                "playlistId": playlist_id,
                "maxResults": min(50, target - len(ids)),
            }
            if page_token:
                params["pageToken"] = page_token
            body = _json(
                await self.http.get(
                    f"{YOUTUBE_API}/playlistItems",
                    params=params,
                    headers=self.headers,
                    timeout=TIMEOUT,
                )
            )
            items = body.get("items")
            if not isinstance(items, list) or not items:
                break
            for item in items:
                if not isinstance(item, dict):
                    continue
                details = item.get("contentDetails")
                vid = details.get("videoId") if isinstance(details, dict) else None
                if isinstance(vid, str) and vid and vid not in seen_ids:
                    seen_ids.add(vid)
                    ids.append(vid)
                    if len(ids) >= target:
                        break
            next_token = body.get("nextPageToken")
            if (
                not isinstance(next_token, str)
                or not next_token.strip()
                or next_token in seen_tokens
            ):
                break
            seen_tokens.add(next_token)
            page_token = next_token

        return ids

    async def list_videos(self, video_ids: list[str]) -> list[dict[str, Any]]:
        if not video_ids:
            return []
        collected: list[dict[str, Any]] = []
        for offset in range(0, len(video_ids), 50):
            chunk = video_ids[offset : offset + 50]
            body = _json(
                await self.http.get(
                    f"{YOUTUBE_API}/videos",
                    params={
                        "part": "snippet,statistics,contentDetails,status",
                        "id": ",".join(chunk),
                    },
                    headers=self.headers,
                    timeout=TIMEOUT,
                )
            )
            items = body.get("items")
            if isinstance(items, list):
                collected.extend(item for item in items if isinstance(item, dict))
        return collected

    async def video_analytics(
        self,
        *,
        channel_id: str,
        video_ids: list[str],
        start_date: date,
        end_date: date,
    ) -> dict[str, dict[str, float | int]]:
        if not video_ids:
            return {}
        result: dict[str, dict[str, float | int]] = {}
        for offset in range(0, len(video_ids), 50):
            chunk = video_ids[offset : offset + 50]
            body = _json(
                await self.http.get(
                    f"{ANALYTICS_API}/reports",
                    params={
                        "ids": f"channel=={channel_id}",
                        "startDate": start_date.isoformat(),
                        "endDate": end_date.isoformat(),
                        "dimensions": "video",
                        "metrics": (
                            "views,estimatedMinutesWatched,averageViewDuration,"
                            "averageViewPercentage,subscribersGained"
                        ),
                        "filters": f"video=={','.join(chunk)}",
                    },
                    headers=self.headers,
                    timeout=TIMEOUT,
                )
            )
            headers = body.get("columnHeaders")
            columns = [
                str(item.get("name") or "")
                for item in (headers if isinstance(headers, list) else [])
                if isinstance(item, dict)
            ]
            rows = body.get("rows")
            if not isinstance(rows, list) or "video" not in columns:
                continue
            idx = {name: i for i, name in enumerate(columns)}
            for row in rows:
                if not isinstance(row, list) or len(row) <= idx["video"]:
                    continue
                vid = str(row[idx["video"]])
                metrics: dict[str, float | int] = {}
                for key in (
                    "views",
                    "estimatedMinutesWatched",
                    "averageViewDuration",
                    "averageViewPercentage",
                    "subscribersGained",
                ):
                    pos = idx.get(key)
                    if pos is not None and pos < len(row) and isinstance(row[pos], (int, float)):
                        metrics[key] = row[pos]
                result[vid] = metrics
        return result
