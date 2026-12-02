import { NextRequest } from "next/server";
import { forwardToSpeech, problem } from "../../speech/forward";

const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_GET_PATHS = new Set(["health", "channels/picks", "audit-logs"]);

function normalizedSubpath(segments: string[]): string | null {
  if (segments.length === 0 || segments.length > 4) return null;
  if (!segments.every((part) => SEGMENT.test(part))) return null;
  return segments.join("/");
}

/**
 * Paired cloud sessions and VPS cron jobs call `/api/video/ads/*` with a scoped `Bearer mkv_...`
 * video tool token (`ads_read_access` or `ads_operate_access`). Browser cookies are never forwarded.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const subpath = normalizedSubpath(path);
  if (!subpath || !ALLOWED_GET_PATHS.has(subpath)) {
    return problem(404, "video_ads_route_unknown", "Unknown Google Ads automation endpoint");
  }
  const search = request.nextUrl.search || "";
  return forwardToSpeech(request, `ads/${subpath}${search}`, "GET");
}
