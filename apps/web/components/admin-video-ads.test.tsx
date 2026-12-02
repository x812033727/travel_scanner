import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBootstrap } from "@/lib/admin-operations";
import { AdminOperationsProvider } from "./admin-operations-provider";
import { AdminVideoAdsCard, type VideoAdsConnection } from "./admin-video-ads";

const empty: VideoAdsConnection = {
  client_id: null,
  client_secret_set: false,
  developer_token_set: false,
  redirect_uri: "https://mokaair.com/api/admin-video-ads/callback",
  scope: "https://www.googleapis.com/auth/adwords",
  configured: false,
  linked: false,
  account_email: null,
  mcc_customer_id: null,
  gcp_project_number: null,
  autopilot_enabled: false,
  daily_total_hard_cap_twd: 1200,
  single_campaign_max_daily_twd: 500,
  allowed_countries: ["TW", "HK", "JP"],
  min_video_publish_date: "2026-11-26",
  linked_at: null,
  verified_at: null,
  problem: null,
  adwords_granted: false,
  youtube_granted: false,
  analytics_granted: false,
};

const linked: VideoAdsConnection = {
  ...empty,
  client_id: "911391233123-7353611vurll8s092v2ac18kuoqqmlh4.apps.googleusercontent.com",
  client_secret_set: true,
  configured: true,
  linked: true,
  account_email: "mokaair666@gmail.com",
  mcc_customer_id: "588-517-4047",
  gcp_project_number: "911391233123",
  linked_at: "2026-12-02T09:00:00Z",
  verified_at: "2026-12-02T09:05:00Z",
  adwords_granted: true,
  youtube_granted: true,
  analytics_granted: true,
};

function bootstrap(capabilities: string[]): AdminBootstrap {
  return {
    admin_roles: ["owner"],
    admin_capabilities: capabilities,
    navigation: [],
    pending_counts: {},
    system_status: {},
    environment: "test",
    can_deploy: false,
    can_manage_database: false,
  };
}

describe("AdminVideoAdsCard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("renders redirect URI, saves OAuth client & guardrails, and shows link CTA", async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = init?.method ?? "GET";
        calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (method === "PUT") {
          return Promise.resolve(
            Response.json({
              ...empty,
              client_id: "911391233123-7353611vurll8s092v2ac18kuoqqmlh4.apps.googleusercontent.com",
              client_secret_set: true,
              configured: true,
              mcc_customer_id: "588-517-4047",
              gcp_project_number: "911391233123",
            }),
          );
        }
        return Promise.resolve(Response.json(empty));
      }),
    );

    render(
      <AdminOperationsProvider bootstrap={bootstrap(["content.read", "settings.manage"])}>
        <AdminVideoAdsCard />
      </AdminOperationsProvider>,
    );

    expect(await screen.findByText("https://mokaair.com/api/admin-video-ads/callback")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("911391233123-xxxx.apps.googleusercontent.com"), {
      target: { value: "911391233123-7353611vurll8s092v2ac18kuoqqmlh4.apps.googleusercontent.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("588-517-4047"), {
      target: { value: "588-517-4047" },
    });
    fireEvent.change(screen.getByPlaceholderText("911391233123"), {
      target: { value: "911391233123" },
    });

    fireEvent.click(screen.getByRole("button", { name: /儲存設定|Save settings/i }));

    await waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
    const link = await screen.findByRole("link", { name: /Google/i });
    expect(link.getAttribute("href")).toBe("/api/admin-video-ads/start?locale=zh-TW");
  });

  it("displays linked account and supports verify & unlink", async () => {
    const calls: string[] = [];
    vi.stubGlobal("confirm", vi.fn(() => true));
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = init?.method ?? "GET";
        calls.push(`${method} ${url}`);
        if (url.endsWith("/admin/video-ads/verify")) return Promise.resolve(Response.json(linked));
        if (url.endsWith("/admin/video-ads/unlink")) {
          return Promise.resolve(Response.json({ revoked: true, connection: empty }));
        }
        return Promise.resolve(Response.json(linked));
      }),
    );

    render(
      <AdminOperationsProvider bootstrap={bootstrap(["content.read", "settings.manage"])}>
        <AdminVideoAdsCard />
      </AdminOperationsProvider>,
    );

    expect(await screen.findByText("mokaair666@gmail.com")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /驗證授權狀態|Verify grant/i }));
    await waitFor(() => expect(calls.some((c) => c.endsWith("/admin/video-ads/verify"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: /解除連結並撤銷|Unlink & revoke/i }));
    await waitFor(() => expect(calls.some((c) => c.endsWith("/admin/video-ads/unlink"))).toBe(true));
  });
});
