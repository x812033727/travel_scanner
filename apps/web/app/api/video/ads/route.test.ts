import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./[...path]/route";

const TOKEN = `Bearer mkv_${"a".repeat(44)}`;

describe("video ads tool BFF proxy", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("forwards allowed GET endpoints with query string and tool token", async () => {
    const fetchMock = vi.fn<(url: string | URL | Request) => Promise<Response>>(() =>
      Promise.resolve(Response.json({ picks: [] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const req = new NextRequest("https://mokaair.com/api/video/ads/channels/picks?limit=5&min_age_hours=24", {
      headers: { Authorization: TOKEN },
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["channels", "picks"] }) });
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/api/v1/video/ads/channels/picks?limit=5&min_age_hours=24",
    );
  });

  it("rejects unknown subpaths with 404", async () => {
    const req = new NextRequest("https://mokaair.com/api/video/ads/secret", {
      headers: { Authorization: TOKEN },
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["secret"] }) });
    expect(res.status).toBe(404);
  });
});
