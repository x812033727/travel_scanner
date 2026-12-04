/**
 * Mokaair backend project-to-YouTube linker for `mokaair-youtube-studio`.
 *
 * Calls `POST /api/video/reviews/{slug}/youtube` (authenticated with `Bearer mkv_...`)
 * so videos uploaded or updated via MCP automatically set `youtube_video_id` on
 * `/admin/videos` and transition from「進行中」to「已連結」.
 */

export const PROJECT_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
export const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function normalizeProjectSlug(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s === "unpacked" || s === "bundle") return null;
  const cleaned = s.replace(/-upload(?:-\d+)?$/i, "");
  return PROJECT_SLUG_RE.test(cleaned) ? cleaned : null;
}

export function resolveBackendApiConfig({ env = process.env } = {}) {
  const baseUrl = String(
    env.MOKAAIR_API_BASE || env.MOKAAIR_SITE_URL || env.MOKAAIR_FLOW_REMOTE_BASE || "https://mokaair.com",
  )
    .trim()
    .replace(/\/+$/, "");
  const token = String(
    env.MOKAAIR_VIDEO_TOOL_TOKEN || env.MOKAAIR_FLOW_API_TOKEN || "",
  ).trim();
  return { baseUrl, token: token || null };
}

/**
 * Links `videoId` (and optional `publishAt`) onto Mokaair backend project `projectSlug`.
 * Non-fatal when no token is configured in the gateway process (the `apps/api` cloud
 * MCP proxy also performs the link directly using the caller's `VideoToolToken`).
 */
export async function linkProjectToYouTube({
  projectSlug,
  videoId,
  publishAt = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const slug = normalizeProjectSlug(projectSlug);
  const vid = String(videoId || "").trim();
  if (!slug) {
    return { ok: false, skipped: true, reason: "invalid_or_missing_project_slug" };
  }
  if (!YOUTUBE_VIDEO_ID_RE.test(vid)) {
    return { ok: false, skipped: true, reason: "invalid_video_id" };
  }

  const { baseUrl, token } = resolveBackendApiConfig({ env });
  if (!token) {
    return {
      ok: false,
      skipped: true,
      reason: "no_api_token_configured",
      slug,
      youtubeVideoId: vid,
      publishAt: publishAt || null,
    };
  }

  const url = `${baseUrl}/api/video/reviews/${encodeURIComponent(slug)}/youtube`;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: token.startsWith("Bearer ") ? token : `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        url: vid,
        publish_at: publishAt || null,
      }),
    });

    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {}

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        slug,
        youtubeVideoId: vid,
        error: parsed?.detail || parsed?.message || text.slice(0, 200) || `HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      linkedBy: "mcp_http",
      slug: parsed?.slug || slug,
      youtubeVideoId: parsed?.youtube_video_id || vid,
      youtubePublishAt: parsed?.youtube_publish_at || publishAt || null,
    };
  } catch (err) {
    return {
      ok: false,
      slug,
      youtubeVideoId: vid,
      error: err?.message || String(err),
    };
  }
}
