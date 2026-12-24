import { NextRequest, NextResponse } from "next/server";
import { limitedRequestBody } from "@/lib/request-body";
import { problem } from "../speech/forward";

/**
 * The video worker reports the episode scripts it listed on Google Drive here
 * (tools/video/script-admin/sync.mjs → apps/api/app/video_scripts/service.py). Only a video tool
 * token is forwarded, never cookies, so a browser session cannot write what the admin shows.
 */
const TOKEN = /^Bearer mkv_[A-Za-z0-9_-]{36,76}$/;
const TIMEOUT_MS = 120_000;
// One episode with the text of its script and review notes (the worker stops at 1.2 MB of text).
export const EPISODE_MAX_BODY_BYTES = 2 * 1024 * 1024;
// The round's end, which names the folders Drive no longer has.
export const REPORT_MAX_BODY_BYTES = 1024 * 1024;

export function forwardScriptSync(
  request: NextRequest,
  path: string,
  method: "GET" | "POST",
  maxBodyBytes = REPORT_MAX_BODY_BYTES,
) {
  return forwardWorkerReport(request, `/api/v1/admin/video-scripts/drive-sync/worker${path}`, method, maxBodyBytes, {
    code: "video_script_sync_too_large",
    detail: "the script upload is too large",
  });
}

/** One of the worker's Drive reports to its API route, with its video tool token and nothing else. */
export async function forwardWorkerReport(
  request: NextRequest,
  upstreamPath: string,
  method: "GET" | "POST",
  maxBodyBytes: number,
  tooLarge: { code: string; detail: string },
) {
  const authorization = request.headers.get("authorization") ?? "";
  if (!TOKEN.test(authorization)) {
    return problem(401, "video_tool_token_invalid", "missing or malformed video tool token");
  }
  let body: ArrayBuffer | undefined;
  if (method === "POST") {
    try {
      body = (await limitedRequestBody(request, maxBodyBytes)) ?? new ArrayBuffer(0);
    } catch {
      return problem(413, tooLarge.code, tooLarge.detail);
    }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const base = process.env.API_INTERNAL_URL || "http://localhost:8000";
    const upstream = await fetch(`${base}${upstreamPath}`, {
      method,
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        "Accept-Language": request.headers.get("accept-language") || "zh-TW",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body,
      cache: "no-store",
      signal: controller.signal,
    });
    return new NextResponse(await upstream.arrayBuffer(), {
      status: upstream.status,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": upstream.headers.get("content-type") || "application/json",
      },
    });
  } catch {
    return problem(502, "upstream_unavailable", "the API is not answering");
  } finally {
    clearTimeout(timeout);
  }
}
