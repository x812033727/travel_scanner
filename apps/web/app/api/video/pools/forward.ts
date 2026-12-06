import { NextRequest, NextResponse } from "next/server";
import { limitedRequestBody } from "@/lib/request-body";
import { problem } from "../speech/forward";

/**
 * The video worker reports the topic pools it read from Google Drive here
 * (tools/video/pool-admin/sync.mjs → apps/api/app/video_pools/admin_sync.py). Only a video tool
 * token is forwarded, never cookies, so a browser session cannot write the admin's pools.
 */
const TOKEN = /^Bearer mkv_[A-Za-z0-9_-]{36,76}$/;
const TIMEOUT_MS = 120_000;
// One series, gzip JSON in base64 (about 2.6 MB in 2026-12), under the API's 5 MiB body limit.
export const SERIES_MAX_BODY_BYTES = 4 * 1024 * 1024 + 64 * 1024;
export const REPORT_MAX_BODY_BYTES = 64 * 1024;

export async function forwardPoolSync(
  request: NextRequest,
  path: string,
  method: "GET" | "POST",
  maxBodyBytes = REPORT_MAX_BODY_BYTES,
) {
  const authorization = request.headers.get("authorization") ?? "";
  if (!TOKEN.test(authorization)) {
    return problem(401, "video_tool_token_invalid", "缺少或格式不對的影片工具權杖");
  }
  let body: ArrayBuffer | undefined;
  if (method === "POST") {
    try {
      body = (await limitedRequestBody(request, maxBodyBytes)) ?? new ArrayBuffer(0);
    } catch {
      return problem(413, "video_pool_sync_too_large", "一次送出的題目池太大");
    }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const base = process.env.API_INTERNAL_URL || "http://localhost:8000";
    const upstream = await fetch(`${base}/api/v1/admin/video-pools/drive-sync/worker${path}`, {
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
    return problem(502, "upstream_unavailable", "API 服務目前無法回應");
  } finally {
    clearTimeout(timeout);
  }
}
