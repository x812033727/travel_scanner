import { NextRequest } from "next/server";
import { forwardToSpeech, problem } from "../../speech/forward";

const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_GET_PATHS = new Set(["health", "channels/picks", "audit-logs", "campaigns", "commands"]);
const CAMPAIGN_MUTATE_ACTIONS = new Set(["status", "budget", "end-date"]);
const BRIDGE_MAX_BODY_BYTES = 512 * 1024;

function normalizedSegments(segments: string[]): string[] | null {
  if (segments.length === 0 || segments.length > 4) return null;
  if (!segments.every((part) => SEGMENT.test(part))) return null;
  return segments;
}

function isAllowedPost(segments: string[]): boolean {
  if (segments.length === 2 && segments[0] === "bridge" && segments[1] === "sync") return true;
  if (
    segments.length === 3 &&
    segments[0] === "commands" &&
    /^[0-9]{1,12}$/.test(segments[1]) &&
    segments[2] === "cancel"
  ) {
    return true;
  }
  if (
    segments.length === 4 &&
    segments[0] === "campaigns" &&
    CAMPAIGN_MUTATE_ACTIONS.has(segments[3])
  ) {
    return true;
  }
  return false;
}

/**
 * Paired cloud sessions, VPS cron jobs, and the Google Ads Script Cloud Bridge call
 * `/api/video/ads/*` with a scoped `Bearer mkv_...` video tool token (`ads_read_access` /
 * `ads_operate_access`). Browser cookies are never forwarded.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const segments = normalizedSegments(path);
  const subpath = segments ? segments.join("/") : null;
  if (!subpath || !ALLOWED_GET_PATHS.has(subpath)) {
    return problem(404, "video_ads_route_unknown", "Unknown Google Ads automation endpoint");
  }
  const search = request.nextUrl.search || "";
  return forwardToSpeech(request, `ads/${subpath}${search}`, "GET");
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const segments = normalizedSegments(path);
  if (!segments || !isAllowedPost(segments)) {
    return problem(404, "video_ads_route_unknown", "Unknown Google Ads automation endpoint");
  }
  const search = request.nextUrl.search || "";
  return forwardToSpeech(request, `ads/${segments.join("/")}${search}`, "POST", BRIDGE_MAX_BODY_BYTES);
}
