import { NextRequest, NextResponse } from "next/server";
import { normalizeLocale, type Locale } from "@/i18n/routing";
import { forwardedClientHeaders } from "@/lib/client-address";
import { siteUrl } from "@/lib/seo";

/**
 * Browser half of the Google Ads automation OAuth link (`/admin/videos?tab=settings`).
 * Mirrors `apps/web/app/api/admin-video-youtube/_shared.ts`.
 */
export const FLOW_COOKIE = "travel_video_ads";
export const COOKIE_PATH = "/api/admin-video-ads";
const CODE = /^[a-z][a-z0-9_]{0,63}$/;

export type Flow = { flowId: string; state: string; binding: string; locale: Locale };

export function encodeFlow(flow: Flow): string {
  return Buffer.from(JSON.stringify(flow)).toString("base64url");
}

export function decodeFlow(value: string | undefined): Flow | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<Flow>;
    if (!parsed.flowId || !parsed.state || !parsed.binding) return null;
    return {
      flowId: parsed.flowId,
      state: parsed.state,
      binding: parsed.binding,
      locale: normalizeLocale(parsed.locale),
    };
  } catch {
    return null;
  }
}

export function apiUrl(path: string): string {
  const base = process.env.API_INTERNAL_URL || "http://localhost:8000";
  return `${base}/api/v1/${path}`;
}

export function adminHeaders(request: NextRequest): Headers {
  const headers = new Headers({ "Content-Type": "application/json" });
  const session = request.cookies.get("travel_access")?.value;
  const stepUp = request.cookies.get("admin_step_up")?.value;
  const cookie = [session && `travel_access=${session}`, stepUp && `admin_step_up=${stepUp}`]
    .filter(Boolean)
    .join("; ");
  if (cookie) headers.set("Cookie", cookie);
  for (const [name, value] of Object.entries(forwardedClientHeaders(request.headers))) {
    headers.set(name, value);
  }
  return headers;
}

export function backToSettings(
  locale: Locale,
  outcome: { linked: true } | { error: string },
): NextResponse {
  const url = new URL(`/${locale}/admin/videos`, `${siteUrl}/`);
  url.searchParams.set("tab", "settings");
  if ("linked" in outcome) url.searchParams.set("ads", "linked");
  else url.searchParams.set("ads_error", CODE.test(outcome.error) ? outcome.error : "video_ads_unavailable");
  const response = NextResponse.redirect(url);
  response.cookies.delete({ name: FLOW_COOKIE, path: COOKIE_PATH });
  return response;
}

export function secureCookies(request: NextRequest): boolean {
  return process.env.NODE_ENV === "production" || request.nextUrl.protocol === "https:";
}
