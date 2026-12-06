import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COOKIE_PATH, FLOW_COOKIE, encodeFlow } from "./_shared";
import { GET as callback } from "./callback/route";
import { GET as start } from "./start/route";

const BIND = "https://0.0.0.0:3000/api/admin-video-ads";

describe("admin-video-ads OAuth routes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("starts an OAuth flow and sets the scoped flow cookie", async () => {
    const fetchMock = vi.fn<(url: string | URL | Request) => Promise<Response>>(() =>
      Promise.resolve(
        Response.json({
          authorization_url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=123",
          flow_id: "flow-1234567890123456",
          state: "state-1234567890123456",
          expires_in: 600,
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const request = new NextRequest(`${BIND}/start?locale=zh-TW`, {
      headers: { cookie: "travel_access=admin-jwt" },
    });
    const response = await start(request);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("accounts.google.com/o/oauth2/v2/auth");
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/api\/v1\/admin\/video-ads\/oauth\/start$/);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${FLOW_COOKIE}=`);
    expect(setCookie).toContain(`Path=${COOKIE_PATH}`);
  });

  it("exchanges callback code and redirects to settings with ads=linked", async () => {
    const fetchMock = vi.fn<(url: string | URL | Request) => Promise<Response>>(() =>
      Promise.resolve(Response.json({ linked: true })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const cookieVal = encodeFlow({
      flowId: "flow-1234567890123456",
      state: "state-1234567890123456",
      binding: "b".repeat(44),
      locale: "zh-TW",
    });
    const request = new NextRequest(
      `${BIND}/callback?code=auth-code&state=state-1234567890123456`,
      { headers: { cookie: `travel_access=admin-jwt; ${FLOW_COOKIE}=${cookieVal}` } },
    );
    const response = await callback(request);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/zh-TW/admin/videos?tab=settings&ads=linked");
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/api\/v1\/admin\/video-ads\/oauth\/exchange$/);
  });
});
