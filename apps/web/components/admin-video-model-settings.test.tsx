import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminOperationsProvider } from "./admin-operations-provider";
import { AdminVideoModelSettings } from "./admin-video-model-settings";
import type { AdminBootstrap } from "@/lib/admin-operations";

vi.mock("@/components/header-session", () => ({ useHeaderSession: () => ({ user: null, sessionIdentity: null, status: undefined }) }));

function bootstrap(capabilities: string[]): AdminBootstrap {
  return { admin_roles: [], admin_capabilities: capabilities, navigation: [], pending_counts: {}, system_status: {}, environment: "test", can_deploy: false, can_manage_database: false };
}

const sonnet = { provider: "anthropic", model: "claude-sonnet-5" };
const opus = { provider: "anthropic", model: "claude-opus-5-5" };
const tutorial = { planner: sonnet, writer: sonnet, verifier: opus, listener: opus, translator: sonnet, caption_reviewer: opus };
// Only what this block reads of the video settings: the tutorial's and the brand stories' models and the menus.
const video = (stories: typeof tutorial | null) => ({
  stage_models: tutorial,
  drama: { drama_stage_models: stories },
  model_options: {
    claude_code: [{ value: "claude-opus-5-5", label: "Claude Opus 5.5", description: null, status: "stable" }],
    anthropic: [{ value: "claude-opus-5-5", label: "Claude Opus 5.5", description: null, status: "stable" }, { value: "claude-sonnet-5", label: "Claude Sonnet 5", description: null, status: "stable" }],
    codex: [], openai: [], minimax: [], gemini: [],
  },
  configured_providers: ["anthropic", "gemini"],
});

type Body = { stage_models: Record<string, unknown>; drama_stage_models: Record<string, unknown> | null };

/** The settings read and the models' own save; the Shorts settings are not asked for any more. */
function stubFetch(stories: typeof tutorial | null) {
  const puts: Body[] = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace("/api/travel", "");
    if (init?.method === "PUT") {
      expect(path).toBe("/admin/video-automation/settings/models");
      const body = JSON.parse(String(init.body)) as Body;
      puts.push(body);
      return Promise.resolve(Response.json({ ...video(stories), stage_models: body.stage_models, drama: { drama_stage_models: body.drama_stage_models } }));
    }
    if (path === "/admin/video-automation/settings") return Promise.resolve(Response.json(video(stories)));
    return Promise.reject(new Error(`unexpected ${path}`));
  }));
  return puts;
}

const manager = () => render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "settings.manage"])}><AdminVideoModelSettings /></AdminOperationsProvider>);
const storyBlock = () => screen.getByRole("region", { name: "品牌故事各階段" });

beforeEach(() => window.history.replaceState(null, "", "/zh-TW/admin/ai-settings"));
afterEach(() => vi.unstubAllGlobals());

describe("AdminVideoModelSettings, the brand stories' block", () => {
  it("lets the brand stories follow the tutorial's models or choose their own, in the same save", async () => {
    const puts = stubFetch(null);
    manager();
    const follows = await screen.findByRole("checkbox", { name: "各階段模型跟教學一樣" });
    expect(follows).toHaveProperty("checked", true);
    expect(screen.queryByRole("group", { name: "品牌故事：撰稿" })).toBeNull();
    // The Shorts' and the drama's own blocks went with their host lines (2026-12-25).
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label") ?? "models")).toEqual(["models", "品牌故事各階段"]);

    fireEvent.click(follows);
    const writer = within(storyBlock()).getByRole("group", { name: "品牌故事：撰稿" });
    // The brand stories' choices start as a copy of the tutorial's.
    expect((writer.querySelectorAll("select")[1] as HTMLSelectElement).value).toBe("claude-sonnet-5");
    fireEvent.change(writer.querySelectorAll("select")[1], { target: { value: "claude-opus-5-5" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存影片模型" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ stage_models: tutorial, drama_stage_models: { ...tutorial, writer: opus } });
  });

  it("shows the brand stories' stored choice, and sends null once they follow the tutorial again", async () => {
    const puts = stubFetch({ ...tutorial, planner: opus });
    manager();
    const planner = await screen.findByRole("group", { name: "品牌故事：企劃（選題與大綱）" });
    expect((planner.querySelectorAll("select")[1] as HTMLSelectElement).value).toBe("claude-opus-5-5");
    fireEvent.click(screen.getByRole("checkbox", { name: "各階段模型跟教學一樣" }));
    fireEvent.click(screen.getByRole("button", { name: "儲存影片模型" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ stage_models: tutorial, drama_stage_models: null });
  });
});
