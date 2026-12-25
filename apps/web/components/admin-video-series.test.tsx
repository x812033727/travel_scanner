import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminOperationsProvider } from "./admin-operations-provider";
import { DocPanel, type SeriesDoc } from "./admin-video-series";
import type { AdminBootstrap } from "@/lib/admin-operations";

vi.mock("@/components/header-session", () => ({ useHeaderSession: () => ({ user: null, sessionIdentity: null, status: undefined }) }));

const bootstrap = { admin_roles: [], admin_capabilities: ["content.read", "content.manage"], navigation: [], pending_counts: {}, system_status: {}, environment: "test", can_deploy: false, can_manage_database: false } as AdminBootstrap;
const doc: SeriesDoc = { id: "b1", kind: "bible", chapter_number: 0, version: 1, body_md: "海每天漲一次。", body_json: {}, status: "review", note: null, created_at: "2026-09-27T02:00:00Z" };

afterEach(() => vi.unstubAllGlobals());

describe("DocPanel", () => {
  it("shows a bible that was never approved as a record: no status it is waiting for, no empty thread, nothing to press", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ messages: [] }))));
    render(<AdminOperationsProvider bootstrap={bootstrap}><DocPanel slug="jingwei" doc={doc} /></AdminOperationsProvider>);
    const panel = (await screen.findByText("故事聖經")).closest("details") as HTMLElement;
    expect(panel.textContent).toContain("海每天漲一次。");
    expect(panel.textContent).not.toContain("已核准");
    expect(panel.textContent).not.toMatch(/待審|等你/);
    expect(screen.queryByRole("region", { name: "討論" })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
