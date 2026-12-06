import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./[...path]/route";

const TOKEN = `Bearer mkv_${"a".repeat(44)}`;

describe("video ads tool BFF proxy", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("forwards allowed GET endpoints with query string and tool token", async () => {
    const fetchMock = vi.fn<(url: string | URL | Request) => Promise<Response>>(() =>
      Promise.resolve(Response.json({ picks: [] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const req = new NextRequest(
      "https://mokaair.com/api/video/ads/channels/picks?limit=5&min_age_hours=24",
      { headers: { Authorization: TOKEN } },
    );
    const res = await GET(req, { params: Promise.resolve({ path: ["channels", "picks"] }) });
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/api/v1/video/ads/channels/picks?limit=5&min_age_hours=24",
    );

    const campReq = new NextRequest("https://mokaair.com/api/video/ads/campaigns", {
      headers: { Authorization: TOKEN },
    });
    const campRes = await GET(campReq, { params: Promise.resolve({ path: ["campaigns"] }) });
    expect(campRes.status).toBe(200);
  });

  it("forwards allowed POST Cloud Bridge and campaign mutation routes", async () => {
    const fetchMock = vi.fn<(url: string | URL | Request) => Promise<Response>>(() =>
      Promise.resolve(Response.json({ ok: true })),
    );
    vi.stubGlobal("fetch", fetchMock);

    const syncReq = new NextRequest("https://mokaair.com/api/video/ads/bridge/sync", {
      method: "POST",
      headers: { Authorization: TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ customer_id: "495-821-5456", campaigns: [] }),
    });
    const syncRes = await POST(syncReq, { params: Promise.resolve({ path: ["bridge", "sync"] }) });
    expect(syncRes.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/v1/video/ads/bridge/sync");

    const statusReq = new NextRequest(
      "https://mokaair.com/api/video/ads/campaigns/495-821-5456/24587934472/status",
      {
        method: "POST",
        headers: { Authorization: TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "PAUSED", reason: "Promo unlocked" }),
      },
    );
    const statusRes = await POST(statusReq, {
      params: Promise.resolve({ path: ["campaigns", "495-821-5456", "24587934472", "status"] }),
    });
    expect(statusRes.status).toBe(200);

    const cancelReq = new NextRequest("https://mokaair.com/api/video/ads/commands/42/cancel", {
      method: "POST",
      headers: { Authorization: TOKEN },
    });
    const cancelRes = await POST(cancelReq, {
      params: Promise.resolve({ path: ["commands", "42", "cancel"] }),
    });
    expect(cancelRes.status).toBe(200);
  });

  it("rejects unknown GET and POST subpaths with 404", async () => {
    const req = new NextRequest("https://mokaair.com/api/video/ads/secret", {
      headers: { Authorization: TOKEN },
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["secret"] }) });
    expect(res.status).toBe(404);

    const badPost = new NextRequest("https://mokaair.com/api/video/ads/campaigns/495/1/delete", {
      method: "POST",
      headers: { Authorization: TOKEN },
    });
    const badRes = await POST(badPost, {
      params: Promise.resolve({ path: ["campaigns", "495", "1", "delete"] }),
    });
    expect(badRes.status).toBe(404);
  });
});
