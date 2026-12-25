import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminOperationsProvider } from "./admin-operations-provider";
import { AdminVideoModelSettings } from "./admin-video-model-settings";
import { AdminVideoSettings, linesToList, MEDIA_KEYS, mediaBody, mediaChoice, normalizeDailyBrief, normalizeDrama, normalizeSlides, settingsBody, sharedBody, STAGES, STORY_KEYS, storyBody, tutorialBody } from "./admin-video-settings";
import { missingMediaKeys } from "./admin-video-settings-media";
import type { AdminBootstrap } from "@/lib/admin-operations";

vi.mock("@/components/header-session", () => ({ useHeaderSession: () => ({ user: null, sessionIdentity: null, status: undefined }) }));

function bootstrap(capabilities: string[], roles: string[] = []): AdminBootstrap {
  return { admin_roles: roles, admin_capabilities: capabilities, navigation: [], pending_counts: {}, system_status: {}, environment: "test", can_deploy: false, can_manage_database: false };
}

const sonnet = { provider: "anthropic", model: "claude-sonnet-5" };
const opus = { provider: "anthropic", model: "claude-opus-5-5" };
const view = {
  enabled: false, draft_interval_hours: 72, topics_per_run: 1, max_waiting_drafts: 3,
  topic_scope: ["AI", "Tech"], topic_avoid: ["Stocks"], topic_from_site: true, topic_from_search: true,
  stage_models: { planner: sonnet, writer: sonnet, verifier: opus, listener: opus, translator: sonnet, caption_reviewer: opus },
  voice: { provider: "gemini", name: "Sulafat", style: "Relaxed", model: null, rate: "+0%" },
  target_minutes_min: 8, target_minutes_max: 12, caption_locales: ["en", "ja", "ko"],
  max_drafts_per_month: 8, monthly_token_budget_millions: 20, max_verify_rounds: 3, max_retake_rounds: 2,
  auto_approve_audio: true,
  stage_instructions: { writer: "結尾留懸念" },
  channel_stance: "", auto_pick_outline: true, auto_approve_final: true,
  drama: {
    drama_enabled: false, image_provider: "gemini", image_model: "gemini-3-pro-image", clip_provider: "gemini", clip_model: "gemini-omni-1.1-flash",
    music_provider: "gemini", music_model: "lyria-3.5", clip_resolution: "1080p", clip_seconds_default: 8, clip_native_audio: false, drama_aspect: "16:9",
    max_clips_per_video: 40, max_retakes_per_shot: 2, monthly_clip_seconds_budget: 3000, monthly_images_budget: 1500, monthly_judge_calls_budget: 3000,
    monthly_music_budget: 60, max_usd_per_video: 200, judge_min_score: 7, auto_approve_storyboard: false, auto_pick_look: false, character_voice_pool: [], music_enabled: true,
    subtitle_burn_in: true, style_preset: "cinematic-3d", drama_topic_scope: ["山海經", "民間傳說"],
    series_max_in_flight: 1, series_script_gate: true, series_auto_continue: true, series_chapter_ahead: 2, series_doc_rewrites: 2, series_episodes_per_month: 30,
    drama_stage_models: null, drama_stage_instructions: { writer: "每集結尾一個懸念" }, drama_voice: null, drama_caption_locales: [],
    drama_auto_approve_audio: true, drama_auto_approve_final: true, drama_max_verify_rounds: 3, drama_max_retake_rounds: 2,
  },
  slides: { slides_media_enabled: false, slides_image_model: "gemini-3.1-flash-image", slides_max_usd_per_video: 20, slides_auto_approve_storyboard: true, slides_music_track: null, slides_sfx_set: null },
  media_options: {
    images: {
      gemini: [
        { value: "gemini-3-pro-image", label: "Gemini 3 Pro Image", description: null, status: "stable", resolutions: [], durations: [], reference_images: 14, native_audio: false, usd_per_second: null, usd_per_image: 0.134, usd_per_track: null },
        { value: "gemini-3.1-flash-image", label: "Gemini 3.1 Flash Image", description: null, status: "stable", resolutions: [], durations: [], reference_images: 14, native_audio: false, usd_per_second: null, usd_per_image: 0.067, usd_per_track: null },
      ],
      minimax: [],
    },
    clips: {
      gemini: [{ value: "gemini-omni-1.1-flash", label: "Gemini Omni 1.1 Flash", description: null, status: "stable", resolutions: ["720p", "1080p"], durations: [4, 5, 6, 7, 8, 9, 10], reference_images: 3, native_audio: true, usd_per_second: 0.15, usd_per_image: null, usd_per_track: null }],
      minimax: [{ value: "MiniMax-H3", label: "MiniMax H3", description: null, status: "stable", resolutions: ["768p", "2k"], durations: [4, 6, 8, 10], reference_images: 9, native_audio: false, usd_per_second: 0.13, usd_per_image: null, usd_per_track: null }],
    },
    music: { gemini: [{ value: "lyria-3.5", label: "Lyria 3.5", description: null, status: "stable", resolutions: [], durations: [], reference_images: 0, native_audio: false, usd_per_second: null, usd_per_image: null, usd_per_track: 0.08 }], minimax: [] },
  },
  style_presets: ["cinematic-3d", "anime-2d", "ink-wash", "custom"],
  model_options: {
    claude_code: [{ value: "claude-opus-5-5", label: "Claude Opus 5.5", description: null, status: "stable" }, { value: "claude-sonnet-5", label: "Claude Sonnet 5", description: null, status: "stable" }],
    anthropic: [{ value: "claude-opus-5-5", label: "Claude Opus 5.5", description: null, status: "stable" }, { value: "claude-sonnet-5", label: "Claude Sonnet 5", description: null, status: "stable" }],
    codex: [{ value: "gpt-6-sol", label: "GPT-6 Sol", description: null, status: "stable" }],
    openai: [], minimax: [],
    gemini: [{ value: "gemini-3.8-flash", label: "Gemini 3.8 Flash", description: null, status: "stable" }],
  },
  configured_providers: ["anthropic", "gemini"],
  voice_options: { gemini: ["Sulafat", "Kore"], gemini_models: ["gemini-3.8-flash-tts"], azure: [] },
  usage: { tokens: 1500, token_budget: 20_000_000, drafts: 1, draft_budget: 8, calls: 3, failed_calls: 1 },
  updated_at: "2026-09-25T08:00:00Z",
};

const prompts = [
  { stage: "writer", format: "drama", variant: "story", slug: "story-everyday-zippo", instructions: "You are the brand story's writer.", sent_at: "2026-09-26T17:00:00Z" },
  { stage: "planner", format: "drama", variant: "setting", slug: "jingwei", instructions: "You are the planner.\n\n## The owner's standing instructions\n每集結尾留下一集的懸念", sent_at: "2026-09-26T15:00:00Z" },
  { stage: "writer", format: "slides", variant: "", slug: "ai-model-choice", instructions: "You are the writer.", sent_at: "2026-09-26T16:00:00Z" },
];

/** A merge the way the API answers a partial save: the sent fields over the stored ones, drama and slides field by field. */
function merged(body: Record<string, unknown>) {
  const { drama, slides, ...rest } = body as { drama?: Record<string, unknown>; slides?: Record<string, unknown> };
  return { ...view, ...rest, drama: { ...view.drama, ...(drama ?? {}) }, slides: { ...view.slides, ...(slides ?? {}) }, updated_at: "2026-09-27T08:00:00Z" };
}

// What the Shorts card reads (admin-video-settings-shorts.tsx), with fields of the retired calendar and budgets beside them.
const shortsSettings = {
  enabled: false, lines: ["lab", "cut", "drama"], weekly_quota: { lab: 5, cut: 2, drama: 0 }, slot_times: ["19:30"], budget_ntd_30d: 3000, autopublish: false,
  seconds_min: 25, seconds_max: 55, voice: { provider: "gemini", name: "Sulafat", style: null, model: null, rate: "+0%" }, locales: ["ja"], made_for_kids: false, auto_approve: true,
};
const shortsPuts: Record<string, unknown>[] = [];

function stubFetch() {
  const puts: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/api/travel/admin/video-shorts/settings")) {
      const sent = init?.method === "PUT" ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      if (sent) shortsPuts.push(sent);
      return Promise.resolve(Response.json({ ...shortsSettings, ...(sent ?? {}) }));
    }
    if (String(input).endsWith("/api/travel/admin/video-automation/prompts")) return Promise.resolve(Response.json({ prompts }));
    expect(String(input)).toContain("/api/travel/admin/video-automation/settings");
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      puts.push(body);
      return Promise.resolve(Response.json(merged(body)));
    }
    return Promise.resolve(Response.json(view));
  }));
  return puts;
}

const manager = () => render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "settings.manage"])}><AdminVideoSettings /></AdminOperationsProvider>);

/** The shared part, open, for an account that may change the settings. */
async function openShared() {
  manager();
  fireEvent.click(await screen.findByRole("tab", { name: "共用" }));
  return (title: string) => screen.getByRole("heading", { name: title, level: 2 }).closest("section") as HTMLElement;
}

beforeEach(() => {
  shortsPuts.length = 0;
  window.history.replaceState(null, "", "/zh-TW/admin/videos?tab=settings");
});
afterEach(() => vi.unstubAllGlobals());

describe("AdminVideoSettings", () => {
  it("builds each part's body from the whole, one topic per line, without the options or the other parts", () => {
    expect(linesToList(" AI \n\nAI 工具教學\r\n")).toEqual(["AI", "AI 工具教學"]);
    const body = settingsBody(view as never);
    expect(Object.keys(body)).not.toContain("model_options");
    expect(Object.keys(body)).not.toContain("updated_at");
    expect(Object.keys(body.stage_models)).toEqual([...STAGES]);
    const tutorial = tutorialBody(body, "AI\n工具");
    expect(tutorial.topic_scope).toEqual(["AI", "工具"]);
    expect(tutorial).not.toHaveProperty("stage_models");
    expect(tutorial).not.toHaveProperty("drama");
    expect(tutorial).not.toHaveProperty("channel_stance");
    expect(tutorial).not.toHaveProperty("topic_avoid");
    expect(Object.keys(sharedBody(body, "Stocks\n"))).toEqual(["channel_stance", "topic_avoid", "monthly_token_budget_millions"]);
    // Two cards share the drama object: each sends its own fields of it, never the other's or one without a form.
    expect(Object.keys(mediaBody(body.drama).drama ?? {})).toEqual([...MEDIA_KEYS]);
    expect(Object.keys(storyBody(body.drama).drama ?? {})).toEqual([...STORY_KEYS]);
    expect(MEDIA_KEYS.filter((key) => (STORY_KEYS as readonly string[]).includes(key))).toEqual([]);
    // An older site's drama object lacks the split's fields; the defaults fill them.
    const older = normalizeDrama({ drama_enabled: true } as never);
    expect(older).toMatchObject({ drama_enabled: true, drama_stage_models: null, drama_voice: null, drama_stage_instructions: {}, drama_caption_locales: [], series_max_in_flight: 1, drama_max_verify_rounds: 3 });
    // A site from before the illustrated slides sends no slides object; the defaults fill it, and null keeps meaning "the shared model".
    expect(normalizeSlides(undefined)).toEqual({ slides_media_enabled: false, slides_image_model: "gemini-3.1-flash-image", slides_max_usd_per_video: 20, slides_auto_approve_storyboard: true, slides_music_track: null, slides_sfx_set: null });
    expect(normalizeSlides({ slides_image_model: null, slides_media_enabled: true }).slides_image_model).toBeNull();
    expect(tutorial.slides).toEqual(view.slides);
  });

  it("opens on the tutorial part, saves only its fields, and keeps the shared ones out of the body", async () => {
    const puts = stubFetch();
    manager();
    const enabled = await screen.findByRole("checkbox", { name: "自動產生草稿" });
    expect(screen.getByRole("tab", { name: "教學影片", selected: true })).toBeTruthy();
    fireEvent.click(enabled);
    fireEvent.change(screen.getByRole("spinbutton", { name: "多久產生一次新草稿（小時）" }), { target: { value: "48" } });
    expect(screen.queryByRole("textbox", { name: "要避開的題材" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "頻道立場" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "允許付費生圖與生片" })).toBeNull();
    expect(screen.getAllByText(/Anthropic Claude API · Claude Opus 5\.5/, { selector: "dd" })).toHaveLength(3);
    expect(screen.getByRole("link", { name: "到 AI 設定修改" }).getAttribute("href")).toContain("/admin/ai-accounts?tab=models&section=video");
    const writer = screen.getByRole("textbox", { name: "撰稿的常設指示" });
    expect(writer).toHaveProperty("value", "結尾留懸念");
    fireEvent.change(writer, { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "英文" }));
    // Only the slides prompts show here; the brand stories' are on the shared part.
    expect(screen.getByText(/撰稿 · ai-model-choice · /).tagName).toBe("SUMMARY");
    expect(screen.queryByText(/企劃（選題與大綱） · setting · jingwei/)).toBeNull();
    expect(screen.getByText(/產生 1 \/ 8 支草稿/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "儲存教學設定" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const body = puts[0] as Record<string, unknown>;
    expect(body).toMatchObject({ enabled: true, draft_interval_hours: 48, topic_scope: ["AI", "Tech"], stage_instructions: { writer: "" }, caption_locales: ["ja", "ko"] });
    expect(Object.keys(body).sort()).toEqual([
      "auto_approve_audio", "auto_approve_final", "auto_pick_outline", "caption_locales", "daily_brief", "draft_interval_hours", "enabled", "max_drafts_per_month",
      "max_retake_rounds", "max_verify_rounds", "max_waiting_drafts", "slides", "stage_instructions", "target_minutes_max", "target_minutes_min", "topic_from_search",
      "topic_from_site", "topic_scope", "topics_per_run", "voice",
    ]);
    expect((await screen.findByText("已儲存", { selector: "[role=status]" })).textContent).toBe("已儲存");
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toBe("/api/travel/admin/video-automation/settings");
  });

  it("turns on the pictures for slides videos with their own model, cap, storyboard rule and media names, and saves them with the tutorial part", async () => {
    const puts = stubFetch();
    manager();
    const pictures = await screen.findByRole("checkbox", { name: "替投影片影片畫插圖" });
    expect(pictures).toHaveProperty("checked", false);
    const model = screen.getByRole("combobox", { name: "插畫用的圖片模型" });
    expect(model).toHaveProperty("value", "gemini-3.1-flash-image");
    expect(within(model).getByRole("option", { name: /Gemini 3\.1 Flash Image · Google Gemini API · US\$0\.067/ })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "judge 全過時自動核准投影片的分鏡" })).toHaveProperty("checked", true);
    fireEvent.click(pictures);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "每支投影片影片的媒體上限（美元）" }), { target: { value: "15" } });
    fireEvent.change(screen.getByRole("textbox", { name: "授權配樂檔名" }), { target: { value: " bed.mp3 " } });
    fireEvent.change(screen.getByRole("textbox", { name: "音效組資料夾" }), { target: { value: "" } });
    fireEvent.change(model, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存教學設定" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const body = puts[0] as { slides: Record<string, unknown> };
    expect(body.slides).toEqual({ slides_media_enabled: true, slides_image_model: null, slides_max_usd_per_video: 15, slides_auto_approve_storyboard: true, slides_music_track: "bed.mp3", slides_sfx_set: null });
    expect(body).not.toHaveProperty("drama");
    expect((await screen.findByText("已儲存", { selector: "[role=status]" })).textContent).toBe("已儲存");
    expect(model).toHaveProperty("value", "");
  });

  it("turns on the daily news brief with its hour and story floor, saved with the tutorial part, its languages kept", async () => {
    // A site from before the brief sends none: off at nine with five stories, the languages left to the API.
    expect(normalizeDailyBrief(undefined)).toEqual({ daily_brief_enabled: false, daily_brief_hour: 9, daily_brief_min_stories: 5 });
    const locales = { en: { metadata: true, captions: true, dub: true } };
    expect(normalizeDailyBrief({ daily_brief_enabled: true, daily_brief_locales: locales }).daily_brief_locales).toEqual(locales);
    const puts = stubFetch();
    manager();
    const brief = await screen.findByRole("checkbox", { name: "每天開一支新聞快報" });
    expect(brief).toHaveProperty("checked", false);
    expect(screen.getByText("每日 AI 新聞快報")).toBeTruthy();
    fireEvent.click(brief);
    fireEvent.change(screen.getByRole("spinbutton", { name: "從幾點開始（台北時間，0–23）" }), { target: { value: "8" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "至少要幾則新聞" }), { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存教學設定" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const body = puts[0] as { daily_brief: Record<string, unknown> };
    expect(body.daily_brief).toEqual({ daily_brief_enabled: true, daily_brief_hour: 8, daily_brief_min_stories: 6 });
    expect(body).not.toHaveProperty("drama");
  });

  it("saves the shared part on its own: the stance, the topics to avoid and the token budget", async () => {
    const puts = stubFetch();
    manager();
    fireEvent.click(await screen.findByRole("tab", { name: "共用" }));
    const stance = await screen.findByRole("textbox", { name: "頻道立場" });
    expect(stance).toHaveProperty("value", "");
    fireEvent.change(stance, { target: { value: "1. 先把帳算清楚再花錢" } });
    fireEvent.change(screen.getByRole("textbox", { name: "要避開的題材" }), { target: { value: "Stocks\n  Elections  \n" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "每月模型 token 上限（百萬）" }), { target: { value: "30" } });
    expect(screen.getByText(/API 已用 1,500 \/ 20,000,000 個 token/)).toBeTruthy();
    expect(screen.getByText(/呼叫模型 3 次（其中 1 次失敗）/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "自動產生草稿" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "儲存共用設定" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ channel_stance: "1. 先把帳算清楚再花錢", topic_avoid: ["Stocks", "Elections"], monthly_token_budget_millions: 30 });
    expect((await screen.findByText("已儲存", { selector: "[role=status]" })).textContent).toBe("已儲存");
  });

  it("names the media vendors a turned-on switch still needs a key for", () => {
    expect(missingMediaKeys({ image_provider: "gemini", clip_provider: "minimax", music_provider: "gemini" }, ["gemini"])).toEqual(["minimax"]);
    expect(missingMediaKeys({ image_provider: "gemini", clip_provider: "gemini", music_provider: "gemini" }, ["gemini", "anthropic"])).toEqual([]);
    expect(missingMediaKeys({ image_provider: "minimax", clip_provider: "minimax", music_provider: "gemini" }, [])).toEqual(["gemini", "minimax"]);
    expect(mediaChoice(view.media_options as never, "clips", "minimax", "MiniMax-H3")?.usd_per_second).toBe(0.13);
    expect(mediaChoice(view.media_options as never, "clips", "gemini", "nope")).toBeNull();
  });

  it("allows paid pictures and clips on the shared part: follows the clip model, warns about a missing key, and saves its own fields alone", async () => {
    const puts = stubFetch();
    const card = (await openShared())("付費生圖與生片");
    const inside = within(card);
    fireEvent.click(inside.getByRole("checkbox", { name: "允許付費生圖與生片" }));
    // Every chosen vendor is Gemini, which has a key: nothing to warn about yet.
    expect(inside.queryByRole("alert")).toBeNull();
    const resolutions = () => [...(inside.getByRole("combobox", { name: "片段解析度" }) as HTMLSelectElement).options].map((option) => option.value);
    expect(resolutions()).toEqual(["720p", "1080p"]);
    expect(inside.getAllByRole("option", { name: /MiniMax API \(沒有金鑰\)/ })).toHaveLength(3);
    fireEvent.change(inside.getByRole("combobox", { name: "片段廠商（圖生影片）" }), { target: { value: "minimax" } });
    expect(inside.getByRole("combobox", { name: "片段模型" })).toHaveProperty("value", "MiniMax-H3");
    expect(resolutions()).toEqual(["768p", "2k"]);
    expect(inside.getByRole("combobox", { name: "片段預設秒數" })).toHaveProperty("value", "8");
    expect(inside.getByRole("alert").textContent).toContain("網站還沒有 MiniMax API 的金鑰");
    expect(inside.getByRole("link", { name: "到 AI 設定填金鑰" }).getAttribute("href")).toContain("/admin/ai-accounts?tab=api&provider=ai_vendors");
    fireEvent.change(inside.getByRole("spinbutton", { name: "單支最多花費（美元）" }), { target: { value: "120" } });
    fireEvent.click(inside.getByRole("checkbox", { name: /設定圖自動選/ }));
    fireEvent.click(inside.getByRole("checkbox", { name: "旁白由 Jev 判斷每一句都唸對時，自動核准" }));
    fireEvent.click(inside.getByRole("checkbox", { name: "日文" }));
    fireEvent.click(inside.getByRole("button", { name: "儲存付費媒體設定" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const body = puts[0] as { drama: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(["drama"]);
    expect(Object.keys(body.drama).sort()).toEqual([...MEDIA_KEYS].sort());
    expect(body.drama).toMatchObject({
      drama_enabled: true, clip_provider: "minimax", clip_model: "MiniMax-H3", clip_resolution: "768p", clip_seconds_default: 8, max_usd_per_video: 120,
      auto_pick_look: true, drama_auto_approve_audio: false, drama_caption_locales: ["ja"],
    });
    expect((await inside.findByRole("status")).textContent).toBe("已儲存");
  });

  it("steers the brand stories the host still writes: pace, voice and instructions, saved apart from the paid media", async () => {
    const puts = stubFetch();
    const card = (await openShared())("品牌故事");
    const inside = within(card);
    const inFlight = inside.getByRole("spinbutton", { name: "同時最多幾支在做（1–6）" });
    expect(inFlight).toHaveProperty("value", "1");
    fireEvent.change(inFlight, { target: { value: "3" } });
    const follows = inside.getByRole("checkbox", { name: "旁白聲音跟教學一樣（頻道聲音）" });
    expect(follows).toHaveProperty("checked", true);
    expect(inside.queryByRole("combobox", { name: "聲音" })).toBeNull();
    fireEvent.click(follows);
    // Their voice starts from the channel voice, then differs.
    const name = inside.getByRole("combobox", { name: "聲音" });
    expect(name).toHaveProperty("value", "Sulafat");
    fireEvent.change(name, { target: { value: "Kore" } });
    expect(inside.getByRole("textbox", { name: "撰稿的常設指示" })).toHaveProperty("value", "每集結尾一個懸念");
    fireEvent.change(inside.getByRole("textbox", { name: "查核的常設指示" }), { target: { value: "對照來源" } });
    // The stories' prompts alone: not a drama document's from before its line was retired.
    expect(inside.getByText(/撰稿 · story · story-everyday-zippo · /).tagName).toBe("SUMMARY");
    expect(inside.queryByText(/jingwei/)).toBeNull();
    fireEvent.click(inside.getByRole("button", { name: "儲存品牌故事設定" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ drama: {
      drama_voice: { provider: "gemini", name: "Kore", style: "Relaxed", model: null, rate: "+0%" },
      drama_stage_instructions: { writer: "每集結尾一個懸念", verifier: "對照來源" },
      drama_max_verify_rounds: 3, drama_max_retake_rounds: 2, series_max_in_flight: 3, series_episodes_per_month: 30,
    } });
  });

  it("holds a Short to a length, a voice and languages, and leaves the retired line's settings out of the save", async () => {
    stubFetch();
    const shared = await openShared();
    const longest = await screen.findByRole("spinbutton", { name: "最長（秒）" });
    const inside = within(shared("Shorts 成片規格"));
    expect(longest).toHaveProperty("value", "55");
    fireEvent.change(longest, { target: { value: "45" } });
    fireEvent.click(inside.getByRole("checkbox", { name: "英文" }));
    fireEvent.click(inside.getByRole("checkbox", { name: "品管全過就核准" }));
    fireEvent.change(inside.getByRole("combobox", { name: "聲音" }), { target: { value: "Kore" } });
    fireEvent.click(inside.getByRole("button", { name: "儲存 Shorts 設定" }));
    await waitFor(() => expect(shortsPuts).toHaveLength(1));
    expect(shortsPuts[0]).toEqual({
      seconds_min: 25, seconds_max: 45, voice: { provider: "gemini", name: "Kore", style: null, model: null, rate: "+0%" },
      locales: ["en", "ja"], made_for_kids: false, auto_approve: false,
    });
    expect((await inside.findByRole("status")).textContent).toBe("已儲存");
    // The calendar, the budgets and the standing consent have no form any more.
    expect(screen.queryByRole("spinbutton", { name: /NT\$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /開跑|自動上架/ })).toBeNull();
  });

  it("shows the server's reason when it refuses the Shorts settings, and reads them again on request", async () => {
    stubFetch();
    const usual = vi.mocked(fetch).getMockImplementation() as typeof fetch;
    let refuse = true;
    vi.mocked(fetch).mockImplementation((input, init) => (refuse && String(input).endsWith("/admin/video-shorts/settings")
      ? Promise.resolve(Response.json({ code: "video_shorts_settings_invalid", detail: "最短秒數不能大於最長秒數" }, { status: 422 })) : usual(input, init)));
    await openShared();
    expect(await screen.findByText("讀不到 Shorts 設定")).toBeTruthy();
    refuse = false;
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    const save = await screen.findByRole("button", { name: "儲存 Shorts 設定" });
    refuse = true;
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toBe("最短秒數不能大於最長秒數");
  });

  it("shows a vendor without a key and keeps a reader from saving on every part", async () => {
    stubFetch();
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoSettings /><AdminVideoModelSettings /></AdminOperationsProvider>);
    expect(await screen.findByText(/要有「管理設定」權限才能修改/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "儲存教學設定" })).toHaveProperty("disabled", true);
    expect(await screen.findByRole("button", { name: "儲存影片模型" })).toHaveProperty("disabled", true);
    expect(screen.getAllByRole("option", { name: "OpenAI API (沒有金鑰)" }).length).toBe(STAGES.length);
    expect(screen.getAllByRole("option", { name: "Claude Code (訂閱帳號) (主機代理未設定)" }).length).toBe(STAGES.length);
    fireEvent.click(screen.getByRole("tab", { name: "共用" }));
    expect(await screen.findByRole("button", { name: "儲存共用設定" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/Claude Code 與 Codex 的訂閱帳號分別按 A、B、C… 的順序輪流/)).toBeTruthy();
    for (const name of ["儲存付費媒體設定", "儲存 Shorts 設定", "儲存品牌故事設定"]) expect(await screen.findByRole("button", { name })).toHaveProperty("disabled", true);
  });

  it("offers Codex subscription beside Claude Code for a video stage", async () => {
    const puts = stubFetch();
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "settings.manage"])}><AdminVideoModelSettings /></AdminOperationsProvider>);
    const writer = await screen.findByRole("group", { name: "撰稿" });
    fireEvent.change(writer.querySelectorAll("select")[0], { target: { value: "codex" } });
    expect((writer.querySelectorAll("select")[1] as HTMLSelectElement).value).toBe("gpt-6-sol");
    fireEvent.click(screen.getByRole("button", { name: "儲存影片模型" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect((puts[0] as { stage_models: Record<string, unknown> }).stage_models.writer).toEqual({ provider: "codex", model: "gpt-6-sol" });
  });

  it("tells a content reviewer which role changes these settings, and opens an old drama or Shorts link on the tutorial part", async () => {
    stubFetch();
    window.history.replaceState(null, "", "/zh-TW/admin/videos?tab=settings&section=drama");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"], ["content"])}><AdminVideoSettings /></AdminOperationsProvider>);
    expect(await screen.findByText("你目前登入的帳號，後台角色是：內容。")).toBeTruthy();
    expect(screen.getByText("改用站主（Owner）帳號登入就能修改；或請站主到後台「使用者」頁，替這個帳號加上「營運」角色。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "儲存教學設定" })).toHaveProperty("disabled", true);
    // The host's drama and Shorts lines are retired, and their sections went with them (2026-12-25).
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["教學影片", "共用"]);
    fireEvent.click(screen.getByRole("tab", { name: "共用" }));
    expect(await screen.findByRole("checkbox", { name: "允許付費生圖與生片" })).toHaveProperty("disabled", true);
    const params = new URL(window.location.href).searchParams;
    expect(params.get("section")).toBe("shared");
    expect(params.get("tab")).toBe("settings");
    // The videos' Drive backup card moved to /admin/drive (2026-12-24); the tab keeps the way there.
    const moved = screen.getByRole("link", { name: "前往雲端硬碟" });
    expect(moved.getAttribute("href")).toBe("/admin/drive#video-backup-settings");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/admin/video-backup/"))).toBe(false);
  });
});
