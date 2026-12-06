import { NextRequest, NextResponse } from "next/server";
import { limitedRequestBody } from "@/lib/request-body";
import { problem } from "../../speech/forward";

/**
 * The local video pipeline reports a video, uploads its previews and submits reviews for
 * /admin/videos through here, with its video tool token; the API is not exposed by nginx.
 * Only the routes the pipeline uses are forwarded, and only the token, never cookies. Since
 * 2026-10-26 the tool also reads a video's live review attachments back (`review-files`): the
 * final cut is ~90 MB, so that route streams the API's body and passes byte ranges through, as
 * the media forwarder does for clips.
 */
export type Context = { params: Promise<{ path: string[] }> };
const TOKEN = /^Bearer mkv_[A-Za-z0-9_-]{36,76}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A preview goes up in parts of 4 MiB (PART_BYTES in apps/api/app/video_reviews/storage.py),
// under nginx's 6 MB request cap and the API's 5 MiB.
export const PART_MAX_BYTES = 4 * 1024 * 1024;
const JSON_MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 60_000;
const PASSED_BACK = ["content-type", "retry-after", "www-authenticate"];
const FILE_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];
const RANGE = /^bytes=\d*-\d*$/;
// The languages a skipped dub may be asked again for (DubLocale in apps/api/app/video_reviews).
const DUB_LOCALE = /^(?:en|ja|ko|es|pt|id|vi|th)$/;

type Route = {
  kind: "project" | "review" | "decision" | "languages" | "file" | "download" | "dub-retry" | "youtube";
  maxBytes: number;
};

/** Which pipeline route a path and method are, or null for anything else. */
export function reviewRoute(path: string[], method: string): Route | null {
  const [slug, ...rest] = path;
  if (!slug || !SLUG.test(slug)) return null;
  if (rest.length === 0 && (method === "GET" || method === "PUT")) return { kind: "project", maxBytes: JSON_MAX_BYTES };
  if (rest.length === 1 && rest[0] === "reviews" && method === "POST") return { kind: "review", maxBytes: JSON_MAX_BYTES };
  if (rest.length === 3 && rest[0] === "reviews" && UUID.test(rest[1]) && rest[2] === "decision" && method === "POST") return { kind: "decision", maxBytes: JSON_MAX_BYTES };
  if (rest.length === 1 && rest[0] === "languages" && method === "PUT") return { kind: "languages", maxBytes: JSON_MAX_BYTES };
  if (rest.length === 1 && rest[0] === "youtube" && method === "POST") return { kind: "youtube", maxBytes: JSON_MAX_BYTES };
  if (rest.length === 2 && rest[0] === "files" && SHA256.test(rest[1]) && method === "PUT") return { kind: "file", maxBytes: PART_MAX_BYTES };
  if (rest.length === 2 && rest[0] === "files" && SHA256.test(rest[1]) && method === "GET") return { kind: "download", maxBytes: 0 };
  // Since 2026-11-01 the tool may ask for a skipped dub again on its maker's behalf (tool_retry_dub).
  if (rest.length === 4 && rest[0] === "languages" && DUB_LOCALE.test(rest[1]) && rest[2] === "dub" && rest[3] === "retry" && method === "POST") return { kind: "dub-retry", maxBytes: JSON_MAX_BYTES };
  return null;
}

/** The part, parts and size of an upload, digits only; null when any is missing or malformed. */
function partQuery(request: NextRequest): URLSearchParams | null {
  const query = new URLSearchParams();
  for (const name of ["part", "parts", "size"]) {
    const value = request.nextUrl.searchParams.get(name);
    if (!value || !/^\d{1,12}$/.test(value)) return null;
    query.set(name, value);
  }
  return query;
}

export async function forward(request: NextRequest, context: Context, method: "GET" | "PUT" | "POST") {
  const authorization = request.headers.get("authorization") ?? "";
  if (!TOKEN.test(authorization)) return problem(401, "video_tool_token_invalid", "a video tool token is required");
  const { path } = await context.params;
  const route = reviewRoute(path, method);
  if (!route) return problem(404, "video_review_route_unknown", "no such video review route");
  const query = route.kind === "file" ? partQuery(request) : new URLSearchParams();
  if (!query) return problem(422, "video_review_bad_part", "an upload needs part, parts and size");
  let body: ArrayBuffer | undefined;
  if (method !== "GET") {
    try {
      body = (await limitedRequestBody(request, route.maxBytes)) ?? new ArrayBuffer(0);
    } catch {
      return problem(413, "video_review_part_too_large", "the request is too large; send the file in parts");
    }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  if (route.kind === "download") return download(request, path, authorization, controller, timeout);
  try {
    const base = process.env.API_INTERNAL_URL || "http://localhost:8000";
    const suffix = query.size ? `?${query}` : "";
    const upstream = await fetch(`${base}/api/v1/video/reviews/${path.join("/")}${suffix}`, {
      method,
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        ...(body ? { "Content-Type": route.kind === "file" ? "application/octet-stream" : "application/json" } : {}),
      },
      body,
      cache: "no-store",
      signal: controller.signal,
    });
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const name of PASSED_BACK) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new NextResponse(await upstream.arrayBuffer(), { status: upstream.status, headers });
  } catch {
    return problem(502, "upstream_unavailable", "the API is not answering");
  } finally {
    clearTimeout(timeout);
  }
}

/** A review attachment, streamed with its byte range; the deadline covers only the answer's headers. */
async function download(request: NextRequest, path: string[], authorization: string, controller: AbortController, timeout: ReturnType<typeof setTimeout>) {
  const headers = new Headers({ Authorization: authorization, Accept: "*/*" });
  const range = request.headers.get("range");
  if (range && RANGE.test(range)) headers.set("Range", range);
  let upstream: Response;
  try {
    const base = process.env.API_INTERNAL_URL || "http://localhost:8000";
    upstream = await fetch(`${base}/api/v1/video/reviews/${path.join("/")}`, {
      method: "GET",
      headers,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.any([controller.signal, request.signal]),
    });
  } catch {
    clearTimeout(timeout);
    return problem(502, "upstream_unavailable", "the API is not answering");
  }
  clearTimeout(timeout);
  const pass = (names: string[]) => {
    const out = new Headers({ "Cache-Control": "no-store" });
    for (const name of names) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    return out;
  };
  // An error answer is small JSON: pass it through, buffered, so the tool sees the code.
  if (!upstream.ok) return new NextResponse(await upstream.arrayBuffer(), { status: upstream.status, headers: pass(PASSED_BACK) });
  const out = pass(FILE_HEADERS);
  out.set("Cache-Control", "private, no-store");
  out.set("X-Content-Type-Options", "nosniff");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
