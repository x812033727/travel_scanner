import { NextRequest } from "next/server";
import { normalizeLocale } from "@/i18n/routing";
import { adminHeaders, apiUrl, backToSettings, decodeFlow, FLOW_COOKIE } from "../_shared";

/** Google OAuth callback for Google Ads automation (`/api/admin-video-ads/callback`). */
export async function GET(request: NextRequest) {
  const flow = decodeFlow(request.cookies.get(FLOW_COOKIE)?.value);
  const locale = flow?.locale ?? normalizeLocale(request.cookies.get("travel_locale")?.value);
  const params = request.nextUrl.searchParams;
  if (params.get("error")) return backToSettings(locale, { error: "video_ads_cancelled" });
  const code = params.get("code");
  const state = params.get("state");
  if (!flow || !code || !state || state !== flow.state) {
    return backToSettings(locale, { error: "video_ads_state_invalid" });
  }
  let upstream: Response;
  try {
    upstream = await fetch(apiUrl("admin/video-ads/oauth/exchange"), {
      method: "POST",
      headers: adminHeaders(request),
      body: JSON.stringify({ flow_id: flow.flowId, state, code, browser_binding: flow.binding }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return backToSettings(locale, { error: "video_ads_unavailable" });
  }
  if (upstream.ok) {
    await upstream.body?.cancel();
    return backToSettings(locale, { linked: true });
  }
  const payload = (await upstream.json().catch(() => ({}))) as { code?: string };
  return backToSettings(locale, { error: payload.code || "video_ads_unavailable" });
}
