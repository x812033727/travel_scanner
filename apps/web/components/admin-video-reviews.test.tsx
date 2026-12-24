import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminOperationsProvider } from "./admin-operations-provider";
import { BROWSE_STATES } from "./admin-video-browser";
import { finalApproved, publishState, type Review, UploadPackage, VIDEO_CATEGORIES, youtubeVideoId } from "./admin-video-review-card";
import { AdminVideoReviews, REFRESH_MS } from "./admin-video-reviews";
import { AdminVideoSeries } from "./admin-video-series";
import type { AdminBootstrap } from "@/lib/admin-operations";

vi.mock("@/components/header-session", () => ({ useHeaderSession: () => ({ user: null, sessionIdentity: null, status: undefined }) }));

function bootstrap(capabilities: string[]): AdminBootstrap {
  return { admin_roles: [], admin_capabilities: capabilities, navigation: [], pending_counts: {}, system_status: {}, environment: "test", can_deploy: false, can_manage_database: false };
}

const summary = {
  slug: "ai-model-choice", title: "AI 模型怎麼挑", stage: "final", youtube_video_id: null,
  last_synced_at: "2026-09-25T05:00:00Z", pending: 2,
  checklist: [{ key: "brief", label: "企劃", done: true }, { key: "final", label: "成片", done: false }],
};
const outline = {
  id: "11111111-1111-4111-8111-111111111111", gate: "outline", content_sha256: "a".repeat(64), summary: "三個大綱",
  payload: { brief: "# 企劃", options: [{ key: "A", title: "判斷方法框架" }, { key: "B", title: "從情境開始" }] },
  files: [], status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-25T05:00:00Z",
};
const final = {
  id: "22222222-2222-4222-8222-222222222222", gate: "final", content_sha256: "b".repeat(64), summary: "成片 10:00",
  payload: { checks: { ok: true, problems: [] }, chapters: [{ time: "0:00", title: "開場" }] },
  files: [{ role: "preview", sha256: "c".repeat(64), size: 10, content_type: "video/mp4" }],
  status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-25T05:00:00Z",
};
const animeRuntimeSpec = { body_target_seconds: 1320, op_ed_budget_seconds: 180, broadcast_slot_seconds: 1800, slot_reserve_seconds: 300 };
const measuredRuntimeProof = {
  basis: "measured", production_policy: "long-anime-v1", policy_hash: "d".repeat(64), runtime_spec: animeRuntimeSpec, fps: 30,
  body_frames: 39435, op_ed_frames: 540, presentation_frames: 39975, body_seconds: 1314.5, op_ed_seconds: 18, presentation_seconds: 1332.5,
  speech_hash: "e".repeat(16), final_sha256: final.content_sha256,
};
const nativeActionScene = {
  id: "crossing", chapter: "Act 1", template: "shot", prompt: "A narrow footbridge above a ravine", lines: [],
  action: { description: "The bridge breaks beneath the ensemble as they pass the medicine bag forward.", motion: "Track the falling boards, then follow the bag into the youngest member's hands.", seconds: 6 },
};
const nativeScriptPayload = {
  production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec, runtime_policy_hash: measuredRuntimeProof.policy_hash, check_status: "current", minutes: 22,
  scenes: [nativeActionScene], coverage: { hook: "有", conflict: "有", turn: "有", high_tension: ["有", "弱"], consequences: "無", closure: "有" },
};

// One page of the catalog under the groups (admin-video-browser.tsx), with the counts the server
// would put on the pills, worked out from the items the way the server does.
type Item = { slug: string; category?: string | null; dropped_at?: string | null; youtube_video_id?: string | null } & Record<string, unknown>;
const browseState = (item: Item) => (item.dropped_at ? "dropped" : item.youtube_video_id ? "published" : "working");
function pageOf(items: Item[], extra: Record<string, unknown> = {}) {
  return {
    items, total: items.length, page: 1, pages: items.length ? 1 : 0,
    facets: {
      category: [...VIDEO_CATEGORIES, "none"].map((code) => ({ code, count: items.filter((item) => (item.category ?? "none") === code).length })),
      state: BROWSE_STATES.map((code) => ({ code, count: items.filter((item) => browseState(item) === code).length })),
    },
    ...extra,
  };
}
/** A fetch stub that answers the catalog from `items` (read at call time) and everything else from `answer`. */
const withBrowse = (answer: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, items: Item[] | (() => Item[]) = []) =>
  vi.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input).includes("/admin/videos/browse")
    ? Promise.resolve(Response.json(pageOf(typeof items === "function" ? items() : items)))
    : answer(input, init)));
const tableRows = (table: HTMLElement) => [...table.querySelectorAll("tbody tr")].map((row) => row.textContent ?? "");

function stubFetch() {
  const posts: Array<{ url: string; method: string; body: unknown }> = [];
  let category: string | null = null;
  const fetchMock = withBrowse((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" || init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, method: init.method, body });
      if (init.method === "PUT") {
        if (url.endsWith("/category")) category = body.category as string | null;
        return Promise.resolve(Response.json({ ...summary, category, reviews: [outline, final] }));
      }
      return Promise.resolve(Response.json({ ...outline, status: "approved" }));
    }
    const body = url.endsWith("/admin/videos?shorts=exclude") ? [summary] : { ...summary, category, reviews: [outline, final] };
    return Promise.resolve(Response.json(body));
  });
  vi.stubGlobal("fetch", fetchMock);
  return posts;
}

afterEach(() => {
  vi.unstubAllGlobals();
  // jsdom has no clipboard; a test that defines one must not leak it into the fallback test.
  delete (navigator as { clipboard?: unknown }).clipboard;
  window.history.replaceState(null, "", "/");
  // A test that pins the clock with vi.setSystemTime must not leave the next one living on its day.
  vi.useRealTimers();
});

describe("AdminVideoReviews", () => {
  it("shows an external final's missing main-worker handoff in the catalog and detail without queuing work", async () => {
    const imported = {
      ...summary, pending: 0, ready_to_upload: false, worker_state: "not_adopted",
      checklist: [{ key: "final_video_approved", label: "成片核准", done: true }],
      locales_decided_at: "2026-10-05T00:00:00Z",
      locales: { en: { metadata: true, captions: true, dub: false } },
      languages: { en: { metadata: { state: "ready" }, captions: { state: "working" } } },
    };
    const fetchMock = withBrowse(() => Promise.resolve(Response.json({ ...imported, reviews: [{ ...final, status: "approved" }] })), [imported]);
    vi.stubGlobal("fetch", fetchMock);
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const table = await screen.findByRole("table", { name: "全部影片" });
    expect(within(table).getByText("主工人未接手")).toBeTruthy();
    expect(within(table).getByText("語言尚未完成")).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: "AI 模型怎麼挑" }));
    await screen.findByRole("heading", { name: "AI 模型怎麼挑" });
    expect(screen.getAllByText(/請從原製作流程及已核准素材接續/).some((element) => !element.classList.contains("sr-only"))).toBe(true);
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("lists videos, opens one, and approves an outline only once an option is chosen", async () => {
    const posts = stubFetch();
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /AI 模型怎麼挑/ }));
    const approve = await screen.findByRole("button", { name: "用這個大綱" });
    expect(approve).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("radio", { name: /選項 B/ }));
    expect(approve).toHaveProperty("disabled", false);
    fireEvent.click(approve);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].url).toContain(`/admin/videos/ai-model-choice/reviews/${outline.id}/decision`);
    expect(posts[0].body).toEqual({ decision: "approve", choice: "B" });
    expect(window.location.search).toContain("video=ai-model-choice");
  });

  it("plays the preview through the admin file route and needs a reason to send a cut back", async () => {
    stubFetch();
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    const { container } = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "成片" });
    expect(container.querySelector("video")?.getAttribute("src")).toBe(`/api/admin-video-files/ai-model-choice/${"c".repeat(64)}`);
    const sendBack = card.querySelector("button:last-of-type") as HTMLButtonElement;
    expect(sendBack.textContent).toBe("退回");
    expect(sendBack.disabled).toBe(true);
    fireEvent.change(card.querySelector("textarea") as HTMLTextAreaElement, { target: { value: "片頭太長" } });
    expect(sendBack.disabled).toBe(false);
    // Only a drama's script gate has a discussion; a tutorial's outline and final cut have none.
    expect(within(card).queryByRole("region", { name: "討論" })).toBeNull();
    expect(within(screen.getByRole("article", { name: "大綱" })).queryByRole("region", { name: "討論" })).toBeNull();
  });

  it("lets a reader look but not decide", async () => {
    stubFetch();
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const approve = await screen.findByRole("button", { name: "核准" });
    expect(approve).toHaveProperty("disabled", true);
    expect(screen.queryByText("放棄這支影片")).toBeNull();
  });

  it("lets a content manager request one retry for a blocked video", async () => {
    const blocked = { ...summary, stage: "blocked", pending: 0, checklist: [{ key: "blocked", label: "卡住，需要人處理：writer failed twice", done: false }] };
    const request = "2b06f60f-1026-477a-9d40-28683b00a22e";
    let pending = false;
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") { posts.push(url); pending = true; }
      const value = { ...blocked, retry_request_id: pending ? request : null, retry_acknowledged_id: null };
      return Promise.resolve(Response.json(url.endsWith("/admin/videos?shorts=exclude") ? [value] : { ...value, reviews: [] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "重試這支影片" }));
    await waitFor(() => expect(posts).toEqual([expect.stringContaining("/admin/videos/ai-model-choice/retry")]));
    expect(await screen.findByText("已提出重試，工人下一輪會接手。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重試這支影片" })).toBeNull();
  });

  it("shows a blocked video's reason to a reader without the retry action", async () => {
    const blocked = { ...summary, stage: "blocked", pending: 0, checklist: [{ key: "blocked", label: "卡住，需要人處理：缺金鑰", done: false }] };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).endsWith("/admin/videos?shorts=exclude") ? [blocked] : { ...blocked, reviews: [] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    expect(await screen.findByText("卡住，需要人處理：缺金鑰")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重試這支影片" })).toBeNull();
  });

  // 奇聞檔案局 and 原來如此事務所 are made locally and imported since 2026-12: only the host worker
  // answers a retry, so a blocked imported or hand-pushed video offers none.
  it.each([
    ["imported", { checklist: [{ key: "blocked", label: "卡住，需要人處理：匯入的影片", done: false }, { key: "imported", label: "外部匯入", done: true }] }, []],
    ["hand-pushed", { checklist: [{ key: "blocked", label: "卡住，需要人處理：手動推送", done: false }] }, [{ ...final, payload: { ...final.payload, hand_pushed: true } }]],
  ])("offers no retry for a blocked %s video, which the worker did not make", async (_kind, fields, reviews) => {
    const blocked = { ...summary, stage: "blocked", pending: 0, ...fields };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).endsWith("/admin/videos?shorts=exclude") ? [blocked] : { ...blocked, reviews }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    expect(await screen.findByText(fields.checklist[0].label)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "影片卡住了" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重試這支影片" })).toBeNull();
  });

  it("offers to drop a video linked to YouTube too, saying YouTube itself is left alone", async () => {
    const linked = { ...summary, youtube_video_id: "efSy-Jxq-s8" };
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") posts.push(url);
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([linked]));
      return Promise.resolve(Response.json({ ...linked, reviews: [] }));
    }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    fireEvent.click(await screen.findByText("放棄這支影片", { selector: "summary" }));
    expect(screen.getByText(/在這裡放棄不會動到 YouTube/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "放棄的原因（必填）" }), { target: { value: "重製版已取代，YouTube 上的舊片已刪" } });
    fireEvent.click(screen.getByRole("button", { name: "放棄這支影片" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toContain("/admin/videos/ai-model-choice/drop");
    confirm.mockRestore();
  });

  it("drops a video with a reason once confirmed, then shows it as dropped", async () => {
    let dropped = false;
    const posts: Array<{ url: string; body: unknown }> = [];
    const droppedFields = () => (dropped ? { dropped_at: "2026-09-25T13:00:00Z", dropped_note: "第二批做過了" } : {});
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        dropped = true;
      }
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([{ ...summary, ...droppedFields() }]));
      const reviews = dropped ? [{ ...outline, status: "superseded" }] : [outline];
      return Promise.resolve(Response.json({ ...summary, ...droppedFields(), reviews }));
    }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    fireEvent.click(await screen.findByText("放棄這支影片", { selector: "summary" }));
    const button = screen.getByRole("button", { name: "放棄這支影片" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "放棄的原因（必填）" }), { target: { value: "第二批做過了" } });
    fireEvent.click(button);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(confirm).toHaveBeenCalledOnce();
    expect(posts[0].url).toContain("/admin/videos/ai-model-choice/drop");
    expect(posts[0].body).toEqual({ note: "第二批做過了" });
    expect((await screen.findByRole("status")).textContent).toContain("第二批做過了");
    expect(screen.queryByText("放棄這支影片", { selector: "summary" })).toBeNull();
    confirm.mockRestore();
  });

  it("shows a character's sheets as radio cards and approves only once one is chosen", async () => {
    const look = {
      id: "33333333-3333-4333-8333-333333333333", gate: "look", subject: "jingwei", content_sha256: "d".repeat(64), summary: "精衛 的設定圖 2 張，judge 建議 B",
      payload: { subject: "jingwei", character: { name: "精衛", description: "a girl of about twelve", voice: "gemini:Kore" }, suggested: "B", options: [{ key: "A", index: 1, file_role: "candidate_a", judge: { overall: 6, problems: ["six fingers"] } }, { key: "B", index: 2, file_role: "candidate_b", judge: { overall: 9, problems: [] } }] },
      files: [{ role: "candidate_a", sha256: "e".repeat(64), size: 10, content_type: "image/png" }, { role: "candidate_b", sha256: "f".repeat(64), size: 10, content_type: "image/png" }],
      status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-26T05:00:00Z",
    };
    const board = {
      id: "44444444-4444-4444-8444-444444444444", gate: "storyboard", content_sha256: "1".repeat(64), summary: "分鏡 2 鏡，judge 最低 5/10，1 鏡待修",
      payload: { shots: [{ id: "opening", chapter: "發鳩山", prompt: "wide shot", seconds: 9.5, file_role: "shot_01", needs_review: false, judge: { overall: 8, problems: [] } }, { id: "bird", chapter: null, prompt: "close-up of a bird", seconds: 8, file_role: "shot_02", needs_review: true, judge: { overall: 5, problems: ["no bird"] } }], judge: { overall: 5, problems: ["no bird"] }, duplicates: [{ a: "opening", b: "bird", distance: 3 }] },
      files: [{ role: "shot_01", sha256: "2".repeat(64), size: 10, content_type: "image/png" }, { role: "shot_02", sha256: "3".repeat(64), size: 10, content_type: "image/png" }, { role: "contact_sheet", sha256: "4".repeat(64), size: 10, content_type: "image/png" }],
      status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-26T05:10:00Z",
    };
    const posts: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return Promise.resolve(Response.json({ ...look, status: "approved", choice: "B" }));
      }
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([{ ...summary, format: "drama", media_usd: 12.5, clip_seconds: 96 }]));
      return Promise.resolve(Response.json({ ...summary, format: "drama", reviews: [look, board] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    const { container } = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "角色設定圖：精衛" });
    expect(card.textContent).toContain("聲音 gemini:Kore");
    const images = [...card.querySelectorAll("img")].map((image) => image.getAttribute("src"));
    expect(images).toEqual([`/api/admin-video-files/ai-model-choice/${"e".repeat(64)}`, `/api/admin-video-files/ai-model-choice/${"f".repeat(64)}`]);
    expect(card.textContent).toContain("judge 建議");
    expect(card.textContent).toContain("judge 6/10：six fingers");
    const approve = screen.getByRole("button", { name: "用這張" });
    expect(approve).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("radio", { name: /設定圖 B/ }));
    expect(approve).toHaveProperty("disabled", false);
    fireEvent.click(approve);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].url).toContain(`/reviews/${look.id}/decision`);
    expect(posts[0].body).toEqual({ decision: "approve", choice: "B" });

    const storyboard = screen.getByRole("article", { name: "分鏡" });
    expect(storyboard.textContent).toContain("judge 5/10：no bird");
    expect(storyboard.textContent).toContain("相鄰鏡頭太像：opening／bird");
    expect(storyboard.textContent).toContain("沒有一次通過 judge");
    expect(storyboard.textContent).toContain("9.5 秒");
    expect(storyboard.querySelectorAll("li img").length).toBe(2);
    expect(container.querySelector("details img")?.getAttribute("src")).toBe(`/api/admin-video-files/ai-model-choice/${"4".repeat(64)}`);
    expect(screen.getByRole("button", { name: "核准分鏡" })).toHaveProperty("disabled", false);
  });

  it("queues a drama episode from the form, lists the requests and withdraws a queued one", async () => {
    // A withdrawn request drops off the list a week after it was filed, so the clock is pinned to the
    // morning of these fixtures; on the wall clock this test went red on 2026-10-03. Only Date is mocked.
    vi.setSystemTime(new Date("2026-09-26T07:00:00Z"));
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    type Row = Record<string, unknown> & { id: string; status: string; created_at: string };
    let requests: Row[] = [
      { id: "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b", premise: "精衛填海：炎帝最小的女兒在東海溺水。", title: null, source_guide: null, style_preset: "cinematic-3d", target_minutes: 3, note: "旁白慢一點", status: "queued", slug: null, created_at: "2026-09-26T05:00:00Z", started_at: null, finished_at: null, cancelled_at: null },
      { id: "7a2e3d4c-5b6a-4f7e-9b8c-0d1e2f3a4b5c", premise: "夸父逐日", title: "夸父", source_guide: "shanhaijing-kuafu", style_preset: "ink-wash", target_minutes: 2, note: null, status: "started", slug: "kuafu-chases-the-sun", created_at: "2026-09-26T04:00:00Z", started_at: "2026-09-26T04:10:00Z", finished_at: null, cancelled_at: null },
    ];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/drama-requests") && method === "POST") {
        const body = JSON.parse(String(init?.body));
        requests = [{ ...requests[0], id: "new", premise: body.premise, style_preset: body.style_preset, target_minutes: body.target_minutes, note: null, created_at: "2026-09-26T06:00:00Z" }, ...requests];
        return Promise.resolve(Response.json(requests[0], { status: 201 }));
      }
      if (method === "DELETE") {
        requests = requests.map((request) => (url.endsWith(request.id) ? { ...request, status: "cancelled", cancelled_at: "2026-09-26T06:30:00Z" } : request));
        return Promise.resolve(Response.json(requests[0]));
      }
      if (url.endsWith("/drama-requests")) return Promise.resolve(Response.json({ requests }));
      if (url.includes("/admin/video-automation/series")) return Promise.resolve(Response.json({ series: [] }));
      return Promise.resolve(Response.json([]));
    }));
    // The drama tab left /admin/videos on 2026-12-24; its workspace is rendered on its own until it is removed.
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoSeries onOpenVideo={() => undefined} /></AdminOperationsProvider>);
    // Requests from before one-offs were series (no series_slug) still show as a queue.
    const queue = await screen.findByRole("region", { name: "發起的漫劇" });
    expect(queue.textContent).toContain("排隊中");
    expect(queue.textContent).toContain("製作中");
    expect(queue.textContent).toContain("改編文章 shanhaijing-kuafu");
    expect(screen.getByRole("button", { name: "打開 kuafu-chases-the-sun" })).toBeTruthy();

    fireEvent.click(screen.getByText("新的漫劇", { selector: "summary" }));
    const submit = screen.getByRole("button", { name: "排進製作" });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "故事前提（必填）" }), { target: { value: "  大禹治水  " } });
    expect(screen.getByRole("option", { name: "扁平插畫解說" })).toHaveProperty("value", "flat-explainer");
    fireEvent.change(screen.getByRole("combobox", { name: "風格" }), { target: { value: "ink-wash" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "長度（分鐘：漫劇 1–8，解說 8–20）" }), { target: { value: "2" } });
    fireEvent.change(screen.getByRole("textbox", { name: "改編站上文章（slug，選填）" }), { target: { value: "Not A Slug" } });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "改編站上文章（slug，選填）" }), { target: { value: "" } });
    expect(submit).toHaveProperty("disabled", false);
    fireEvent.click(submit);
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    const post = calls.find((call) => call.method === "POST");
    expect(post?.url).toContain("/admin/video-automation/drama-requests");
    expect(post?.body).toEqual({ premise: "大禹治水", style_preset: "ink-wash", target_minutes: 2 });
    await waitFor(() => expect(screen.getByRole("region", { name: "發起的漫劇" }).textContent).toContain("大禹治水"));

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getAllByRole("button", { name: "取消" })[0]);
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
    expect(calls.find((call) => call.method === "DELETE")?.url).toContain("/admin/video-automation/drama-requests/new");
    await waitFor(() => expect(screen.getByRole("region", { name: "發起的漫劇" }).textContent).toContain("已取消"));
    confirm.mockRestore();
  });

  it("keeps a queued or started request however old, and drops a finished or withdrawn one a week after it was filed", async () => {
    vi.setSystemTime(new Date("2026-10-10T00:00:00Z"));
    const base = { title: null, source_guide: null, style_preset: "cinematic-3d", target_minutes: 3, note: null, slug: null, started_at: null, finished_at: null, cancelled_at: null };
    const requests = [
      { ...base, id: "a", premise: "精衛填海", status: "queued", created_at: "2026-09-20T00:00:00Z" },
      { ...base, id: "b", premise: "夸父逐日", status: "started", created_at: "2026-09-20T00:00:00Z" },
      { ...base, id: "c", premise: "大禹治水", status: "done", created_at: "2026-10-03T00:01:00Z" },
      { ...base, id: "d", premise: "女媧補天", status: "done", created_at: "2026-10-02T23:59:00Z" },
      { ...base, id: "e", premise: "后羿射日", status: "cancelled", created_at: "2026-10-02T23:59:00Z" },
    ];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/drama-requests")) return Promise.resolve(Response.json({ requests }));
      if (url.includes("/admin/video-automation/series")) return Promise.resolve(Response.json({ series: [] }));
      return Promise.resolve(Response.json([]));
    }));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoSeries onOpenVideo={() => undefined} /></AdminOperationsProvider>);
    const queue = await screen.findByRole("region", { name: "發起的漫劇" });
    expect(within(queue).getAllByRole("listitem")).toHaveLength(3);
    for (const premise of ["精衛填海", "夸父逐日", "大禹治水"]) expect(queue.textContent).toContain(premise);
    for (const premise of ["女媧補天", "后羿射日"]) expect(queue.textContent).not.toContain(premise);
  });

  it("offers a dub the check gave up on as an unchecked download, with the lines it failed", async () => {
    const languages = {
      id: "57575757-5757-4575-8575-575757575757", gate: "languages", content_sha256: "5".repeat(64), summary: "語言：ko 標題說明、CC、配音跳過",
      payload: { locales: { ko: { metadata: "ready", captions: "ready", dub: {
        status: "skipped", reason: "Jev still hears 6h4n wrong after 2 retakes and 2 rewording rounds",
        unchecked: { file: "ko.m4a", format: "m4a", file_role: "dub_unchecked_ko", sha256: "4".repeat(64), lines: [{ id: "6h4n", at_seconds: 333.6, intended: "625×880mm", heard: "620×880mm" }, { id: "x9", at_seconds: null, intended: null, heard: null }] },
      } } } },
      files: [{ role: "dub_unchecked_ko", sha256: "4".repeat(64), size: 10, content_type: "audio/mp4" }],
      status: "approved", choice: null, note: null, decided_at: "2026-10-24T01:51:00Z", created_at: "2026-10-24T01:51:00Z",
    };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([summary]));
      return Promise.resolve(Response.json({ ...summary, ready_to_upload: false, locales_decided_at: "2026-10-18T08:47:00Z", locales: { ko: { metadata: true, captions: true, dub: true } }, reviews: [languages] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "語言" });
    const link = within(card).getByRole("link", { name: "下載 ko.m4a（沒過自動檢查）" });
    expect(link.getAttribute("href")).toContain(`/api/admin-video-files/${summary.slug}/${"4".repeat(64)}`);
    expect(link.getAttribute("download")).toBe("ko.m4a");
    expect(card.textContent).toContain("自動檢查判錯的句子，聽過再決定要不要上傳：");
    expect(card.textContent).toContain("5:33.6 應該是「625×880mm」，聽到「620×880mm」");
    expect(card.textContent).toContain("— 應該是「x9」，聽到「—」");
    // Nothing to upload as a passed track, so no Studio steps for it.
    expect(within(card).queryByText("配音要在 Studio 上傳")).toBeNull();
  });

  it("shows a languages batch with each part's state and file and the Studio steps, and approves it as uploaded", async () => {
    // The payload and files are what the worker sends (docs/videos/LANGUAGES.md): a state per part
    // per language, the worker's reason when it gave one up, and a file per finished part.
    const languages = {
      id: "55555555-5555-4555-8555-555555555555", gate: "languages", content_sha256: "7".repeat(64), summary: "語言：en 三項完成、ja 配音跳過",
      payload: { locales: { ja: { metadata: "ready", captions: "ready", dub: { status: "skipped", reason: "1.15 倍還塞不下" } }, en: { metadata: "ready", captions: "ready", dub: "ready" } } },
      files: [
        { role: "description_en", sha256: "8".repeat(64), size: 10, content_type: "text/plain" },
        { role: "captions_en", sha256: "9".repeat(64), size: 10, content_type: "application/x-subrip" },
        { role: "dub_en", sha256: "1".repeat(64), size: 10, content_type: "audio/mp4" },
        { role: "description_ja", sha256: "2".repeat(64), size: 10, content_type: "text/plain" },
        { role: "captions_ja", sha256: "3".repeat(64), size: 10, content_type: "application/x-subrip" },
      ],
      status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-27T05:00:00Z",
    };
    const posts: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return Promise.resolve(Response.json({ ...languages, status: "approved" }));
      }
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([summary]));
      return Promise.resolve(Response.json({ ...summary, ready_to_upload: false, locales_decided_at: "2026-09-27T04:30:00Z", locales: { en: { metadata: true, captions: true, dub: true }, ja: { metadata: true, captions: true, dub: true } }, reviews: [languages] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "語言" });
    expect(card.textContent).toContain("語言：en 三項完成、ja 配音跳過");
    // English first whatever the payload's order, every part with its state and its file.
    const rows = [...card.querySelectorAll("li")].map((row) => row.textContent);
    expect(rows[0]).toContain("英文");
    expect(rows[0]).toContain("配音已完成");
    expect(rows[1]).toContain("日文");
    expect(rows[1]).toContain("配音跳過（1.15 倍還塞不下）");
    expect(within(card).getByRole("link", { name: "下載 en.m4a" }).getAttribute("href")).toContain(`/api/admin-video-files/${summary.slug}/${"1".repeat(64)}`);
    expect(within(card).getByRole("link", { name: "下載 description.en.txt" }).getAttribute("href")).toContain("8".repeat(64));
    expect(within(card).getByRole("link", { name: "下載 ja.srt" }).getAttribute("href")).toContain("3".repeat(64));
    expect(within(card).queryByRole("link", { name: "下載 ja.m4a" })).toBeNull();
    // A dub track is the one part only the owner can upload, so the Studio steps are there.
    expect(card.textContent).toContain("配音要在 Studio 上傳");
    expect(card.textContent).toContain("「新增語言」");
    const approve = screen.getByRole("button", { name: "我已經在 Studio 傳好這些配音" });
    expect(approve).toHaveProperty("disabled", false);
    fireEvent.click(approve);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].url).toContain(`/reviews/${languages.id}/decision`);
    expect(posts[0].body).toEqual({ decision: "approve" });
  });

  it("still reads a dubs review from before the languages gate", async () => {
    const dubs = {
      id: "55555555-5555-4555-8555-555555555555", gate: "dubs", content_sha256: "7".repeat(64), summary: "配音：en 完成、ja 跳過",
      payload: { locales: { en: { file: "en.m4a", file_role: "dub_en", status: "ready" }, ja: { status: "skipped", reason: "1.15 倍還塞不下" } } },
      files: [{ role: "dub_en", sha256: "8".repeat(64), size: 10, content_type: "audio/mp4" }],
      status: "approved", choice: null, note: null, decided_at: "2026-09-27T06:00:00Z", created_at: "2026-09-27T05:00:00Z",
    };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([summary]));
      return Promise.resolve(Response.json({ ...summary, pending: 0, reviews: [dubs] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    fireEvent.click(await screen.findByText("過去的決定", { selector: "summary" }));
    const card = screen.getByRole("article", { name: "配音音軌" });
    expect(within(card).getByRole("link", { name: "下載 en.m4a" }).getAttribute("href")).toContain("8".repeat(64));
    expect(card.textContent).toContain("英文配音已完成");
    expect(card.textContent).toContain("日文配音跳過（1.15 倍還塞不下）");
  });

  it("lets the owner choose each language's parts after the final cut, ticks the captions with a dub, and saves in the page's order", async () => {
    const puts: Array<{ url: string; body: unknown }> = [];
    let locales: Record<string, unknown> = { en: { metadata: true, captions: true, dub: false } };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { locales: Record<string, unknown> };
        puts.push({ url, body });
        locales = body.locales;
        return Promise.resolve(Response.json({ ...summary, locales, reviews: [] }));
      }
      if (url.includes("/admin/video-automation/settings")) return Promise.resolve(Response.json({ caption_locales: ["ja", "ko"], drama: { drama_caption_locales: ["en"] } }));
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([summary]));
      return Promise.resolve(Response.json({
        ...summary, ready_to_upload: false, locales, locales_decided_at: "2026-09-27T04:30:00Z",
        languages: { en: { metadata: { state: "ready" }, captions: { state: "working" } } }, reviews: [{ ...final, status: "approved", decided_at: "2026-09-27T04:00:00Z" }],
      }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const panel = await screen.findByRole("region", { name: "這支影片的語言" });
    const box = (name: string) => within(panel).getByRole("checkbox", { name }) as HTMLInputElement;
    expect(box("英文 標題與說明").checked).toBe(true);
    expect(box("英文 CC 字幕").checked).toBe(true);
    expect(box("英文 配音").checked).toBe(false);
    expect(box("韓文 配音").disabled).toBe(false);
    expect(panel.querySelectorAll("tbody tr"), "a video the pipeline makes offers the worker's three languages").toHaveLength(3);
    // Where the saved parts stand, next to their boxes; the unsaved dub has no state yet.
    const cells = [...panel.querySelectorAll("tbody tr")][0].textContent;
    expect(cells).toContain("已完成");
    expect(cells).toContain("尚未完成");
    const save = within(panel).getByRole("button", { name: "儲存" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(box("韓文 配音"));
    expect(box("韓文 CC 字幕").checked).toBe(true);
    fireEvent.click(box("英文 CC 字幕"));
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].url).toContain("/admin/videos/ai-model-choice/languages");
    expect(puts[0].body).toEqual({ locales: { en: { metadata: true, captions: false, dub: false }, ko: { metadata: false, captions: true, dub: true } } });
    expect((await within(panel).findByRole("status")).textContent).toBe("已儲存");
    await waitFor(() => expect(box("韓文 配音").checked).toBe(true));
    expect(save).toHaveProperty("disabled", true);

    fireEvent.click(within(panel).getByRole("button", { name: "照預設勾選" }));
    await waitFor(() => expect(box("日文 CC 字幕").checked).toBe(true));
    expect(box("日文 標題與說明").checked).toBe(true);
    expect(box("韓文 標題與說明").checked).toBe(true);
    expect(box("英文 標題與說明").checked).toBe(false);
    expect(box("韓文 配音").checked).toBe(false);
    expect(save).toHaveProperty("disabled", false);

    fireEvent.click(within(panel).getByRole("button", { name: "只出繁體中文" }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].body).toEqual({ locales: {} });
    await waitFor(() => expect(box("日文 CC 字幕").checked).toBe(false));
    expect(within(panel).getByRole("button", { name: "只出繁體中文" })).toHaveProperty("disabled", true);
  });

  it("offers an imported video eight languages, the five after en, ja and ko, and saves them in the page's order", async () => {
    const puts: Array<{ url: string; body: unknown }> = [];
    let locales: Record<string, unknown> = { th: { metadata: false, captions: true, dub: true } };
    const imported = { ...summary, checklist: [{ key: "imported", label: "匯入的成片", done: true }], locale_options: ["en", "ja", "ko", "es", "pt", "id", "vi", "th"] };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { locales: Record<string, unknown> };
        puts.push({ url, body });
        locales = body.locales;
        return Promise.resolve(Response.json({ ...imported, locales, reviews: [] }));
      }
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([imported]));
      return Promise.resolve(Response.json({
        ...imported, ready_to_upload: false, locales, locales_decided_at: "2026-10-19T04:30:00Z",
        languages: { th: { captions: { state: "ready" }, dub: { state: "ready" } } }, reviews: [{ ...final, status: "approved", decided_at: "2026-10-19T04:00:00Z" }],
      }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const panel = await screen.findByRole("region", { name: "這支影片的語言" });
    const box = (name: string) => within(panel).getByRole("checkbox", { name }) as HTMLInputElement;
    expect([...panel.querySelectorAll("tbody tr th")].map((cell) => cell.textContent)).toEqual([
      "英文", "日文", "韓文", "西班牙文（拉丁美洲）", "葡萄牙文（巴西）", "印尼文", "越南文", "泰文",
    ]);
    expect(box("泰文 配音").checked).toBe(true);
    expect([...panel.querySelectorAll("tbody tr")][7].textContent).toContain("已完成");
    fireEvent.click(box("西班牙文（拉丁美洲） 配音"));
    fireEvent.click(box("越南文 標題與說明"));
    fireEvent.click(box("英文 CC 字幕"));
    fireEvent.click(within(panel).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(Object.keys((puts[0].body as { locales: Record<string, unknown> }).locales)).toEqual(["en", "es", "vi", "th"]);
    expect(puts[0].body).toEqual({ locales: {
      en: { metadata: false, captions: true, dub: false },
      es: { metadata: false, captions: true, dub: true },
      vi: { metadata: true, captions: false, dub: false },
      th: { metadata: false, captions: true, dub: true },
    } });
  });

  it("offers a pipeline video eight languages, with titles, captions and a dub in each", async () => {
    const puts: Array<{ url: string; body: unknown }> = [];
    let locales: Record<string, unknown> = {};
    const eight = ["en", "ja", "ko", "es", "pt", "id", "vi", "th"];
    const pipeline = { ...summary, locale_options: eight };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { locales: Record<string, unknown> };
        puts.push({ url, body });
        locales = body.locales;
        return Promise.resolve(Response.json({ ...pipeline, locales, reviews: [] }));
      }
      if (url.includes("/admin/video-automation/settings")) return Promise.resolve(Response.json({ caption_locales: eight, drama: { drama_caption_locales: eight } }));
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([pipeline]));
      return Promise.resolve(Response.json({
        ...pipeline, ready_to_upload: false, locales, locales_decided_at: null, languages: {},
        reviews: [{ ...final, status: "approved", decided_at: "2026-10-20T04:00:00Z" }],
      }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const panel = await screen.findByRole("region", { name: "這支影片的語言" });
    const box = (name: string) => within(panel).getByRole("checkbox", { name }) as HTMLInputElement;
    expect(panel.querySelectorAll("tbody tr")).toHaveLength(8);
    // Since 2026-10-20 the worker dubs the five as well: no box is greyed out.
    for (const name of ["西班牙文（拉丁美洲）", "葡萄牙文（巴西）", "印尼文", "越南文", "泰文"]) {
      expect(box(`${name} 標題與說明`).disabled, name).toBe(false);
      expect(box(`${name} CC 字幕`).disabled, name).toBe(false);
      expect(box(`${name} 配音`).disabled, name).toBe(false);
      expect(box(`${name} 配音`).closest("label")?.getAttribute("title"), name).toBeNull();
    }
    expect(box("日文 配音").disabled).toBe(false);

    // The defaults never tick a dub; a dub ticked by hand is saved with its captions.
    fireEvent.click(within(panel).getByRole("button", { name: "照預設勾選" }));
    await waitFor(() => expect(box("泰文 CC 字幕").checked).toBe(true));
    expect(box("泰文 配音").checked).toBe(false);
    fireEvent.click(box("泰文 配音"));
    fireEvent.click(box("葡萄牙文（巴西） 配音"));
    fireEvent.click(within(panel).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const both = { metadata: true, captions: true, dub: false };
    const dubbed = { metadata: true, captions: true, dub: true };
    expect(puts[0].body).toEqual({ locales: Object.fromEntries(eight.map((locale) => [locale, ["pt", "th"].includes(locale) ? dubbed : both])) });
  });

  it("does not infer a story's final approval from early locale choices or an older cut", () => {
    const storySummary = { ...summary, category: "story" as const, locales_decided_at: "2026-10-16T04:00:00Z", ready_to_upload: false };
    expect(finalApproved(storySummary)).toBe(false);
    expect(publishState(storySummary)).toBeNull();
    // A list row omits the story flag, and its category may have been changed by an owner.
    const relabeledSummary = { ...storySummary, category: "explainer" as const };
    expect(finalApproved(relabeledSummary)).toBe(false);
    expect(publishState(relabeledSummary)).toBeNull();

    const prior = { ...final, status: "approved", decided_at: "2026-10-15T04:00:00Z" } as Review;
    const replacement = { ...final, id: "33333333-3333-4333-8333-333333333333", status: "pending", created_at: "2026-10-16T04:00:00Z" } as Review;
    const storyDetail = {
      ...storySummary, format: "drama" as const, story_dub_preselectable: true,
      checklist: [{ key: "final_video_approved", label: "成片核准", done: true }],
      publish_approved_at: "2026-10-15T05:00:00Z", reviews: [replacement, prior],
    };
    expect(finalApproved(storyDetail)).toBe(false);
    expect(finalApproved({ ...storyDetail, reviews: [{ ...replacement, status: "rejected" }, prior] })).toBe(false);
    expect(finalApproved({ ...storyDetail, reviews: [{ ...replacement, status: "approved" }, prior] })).toBe(true);
  });

  it("saves a brand story's dub choices before its final cut while explaining that production must wait", async () => {
    const writes: Array<{ url: string; body: unknown }> = [];
    let locales: Record<string, unknown> = {};
    let decidedAt: string | null = null;
    let category = "story";
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { locales: Record<string, unknown> };
        writes.push({ url, body });
        locales = body.locales;
        decidedAt = "2026-10-16T04:00:00Z";
        return Promise.resolve(Response.json({ ...summary, locales, locales_decided_at: decidedAt }));
      }
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json([summary]));
      return Promise.resolve(Response.json({
        ...summary, format: "drama", category, pending: 0, ready_to_upload: false,
        story_dub_preselectable: true, dub_allowed: false, locales, locales_decided_at: decidedAt,
        reviews: [outline],
      }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    const owner = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const panel = await screen.findByRole("region", { name: "這支影片的語言" });
    expect(within(panel).queryByText("成片核准後可以選語言。")).toBeNull();
    expect(within(panel).getByText(/可以先勾選配音；儲存後只記錄選擇，不會立即製作/)).toBeTruthy();
    const box = (name: string) => within(panel).getByRole("checkbox", { name }) as HTMLInputElement;
    for (const locale of ["英文", "日文", "韓文"]) {
      expect(box(`${locale} 配音`).disabled).toBe(false);
      fireEvent.click(box(`${locale} 配音`));
      expect(box(`${locale} CC 字幕`).checked).toBe(true);
    }
    fireEvent.click(within(panel).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].url).toContain("/admin/videos/ai-model-choice/languages");
    expect(writes[0].body).toEqual({ locales: {
      en: { metadata: false, captions: true, dub: true },
      ja: { metadata: false, captions: true, dub: true },
      ko: { metadata: false, captions: true, dub: true },
    } });
    await waitFor(() => expect(within(panel).getAllByText("等待這一版成片與可關閉的繁中 CC 通過審核")).toHaveLength(3));
    for (const locale of ["英文", "日文", "韓文"]) expect(box(`${locale} 配音`).checked).toBe(true);
    expect(screen.queryByText("語言尚未完成")).toBeNull();
    owner.unmount();

    // The server's series-kind verdict remains authoritative if a story is recategorized.
    category = "explainer";
    const relabeled = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const relabeledPanel = await screen.findByRole("region", { name: "這支影片的語言" });
    expect(within(relabeledPanel).getByRole("checkbox", { name: "英文 配音" })).toHaveProperty("disabled", false);
    expect(screen.queryByText("語言尚未完成")).toBeNull();
    relabeled.unmount();

    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const reader = await screen.findByRole("region", { name: "這支影片的語言" });
    expect(within(reader).getByRole("checkbox", { name: "英文 配音" })).toHaveProperty("disabled", true);
    expect(within(reader).getByRole("button", { name: "儲存" })).toHaveProperty("disabled", true);
  });

  it("shows a drama Short its language panel with dubs open, and a narrated Short none", async () => {
    const approvedFinal = { ...final, status: "approved", decided_at: "2026-09-27T04:00:00Z" };
    const detail = (fields: Record<string, unknown>) => vi.fn((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).endsWith("/admin/videos?shorts=exclude") ? [summary] : { ...summary, ready_to_upload: false, pending: 0, reviews: [approvedFinal], ...fields })));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    vi.stubGlobal("fetch", detail({ format: "drama", shorts_line: "drama", shorts_series: "zhong-tian-qu-qi", dub_allowed: true }));
    const drama = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const panel = await screen.findByRole("region", { name: "這支影片的語言" });
    expect(within(panel).getByRole("checkbox", { name: "英文 配音" })).toHaveProperty("disabled", false);
    drama.unmount();

    vi.stubGlobal("fetch", detail({ format: "shorts", shorts_line: "lab", shorts_series: "daily", dub_allowed: false }));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByRole("heading", { level: 2 });
    expect(screen.queryByRole("region", { name: "這支影片的語言" })).toBeNull();
  });

  it("waits for the final cut before offering languages, greys out a drama's dub unless the narrator tells it alone, and lets a reader only look", async () => {
    const detail = (fields: Record<string, unknown>) => vi.fn((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).endsWith("/admin/videos?shorts=exclude") ? [summary] : { ...summary, ready_to_upload: false, ...fields })));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    vi.stubGlobal("fetch", detail({ reviews: [outline] }));
    const first = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const early = await screen.findByRole("region", { name: "這支影片的語言" });
    expect(early.textContent).toContain("成片核准後可以選語言");
    expect(within(early).queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText("等你決定語言")).toBeNull();
    first.unmount();

    const approvedFinal = { ...final, status: "approved", decided_at: "2026-09-27T04:00:00Z" };
    const dramaLater = "這支漫劇目前不能選配音；只有符合條件的純旁白影片能製作配音音軌。";
    const storyNeedsCC = "這支品牌故事尚未確認使用可關閉的繁中 CC；完成無燒錄字幕的成片並通過審核後，才能選配音。";
    vi.stubGlobal("fetch", detail({ format: "drama", pending: 0, locales_decided_at: null, reviews: [approvedFinal] }));
    const second = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const drama = await screen.findByRole("region", { name: "這支影片的語言" });
    const greyed = within(drama).getByRole("checkbox", { name: "英文 配音" });
    expect(greyed).toHaveProperty("disabled", true);
    expect(greyed.closest("label")?.getAttribute("title"), "a drama with no category").toBe(dramaLater);
    expect(within(drama).getByRole("checkbox", { name: "英文 CC 字幕" })).toHaveProperty("disabled", false);
    // Nothing decided yet: the page says so, and saving nothing is a decision too.
    expect(screen.getByText("等你決定語言")).toBeTruthy();
    expect(within(drama).getByRole("button", { name: "儲存" })).toHaveProperty("disabled", false);
    second.unmount();

    // Other drama categories remain locked regardless of the owner's language choices.
    for (const category of ["drama", "anime", "long-drama"]) {
      vi.stubGlobal("fetch", detail({ format: "drama", category, pending: 0, reviews: [approvedFinal] }));
      const view = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
      const box = within(await screen.findByRole("region", { name: "這支影片的語言" })).getByRole("checkbox", { name: "英文 配音" });
      expect(box, category).toHaveProperty("disabled", true);
      expect(box.closest("label")?.getAttribute("title"), category).toBe(dramaLater);
      view.unmount();
    }
    // An old API omits eligibility, and a legacy story has no verified switchable-CC cut.
    for (const dub_allowed of [undefined, false]) {
      vi.stubGlobal("fetch", detail({ format: "drama", category: "story", dub_allowed, pending: 0, reviews: [approvedFinal] }));
      const view = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
      const panel = await screen.findByRole("region", { name: "這支影片的語言" });
      const box = within(panel).getByRole("checkbox", { name: "英文 配音" });
      expect(box).toHaveProperty("disabled", true);
      expect(box.closest("label")?.getAttribute("title")).toBe(storyNeedsCC);
      expect(within(panel).getByText(storyNeedsCC)).toBeTruthy();
      view.unmount();
    }
    // A reviewed story with switchable CC is allowed; picking its dub also picks its CC.
    vi.stubGlobal("fetch", detail({ format: "drama", category: "story", dub_allowed: true, pending: 0, reviews: [approvedFinal] }));
    const eligibleStory = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const storyPanel = await screen.findByRole("region", { name: "這支影片的語言" });
    const storyDub = within(storyPanel).getByRole("checkbox", { name: "英文 配音" });
    expect(storyDub).toHaveProperty("disabled", false);
    expect(within(storyPanel).queryByText(storyNeedsCC)).toBeNull();
    fireEvent.click(storyDub);
    expect(within(storyPanel).getByRole("checkbox", { name: "英文 CC 字幕" })).toHaveProperty("checked", true);
    eligibleStory.unmount();

    // Server refusal wins even if the category historically allowed dubs (e.g. a relabeled story).
    vi.stubGlobal("fetch", detail({ format: "drama", category: "explainer", dub_allowed: false, pending: 0, reviews: [approvedFinal] }));
    const refused = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const refusedPanel = await screen.findByRole("region", { name: "這支影片的語言" });
    expect(within(refusedPanel).getByRole("checkbox", { name: "英文 配音" })).toHaveProperty("disabled", true);
    refused.unmount();

    // A prior API did allow narrator-only explainers by category; keep that transition safe.
    vi.stubGlobal("fetch", detail({ format: "drama", category: "explainer", pending: 0, reviews: [approvedFinal] }));
    const explainer = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const told = await screen.findByRole("region", { name: "這支影片的語言" });
    const dub = within(told).getByRole("checkbox", { name: "英文 配音" });
    expect(dub).toHaveProperty("disabled", false);
    expect(dub.closest("label")?.hasAttribute("title")).toBe(false);
    fireEvent.click(dub);
    expect(within(told).getByRole("checkbox", { name: "英文 CC 字幕" })).toHaveProperty("checked", true);
    explainer.unmount();

    vi.stubGlobal("fetch", detail({ pending: 0, locales_decided_at: null, reviews: [{ ...final, status: "approved", decided_at: "2026-09-27T04:00:00Z" }] }));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const reader = await screen.findByRole("region", { name: "這支影片的語言" });
    expect(within(reader).getByRole("checkbox", { name: "日文 配音" })).toHaveProperty("disabled", true);
    for (const name of ["照預設勾選", "只出繁體中文", "儲存"]) expect(within(reader).getByRole("button", { name })).toHaveProperty("disabled", true);
  });

  it("tells each finished video where it is on its way to YouTube, and lists one waiting for its languages under needs you", async () => {
    const done = { key: "final_video_approved", label: "成片核准", done: true };
    const base = { ...summary, pending: 0, checklist: [done], ready_to_upload: false, locales: {}, locales_decided_at: null, languages: {} };
    const deciding = { ...base, slug: "pick-languages", title: "等語言的影片", stage: "languages" };
    const making = {
      ...base, slug: "making-languages", title: "做語言的影片", publish_approved_at: "2026-09-27T05:00:00Z", locales_decided_at: "2026-09-27T04:30:00Z",
      locales: { en: { metadata: true, captions: true, dub: true } }, languages: { en: { metadata: { state: "ready" }, captions: { state: "ready" }, dub: { state: "working" } } },
    };
    const ready = { ...base, slug: "upload-ready", title: "可上架的影片", publish_approved_at: "2026-09-27T05:00:00Z", locales_decided_at: "2026-09-27T04:30:00Z", ready_to_upload: true };
    const scheduled = { ...base, slug: "scheduled-video", title: "排定的影片", youtube_video_id: "abcdefghijk", youtube_publish_at: "2999-01-01T00:00:00Z", publish_approved_at: "2026-09-27T05:00:00Z" };
    const published = { ...base, slug: "public-video", title: "公開的影片", youtube_video_id: "abcdefghijl", youtube_publish_at: "2026-09-01T00:00:00Z", publish_approved_at: "2026-08-27T05:00:00Z" };
    const all = [deciding, making, ready, scheduled, published];
    vi.stubGlobal("fetch", withBrowse((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json(all));
      const project = all.find((each) => url.endsWith(`/admin/videos/${each.slug}`)) ?? making;
      return Promise.resolve(Response.json({ ...project, reviews: [] }));
    }, all));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByRole("article", { name: "可上架的影片" });
    // The catalog of every tutorial with its pages, then what is ready to upload, then what waits for the owner.
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["全部影片", "可以上架", "需要你"]);
    const needs = screen.getByRole("region", { name: "需要你" });
    expect(needs.textContent).toContain("等語言的影片");
    expect(needs.textContent).toContain("等你決定語言");
    const rows = tableRows(await screen.findByRole("table", { name: "全部影片" }));
    expect(rows).toHaveLength(5);
    const rowOf = (title: string) => rows.find((row) => row.includes(title)) ?? "";
    expect(rowOf("等語言的影片")).toContain("等你決定語言");
    expect(rowOf("做語言的影片")).toContain("語言尚未完成");
    expect(rowOf("可上架的影片")).toContain("可以上架");
    expect(rowOf("排定的影片")).toContain("已排定");
    expect(rowOf("公開的影片")).toContain("已上架");
    expect(rowOf("公開的影片")).toContain("YouTube 影片 abcdefghijl");

    fireEvent.click(screen.getByRole("button", { name: /做語言的影片/ }));
    await screen.findByRole("heading", { name: "做語言的影片" });
    expect(screen.getByText("語言尚未完成")).toBeTruthy();
    expect(screen.getByText("語言做好後才能送到 YouTube，那時上傳包裡才有這些語言。")).toBeTruthy();
    // The site sends the video from the upload package, languages included, so nothing goes to YouTube before they are made.
    expect(screen.queryByRole("form", { name: "已上傳到 YouTube" })).toBeNull();
    const panel = screen.getByRole("region", { name: "這支影片的語言" });
    const row = [...panel.querySelectorAll("tbody tr")][0].textContent ?? "";
    expect(row.match(/已完成/g)).toHaveLength(2);
    expect(row).toContain("尚未完成");
  });

  it("links a pending imported final to its private Studio video without approving or syncing it", async () => {
    const slug = "curio-h02-recut-20261012";
    const videoId = "4gJhMFqYqC4";
    const pendingFinal = {
      ...final, status: "pending" as const,
      payload: { ...final.payload, imported: { note: "Standalone Curio recut", captions: true } },
      files: [...final.files, { role: "thumbnail", sha256: "d".repeat(64), size: 120_000, content_type: "image/jpeg" },
        { role: "captions_zh-TW", sha256: "e".repeat(64), size: 12_000, content_type: "text/plain" }],
    };
    const project = { ...summary, slug, title: "羅阿諾克新版", pending: 1, ready_to_upload: false, reviews: [pendingFinal] };
    const posts: Array<{ url: string; body: unknown }> = [];
    let linked = false;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        linked = true;
        return Promise.resolve(Response.json({ ...project, youtube_video_id: videoId }));
      }
      return Promise.resolve(Response.json(url.endsWith("/admin/video-youtube")
        ? { linked: true, channel_title: "Mokaair" }
        : { ...project, youtube_video_id: linked ? videoId : null }));
    }));
    window.history.replaceState(null, "", `/?video=${slug}`);
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const form = await screen.findByRole("form", { name: "記錄待審新版的私人影片" });
    expect(form.textContent).toContain("不核准成片，也不修改 YouTube 設定");
    expect(within(form).queryByLabelText("上架時間（選填）")).toBeNull();
    const record = within(form).getByRole("button", { name: "記錄私人影片連結" });
    expect(record).toHaveProperty("disabled", true);
    fireEvent.change(within(form).getByRole("textbox", { name: "YouTube 網址或影片 id" }), { target: { value: `https://studio.youtube.com/video/${videoId}/edit` } });
    fireEvent.click(record);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts).toEqual([{ url: `/api/travel/admin/videos/${slug}/youtube`, body: { url: `https://studio.youtube.com/video/${videoId}/edit`, publish_at: null, private_only: true } }]);
    await screen.findByText("已連結，未記錄公開時間");
    expect(screen.queryByRole("form", { name: "記錄待審新版的私人影片" })).toBeNull();
    expect(screen.queryByText("重新送到 YouTube")).toBeNull();
    expect(screen.queryByText(/已上架。成片 mp4 在上架滿 7 天後/)).toBeNull();
    expect(screen.getByText("成片核准後可以選語言。")).toBeTruthy();
    expect(screen.getByRole("article", { name: "成片" })).toBeTruthy();
    expect(within(screen.getByRole("article", { name: "成片" })).getByRole("button", { name: "核准" })).toBeTruthy();
  });

  it("hides early Studio linking without manager access, a pending final preview, or a safe unlinked project", async () => {
    const pendingFinal = { ...final, payload: { ...final.payload, imported: { note: "Standalone Curio recut", captions: true } },
      files: [...final.files, { role: "thumbnail", sha256: "d".repeat(64), size: 120_000, content_type: "image/jpeg" }] };
    const base = { ...summary, slug: "pending-recut", pending: 1, ready_to_upload: false, reviews: [pendingFinal] };
    const cases = [
      { name: "reader", capabilities: ["content.read"], project: base },
      { name: "channel not linked", capabilities: ["content.read", "content.manage"], project: base, connectionLinked: false },
      { name: "not imported", capabilities: ["content.read", "content.manage"], project: { ...base, reviews: [final] } },
      { name: "missing preview", capabilities: ["content.read", "content.manage"], project: { ...base, reviews: [{ ...final, files: [] }] } },
      { name: "bad content hash", capabilities: ["content.read", "content.manage"], project: { ...base, reviews: [{ ...pendingFinal, content_sha256: "invalid" }] } },
      { name: "approved upload package exists", capabilities: ["content.read", "content.manage"], project: { ...base, reviews: [pendingFinal, { ...pendingFinal, gate: "publish", status: "approved" }] } },
      { name: "newer approved final supersedes older pending import", capabilities: ["content.read", "content.manage"], project: { ...base, reviews: [{ ...pendingFinal, status: "approved" }, pendingFinal] } },
      { name: "already linked", capabilities: ["content.read", "content.manage"], project: { ...base, youtube_video_id: "4gJhMFqYqC4" } },
      { name: "dropped", capabilities: ["content.read", "content.manage"], project: { ...base, dropped_at: "2026-10-12T00:00:00Z" } },
      { name: "active sync", capabilities: ["content.read", "content.manage"], project: { ...base, youtube_sync: { status: "running", interrupted: false, request: {}, steps: [], progress: null, error: null, started_at: null, finished_at: null } } },
    ];
    for (const { name, capabilities, project, connectionLinked } of cases) {
      const posts: string[] = [];
      vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") posts.push(String(input));
        return Promise.resolve(Response.json(String(input).endsWith("/admin/video-youtube")
          ? { linked: connectionLinked ?? true, channel_title: "Mokaair" }
          : project));
      }));
      window.history.replaceState(null, "", "/?video=pending-recut");
      render(<AdminOperationsProvider bootstrap={bootstrap(capabilities)}><AdminVideoReviews /></AdminOperationsProvider>);
      await screen.findByRole("heading", { name: project.title });
      expect(screen.queryByRole("form", { name: "記錄待審新版的私人影片" }), name).toBeNull();
      expect(posts, name).toEqual([]);
      cleanup();
    }
  });

  it("keeps dramas out of the needs-you group but lists them in the catalog, and the drama workspace shows a one-off drama as a one-episode series", async () => {
    const oneOff = {
      id: "7c2e3d4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", slug: "one-off-1a2b3c4d", kind: "one-off", title: "精衛填海", premise: "炎帝最小的女兒在東海溺水。", aspects: [], tone: "no-romance", style_preset: "ink-wash",
      target_minutes: 2, planned_episodes: 1, episodes_per_chapter: 1, chapters: 1, open_ended: false, status: "setting", note: null, requested_chapter: null, force_next: false,
      episodes_done: 0, episodes_started: 0, episodes_ready: 0, docs_pending: 1, messages_pending: 0, media_usd: 12.5, clip_seconds: 96, created_at: "2026-09-27T00:00:00Z", updated_at: "2026-09-27T01:00:00Z",
    };
    const tutorial = { ...summary, slug: "a-tutorial", title: "教學片", pending: 0 };
    const episode = { ...summary, pending: 0, format: "drama", category: "drama", series_slug: "one-off-1a2b3c4d", episode_number: 1, media_usd: 12.5, clip_seconds: 96 };
    vi.stubGlobal("fetch", withBrowse((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/admin/video-automation/series?kind=one-off")) return Promise.resolve(Response.json({ series: [oneOff] }));
      if (url.includes("/admin/video-automation/series")) return Promise.resolve(Response.json({ series: [] }));
      if (url.endsWith("/drama-requests")) return Promise.resolve(Response.json({ requests: [] }));
      return Promise.resolve(Response.json([{ ...episode, pending: 2 }, tutorial]));
    }, [episode, tutorial]));
    const { unmount } = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByRole("button", { name: /教學片/ });
    // The host pipeline's drama stays out of the needs-you group; the catalog records it with what waits.
    expect(screen.queryByRole("region", { name: "需要你" })).toBeNull();
    const rows = tableRows(screen.getByRole("table", { name: "全部影片" }));
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.includes("AI 模型怎麼挑"))).toContain("漫劇");
    expect(rows.find((row) => row.includes("AI 模型怎麼挑"))).toContain("作品 one-off-1a2b3c4d 第 1 集");
    // A bookmark of the tab that went opens the videos: no drama workspace is on the page.
    unmount();
    window.history.replaceState(null, "", "/?tab=drama");
    const retired = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByRole("table", { name: "全部影片" });
    expect(screen.queryByRole("region", { name: "單集漫劇" })).toBeNull();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["影片", "腳本", "題目池", "設定"]);
    retired.unmount();
    window.history.replaceState(null, "", "/");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoSeries onOpenVideo={() => undefined} /></AdminOperationsProvider>);
    const item = await screen.findByRole("button", { name: /精衛填海/ });
    expect(screen.getByRole("region", { name: "單集漫劇" }).contains(item)).toBe(true);
    expect(item.textContent).toContain("單集");
    expect(item.textContent).toContain("1 份等你核准");
    expect(item.textContent).toContain("US$12.50 · 片段 96 秒");
    expect(item.textContent).toContain("水墨");
    fireEvent.click(item);
    expect(window.location.search).toContain("series=one-off-1a2b3c4d");
  });

  it("shows a screenplay's beats, the checker's verdicts and every line with its speaker", async () => {
    const script = {
      id: "55555555-5555-4555-8555-555555555555", gate: "script", content_sha256: "9".repeat(64), summary: "劇本 3 場、12 句，約 2.5 分鐘",
      payload: {
        minutes: 2.5, beats: { hook: "鐘聲在夜裡響了", conflict: "誰敲的", turn: "鐘是自己響的", cliffhanger: { type: "reveal", text: "鐘下有字" } },
        coverage: { hook: "有", conflict: "有", turn: "弱", cliffhanger: "有" }, continuity_problems: ["轉折來得太晚"],
        characters: [{ id: "shen-lan", name: "沈瀾" }],
        scenes: [
          { id: "opening", chapter: "山門", template: "shot", prompt: "wide shot of a mountain gate at night", lines: [{ id: "a1", speaker: "narrator", name: null, text: "夜裡，鐘響了。", emotion: null }, { id: "a2", speaker: "shen-lan", name: "沈瀾", text: "誰？", emotion: "警覺" }] },
          { id: "outro", chapter: null, template: "outro", prompt: null, lines: [{ id: "a3", speaker: "narrator", name: null, text: "下集待續。", emotion: null }] },
        ],
      },
      files: [], status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-27T05:00:00Z",
    };
    const said = [
      { id: "m1", subject: "script:1", author: "owner", body_md: "鐘聲太早。", refers_to: "9".repeat(12), answered_at: "2026-09-27T05:10:00Z", created_at: "2026-09-27T05:05:00Z", created_by_user_id: "u1" },
      { id: "m2", subject: "script:1", author: "writer", body_md: "移到沈瀾開口之後了。", refers_to: "9".repeat(12), answered_at: "2026-09-27T05:10:00Z", created_at: "2026-09-27T05:10:00Z", created_by_user_id: null },
    ];
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/messages") && method === "POST") return Promise.resolve(Response.json({ ...said[0], id: "m3", answered_at: null }, { status: 201 }));
      if (url.includes("/messages?subject=")) return Promise.resolve(Response.json({ messages: said }));
      return Promise.resolve(Response.json({ ...summary, format: "drama", series_slug: "wenjian", episode_number: 1, reviews: [script] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "劇本" });
    expect(screen.getByText("作品 wenjian 第 1 集")).toBeTruthy();
    expect(card.textContent).toContain("鉤子有");
    expect(card.textContent).toContain("轉折弱");
    expect(card.textContent).toContain("轉折來得太晚");
    expect(card.textContent).toContain("【沈瀾】");
    expect(card.textContent).toContain("（警覺）誰？");
    expect(card.textContent).toContain("旁白：夜裡，鐘響了。");
    expect(card.textContent).toContain("鐘下有字");
    expect(screen.getByRole("button", { name: "核准劇本" })).toHaveProperty("disabled", false);
    // The episode's thread on its series, read by the subject script:<episode>, sits in the card.
    const thread = within(card).getByRole("region", { name: "討論" });
    await waitFor(() => expect(thread.textContent).toContain("移到沈瀾開口之後了。"));
    expect(calls.some((call) => call.url.endsWith("/admin/video-automation/series/wenjian/messages?subject=script%3A1"))).toBe(true);
    expect(thread.textContent).toContain("撰稿");
    expect(thread.textContent).toContain(`對劇本 ${"9".repeat(12)}`);
    fireEvent.change(within(thread).getByRole("textbox", { name: "給模型的話" }), { target: { value: "結尾多一句旁白" } });
    fireEvent.click(within(thread).getByRole("button", { name: "送出" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    const post = calls.find((call) => call.method === "POST");
    expect(post?.url).toContain("/admin/video-automation/series/wenjian/messages");
    expect(post?.body).toEqual({ subject: "script:1", body: "結尾多一句旁白" });
    // The gate card's own note is still the one the decision reads.
    expect(within(card).getByRole("textbox", { name: "意見（退回時必填）" })).toBeTruthy();
  });

  it("makes a native anime action scene with no dialogue inspectable and shows its current narrative coverage", async () => {
    const script = { ...final, gate: "script", payload: nativeScriptPayload, files: [] };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, format: "drama", pending: 1, reviews: [script] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "劇本" });
    const action = within(card).getByRole("region", { name: "場面動作" });
    expect(within(action).getByText("可見動作")).toBeTruthy();
    expect(within(action).getByText(nativeActionScene.action.description)).toBeTruthy();
    expect(within(action).getByText("動作與鏡頭")).toBeTruthy();
    expect(within(action).getByText(nativeActionScene.action.motion)).toBeTruthy();
    expect(within(action).getByText("持續 6 秒")).toBeTruthy();
    expect(action.closest("details")).toBeNull();
    expect(card.textContent).not.toContain("旁白：");
    for (const label of ["高張力事件 1有", "高張力事件 2弱", "持續後果無", "正向收束有"]) expect(card.textContent).toContain(label);
    expect(card.textContent).not.toContain("懸念—");
  });

  it.each([
    ["an ordinary script", { ...nativeScriptPayload, production_policy: undefined }],
    ["a native marker without its runtime specification", { ...nativeScriptPayload, runtime_spec: undefined }],
  ])("does not extend %s with native action or native coverage", async (_label, payload) => {
    const script = { ...final, gate: "script", payload, files: [] };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [script] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "劇本" });
    expect(within(card).queryByRole("region", { name: "場面動作" })).toBeNull();
    for (const label of ["高張力事件", "持續後果", "正向收束"]) expect(card.textContent).not.toContain(label);
    expect(card.textContent).toContain("懸念—");
  });

  it.each([
    ["an out-of-range action duration", { ...nativeActionScene, action: { ...nativeActionScene.action, seconds: 9 } }],
    ["an action without a visible description", { ...nativeActionScene, action: { ...nativeActionScene.action, description: " " } }],
    ["an action without movement", { ...nativeActionScene, action: { ...nativeActionScene.action, motion: null } }],
    ["an action without the empty dialogue array", { ...nativeActionScene, lines: undefined }],
  ])("does not present %s as a validated native action scene", async (_label, scene) => {
    const script = { ...final, gate: "script", payload: { ...nativeScriptPayload, scenes: [scene] }, files: [] };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [script] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "劇本" });
    expect(within(card).queryByRole("region", { name: "場面動作" })).toBeNull();
  });

  it.each([
    ["stale", { ...nativeScriptPayload, check_status: "stale" }],
    ["malformed", { ...nativeScriptPayload, coverage: { hook: "有", conflict: "有", turn: "有", high_tension: ["有"], consequences: "unknown", closure: "unknown" } }],
  ])("keeps %s native narrative verdicts out of the current coverage display", async (_label, payload) => {
    const script = { ...final, gate: "script", payload, files: [] };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [script] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "劇本" });
    for (const label of ["高張力事件", "持續後果", "正向收束"]) expect(card.textContent).not.toContain(label);
    expect(within(card).getByRole("region", { name: "場面動作" }).textContent).toContain(nativeActionScene.action.description);
  });

  it("shows a one-off episode's story bible with its thread above the gates, and approves it on its series", async () => {
    const script = {
      id: "55555555-5555-4555-8555-555555555555", gate: "script", content_sha256: "9".repeat(64), summary: "劇本 1 場", payload: { minutes: 2, scenes: [] },
      files: [], status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-27T05:00:00Z",
    };
    const bible = { id: "b1", kind: "bible", chapter_number: 0, version: 1, body_md: "# 故事聖經\n精衛。", body_json: {}, status: "review", note: null, decided_at: null, created_at: "2026-09-27T02:00:00Z", unanswered: 1 };
    const series = {
      id: "7c2e3d4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", slug: "one-off-1a2b3c4d", kind: "one-off", title: "精衛填海", premise: "炎帝最小的女兒在東海溺水。", aspects: [], tone: "no-romance", style_preset: "ink-wash",
      target_minutes: 2, planned_episodes: 1, episodes_per_chapter: 1, chapters: 1, open_ended: false, status: "setting", note: null, requested_chapter: null, force_next: false,
      episodes_done: 0, episodes_started: 1, episodes_ready: 0, docs_pending: 1, messages_pending: 1, media_usd: 0, clip_seconds: 0, created_at: "2026-09-27T00:00:00Z", updated_at: "2026-09-27T01:00:00Z",
      docs: [bible], episodes: [],
    };
    const line = { id: "m1", subject: "bible", author: "owner", body_md: "第二幕為什麼要死一個人？", refers_to: "v1", answered_at: null, created_at: "2026-09-27T02:30:00Z", created_by_user_id: "u1" };
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    let approved = false;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === "POST") { approved = true; return Promise.resolve(Response.json({ ...bible, status: "approved", decided_at: "2026-09-27T06:00:00Z" })); }
      if (url.includes("/messages?subject=bible")) return Promise.resolve(Response.json({ messages: [line] }));
      if (url.includes("/messages?subject=")) return Promise.resolve(Response.json({ messages: [] }));
      if (url.endsWith("/admin/video-automation/series/one-off-1a2b3c4d")) return Promise.resolve(Response.json({ ...series, docs: [{ ...bible, status: approved ? "approved" : "review" }] }));
      return Promise.resolve(Response.json({ ...summary, title: "精衛填海", format: "drama", series_slug: "one-off-1a2b3c4d", episode_number: 1, reviews: [script] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "劇本" });
    const panel = (await screen.findByText("故事聖經")).closest("details") as HTMLElement;
    // The bible comes first on the page, the gate cards after it.
    expect(panel.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel.textContent).toContain("等你決定");
    expect(panel.textContent).toContain("第 1 版");
    const thread = within(panel).getByRole("region", { name: "討論" });
    await waitFor(() => expect(thread.textContent).toContain("第二幕為什麼要死一個人？"));
    // The panel's summary pill (from the server's count), the thread header's, and the unanswered line's.
    expect(within(panel).getAllByText("等模型回覆")).toHaveLength(3);
    expect(within(panel).getByRole("textbox", { name: "給模型的話" })).toBeTruthy();
    // The script card's thread is the episode's own subject.
    expect(calls.some((call) => call.url.endsWith("/series/one-off-1a2b3c4d/messages?subject=script%3A1"))).toBe(true);

    fireEvent.click(within(panel).getByRole("button", { name: "核准" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    const postIndex = calls.findIndex((call) => call.method === "POST");
    const post = calls[postIndex];
    expect(post?.url).toContain("/admin/video-automation/series/one-off-1a2b3c4d/docs/bible/decision");
    // The decision names the version the owner read, so the site can refuse one given on an older version.
    expect(post?.body).toEqual({ decision: "approve", expected_version: 1 });
    // The panel reads its series again and shows the approved bible, whose thread stays as a record;
    // the video page reloads too, so the episode's gates follow the approval.
    await waitFor(() => expect(within(panel.querySelector("summary") as HTMLElement).getByText("已核准")).toBeTruthy());
    await waitFor(() => expect(within(panel).getByRole("region", { name: "討論" }).textContent).toContain("只留紀錄"));
    expect(within(panel).queryByRole("textbox", { name: "給模型的話" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "核准" })).toBeNull();
    expect(calls.slice(postIndex + 1).some((call) => call.method === "GET" && call.url.endsWith("/admin/videos/ai-model-choice"))).toBe(true);
  });

  it("knows a one-off by its series' kind, so an owner-named one-off gets its bible on the episode page too", async () => {
    const script = {
      id: "55555555-5555-4555-8555-555555555555", gate: "script", content_sha256: "9".repeat(64), summary: "劇本 1 場", payload: { minutes: 2, scenes: [] },
      files: [], status: "pending", choice: null, note: null, decided_at: null, created_at: "2026-09-27T05:00:00Z",
    };
    const bible = { id: "b1", kind: "bible", chapter_number: 0, version: 1, body_md: "# 故事聖經\n精衛。", body_json: {}, status: "review", note: null, decided_at: null, created_at: "2026-09-27T02:00:00Z", unanswered: 0 };
    const series = {
      id: "7c2e3d4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", slug: "jingwei", kind: "one-off", title: "精衛填海", premise: "炎帝最小的女兒在東海溺水。", aspects: [], tone: "no-romance", style_preset: "ink-wash",
      target_minutes: 2, planned_episodes: 1, episodes_per_chapter: 1, chapters: 1, open_ended: false, status: "setting", note: null, requested_chapter: null, force_next: false,
      episodes_done: 0, episodes_started: 1, episodes_ready: 0, docs_pending: 1, messages_pending: 0, media_usd: 0, clip_seconds: 0, created_at: "2026-09-27T00:00:00Z", updated_at: "2026-09-27T01:00:00Z",
      episodes: [],
    };
    let written = true;
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/messages?subject=")) return Promise.resolve(Response.json({ messages: [] }));
      if (url.endsWith("/admin/video-automation/series/jingwei")) return Promise.resolve(Response.json({ ...series, docs: written ? [bible] : [] }));
      return Promise.resolve(Response.json({ ...summary, title: "精衛填海", format: "drama", series_slug: "jingwei", episode_number: 1, reviews: [script] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    const first = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "劇本" });
    const panel = (await screen.findByText("故事聖經")).closest("details") as HTMLElement;
    expect(panel.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel.textContent).toContain("等你決定");
    expect(within(panel).getByRole("button", { name: "核准" })).toBeTruthy();
    expect(calls.some((url) => url.endsWith("/admin/video-automation/series/jingwei"))).toBe(true);
    first.unmount();

    // Before the worker has written the bible, the page says so instead of showing nothing.
    written = false;
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByRole("article", { name: "劇本" });
    expect(await screen.findByText("工人下一輪會寫故事聖經。")).toBeTruthy();
    expect(screen.queryByText("故事聖經")).toBeNull();
  });

  it("reads a long series or a brand story once for the episode page, and keeps refreshing a one-off's bible", async () => {
    const bible = { id: "b1", kind: "bible", chapter_number: 0, version: 1, body_md: "# 故事聖經\n精衛。", body_json: {}, status: "review", note: null, decided_at: null, created_at: "2026-09-27T02:00:00Z", unanswered: 0 };
    const setting = { ...bible, id: "s1", kind: "setting", body_md: "# 設定集", status: "approved" };
    const base = {
      id: "7c2e3d4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", title: "作品", premise: "前提", aspects: [], tone: "no-romance", style_preset: "ink-wash",
      target_minutes: 2, planned_episodes: 100, episodes_per_chapter: 10, chapters: 10, open_ended: false, status: "running", note: null, requested_chapter: null, force_next: false,
      episodes_done: 0, episodes_started: 1, episodes_ready: 0, docs_pending: 0, messages_pending: 0, media_usd: 0, clip_seconds: 0, created_at: "2026-09-27T00:00:00Z", updated_at: "2026-09-27T01:00:00Z",
      episodes: [],
    };
    // A long drama, a brand story, and a response from an API without the kind (no bible, so not a one-off).
    const long = [
      { slug: "long-drama", series: { ...base, slug: "long-drama", kind: "series", docs: [setting] } },
      { slug: "brand-story", series: { ...base, slug: "brand-story", kind: "story", docs: [] } },
      { slug: "old-api", series: { ...base, slug: "old-api", docs: [setting] } },
    ];
    const oneOff = { slug: "jingwei", series: { ...base, slug: "jingwei", kind: "one-off", planned_episodes: 1, status: "setting", docs: [bible] } };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      for (const { slug, series } of [...long, oneOff]) {
        const calls: string[] = [];
        vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
          const url = String(input);
          calls.push(url);
          if (url.includes("/messages?subject=")) return Promise.resolve(Response.json({ messages: [] }));
          if (url.endsWith(`/admin/video-automation/series/${slug}`)) return Promise.resolve(Response.json(series));
          return Promise.resolve(Response.json({ ...summary, format: "drama", series_slug: slug, episode_number: 1, reviews: [] }));
        }));
        window.history.replaceState(null, "", "/?video=ai-model-choice");
        const view = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
        await screen.findByText(`作品 ${slug} 第 1 集`);
        const seriesReads = () => calls.filter((url) => url.endsWith(`/admin/video-automation/series/${slug}`)).length;
        await waitFor(() => expect(seriesReads()).toBe(1));
        const pageReads = () => calls.filter((url) => url.endsWith("/admin/videos/ai-model-choice")).length;
        const pageBefore = pageReads();
        await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_MS * 3 + 100); });
        // The video page itself keeps refreshing every minute either way.
        expect(pageReads()).toBeGreaterThanOrEqual(pageBefore + 3);
        if (slug === oneOff.slug) {
          // The one-off's bible is still read every minute, so the worker's new version and its thread show up.
          expect(seriesReads()).toBe(4);
          expect(screen.getByText("故事聖經")).toBeTruthy();
        } else {
          expect(seriesReads()).toBe(1);
          expect(screen.queryByText("故事聖經")).toBeNull();
          expect(screen.queryByText("工人下一輪會寫故事聖經。")).toBeNull();
        }
        view.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an approved screenplay's thread as a record in the history, and gives a rejected one none", async () => {
    const base = { gate: "script", content_sha256: "9".repeat(64), summary: "劇本 1 場", payload: { minutes: 2, scenes: [] }, files: [], choice: null, created_at: "2026-09-27T05:00:00Z" };
    const approved = { ...base, id: "55555555-5555-4555-8555-555555555555", status: "approved", note: null, decided_at: "2026-09-27T06:00:00Z" };
    const rejected = { ...base, id: "66666666-6666-4666-8666-666666666666", content_sha256: "8".repeat(64), status: "rejected", note: "太短", decided_at: "2026-09-27T05:30:00Z", created_at: "2026-09-27T04:00:00Z" };
    const said = [
      { id: "m1", subject: "script:1", author: "owner", body_md: "鐘聲太早。", refers_to: "9".repeat(12), answered_at: "2026-09-27T05:10:00Z", created_at: "2026-09-27T05:05:00Z", created_by_user_id: "u1" },
      { id: "m2", subject: "script:1", author: "writer", body_md: "移到沈瀾開口之後了。", refers_to: "9".repeat(12), answered_at: "2026-09-27T05:10:00Z", created_at: "2026-09-27T05:10:00Z", created_by_user_id: null },
    ];
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/messages?subject=")) return Promise.resolve(Response.json({ messages: said }));
      return Promise.resolve(Response.json({ ...summary, pending: 1, format: "drama", series_slug: "wenjian", episode_number: 1, reviews: [outline, approved, rejected] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const live = await screen.findByRole("article", { name: "大綱" });
    expect(within(live).queryByRole("region", { name: "討論" })).toBeNull();
    fireEvent.click(screen.getByText("過去的決定", { selector: "summary" }));
    const scripts = screen.getAllByRole("article", { name: "劇本" });
    expect(scripts).toHaveLength(2);
    const record = scripts.find((card) => card.textContent?.includes("已核准")) as HTMLElement;
    const sentBack = scripts.find((card) => card.textContent?.includes("已退回")) as HTMLElement;
    // The approved screenplay keeps its lines as a record without an input, even for a manager.
    const thread = await within(record).findByRole("region", { name: "討論" });
    await waitFor(() => expect(thread.textContent).toContain("移到沈瀾開口之後了。"));
    expect(thread.textContent).toContain("只留紀錄");
    expect(within(record).queryByRole("textbox", { name: "給模型的話" })).toBeNull();
    expect(within(record).queryByRole("button", { name: "送出" })).toBeNull();
    // The rejected one is superseded by a rewrite the worker discusses on the same subject; it shows no thread.
    expect(within(sentBack).queryByRole("region", { name: "討論" })).toBeNull();
    expect(calls.filter((url) => url.includes("/messages?subject="))).toHaveLength(1);
  });

  it("marks a dropped video in the catalog, and a video nobody filed as uncategorized", async () => {
    const dropped = { ...summary, pending: 0, dropped_at: "2026-09-25T13:00:00Z" };
    vi.stubGlobal("fetch", withBrowse(() => Promise.resolve(Response.json([dropped])), [dropped]));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const item = await screen.findByRole("button", { name: "AI 模型怎麼挑" });
    const row = item.closest("tr")?.textContent ?? "";
    expect(row).toContain("已放棄");
    expect(row).toContain("未分類");
    expect(row).toContain("尚未上架");
    expect(screen.queryByRole("region", { name: "需要你" })).toBeNull();
  });

  it("shows why Jev picked an outline, and the quality check items with the failed ones first", async () => {
    const picked = {
      ...outline, status: "approved", choice: "B", decided_at: "2026-09-25T05:10:00Z",
      note: "Jev 挑了 B（0.74）：符合立場 0.81、有示範 0.92、建議 0.05，依設定自動核准",
      payload: { ...outline.payload, pick: { choice: "B", probabilities: { A: 0.26, B: 0.74 }, options: { A: { stance: 0.55, demo: 0.4 }, B: { stance: 0.81, demo: 0.92 } }, advice: 0.05 } },
    };
    const checked = {
      ...final, summary: "自動品管 2 項沒過：pace、links",
      payload: { ...final.payload, qa: { ok: false, final_sha256: "b".repeat(64), items: [
        { id: "assemble", ok: true, detail: "1800 frames" },
        { id: "pace", ok: false, detail: "slide 4 stays 21 s" },
        { id: "captions", ok: true, detail: "5 locales", warnings: ["en: 18 characters per second"] },
        { id: "links", ok: false, detail: "https://example.com/x returned 404" },
      ] } },
    };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [checked, picked] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const cut = await screen.findByRole("article", { name: "成片" });
    const items = [...within(cut).getByLabelText("自動品管").querySelectorAll(":scope > ul > li")].map((item) => item.textContent);
    expect(items[0]).toContain("節奏 · slide 4 stays 21 s");
    expect(items[1]).toContain("連結 · https://example.com/x returned 404");
    expect(items[2]).toContain("合成 · 1800 frames");
    expect(items[3]).toContain("字幕 · 5 locales");
    expect(items[3]).toContain("注意：en: 18 characters per second");
    expect(cut.textContent).toContain("2 項沒過");

    fireEvent.click(screen.getByText("過去的決定", { selector: "summary" }));
    const chosen = screen.getByRole("article", { name: "大綱" });
    expect(chosen.textContent).toContain("Jev 挑選");
    const table = within(chosen).getByLabelText("Jev 挑選的理由");
    const rows = [...table.querySelectorAll("tbody tr")].map((row) => row.textContent);
    expect(rows[0]).toContain("選項 A");
    expect(rows[0]).toContain("0.26");
    expect(rows[1]).toContain("選項 BJev 挑的");
    expect(rows[1]).toContain("0.74");
    expect(rows[1]).toContain("0.81");
    expect(rows[1]).toContain("0.92");
    expect(table.textContent).toContain("整份企劃給了建議0.05");
    expect(table.textContent).toContain("門檻：符合立場與有示範至少 0.6，建議至多 0.3。");
    expect(chosen.textContent).toContain("依設定自動核准");
    expect(chosen.textContent).not.toContain("有項目沒過門檻");
  });

  it("shows current measured anime body and OP/ED separately from the target and broadcast budget", async () => {
    const checked = { ...final, payload: {
      ...final.payload, minutes: 22, production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec, runtime_policy_hash: measuredRuntimeProof.policy_hash, runtime_proof: measuredRuntimeProof,
      qa: { ok: true, final_sha256: final.content_sha256, policy_hash: measuredRuntimeProof.policy_hash, items: [{ id: "duration_policy", ok: true, detail: "current measured frames" }] },
    } };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, format: "drama", pending: 1, reviews: [checked] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "成片" });
    const duration = within(card).getByRole("region", { name: "單集實測長度" });
    expect(duration.textContent).toContain("正文實測 1314.5 秒 · 目標 1320 秒 · 驗收範圍 1260–1380 秒");
    expect(duration.textContent).toContain("OP/ED 實測 18 秒 · 預算上限 180 秒");
    expect(duration.textContent).toContain("成片實測 1332.5 秒");
    expect(duration.textContent).toContain("播出時段 1800 秒 · 時段預留 300 秒");
    expect(duration.textContent).toContain("已依據目前的製作規格驗證");
    expect(duration.textContent).not.toContain("成片實測 1800 秒");
    expect(duration.textContent).not.toContain("long-anime-v1");
    expect(within(card).getByLabelText("自動品管").textContent).toContain("單集長度");
    expect(within(card).getByRole("button", { name: "核准" })).toHaveProperty("disabled", false);
  });

  it.each([
    ["zero OP/ED", { ...animeRuntimeSpec, op_ed_budget_seconds: 0, broadcast_slot_seconds: 1620 }],
    ["zero slot reserve", { ...animeRuntimeSpec, slot_reserve_seconds: 0, broadcast_slot_seconds: 1500 }],
    ["zero OP/ED and reserve", { ...animeRuntimeSpec, op_ed_budget_seconds: 0, slot_reserve_seconds: 0, broadcast_slot_seconds: 1320 }],
  ])("shows current measured anime runtime and permits review with %s", async (_label, spec) => {
    const proof = { ...measuredRuntimeProof, runtime_spec: spec, op_ed_frames: 0, op_ed_seconds: 0,
      presentation_frames: measuredRuntimeProof.body_frames, presentation_seconds: measuredRuntimeProof.body_seconds };
    const checked = { ...final, payload: { ...final.payload, production_policy: "long-anime-v1", runtime_spec: spec, runtime_policy_hash: proof.policy_hash, runtime_proof: proof,
      qa: { final_sha256: final.content_sha256, policy_hash: proof.policy_hash, items: [] },
    } };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [checked] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "成片" });
    const duration = within(card).getByRole("region", { name: "單集實測長度" });
    expect(duration.textContent).toContain("正文實測 1314.5 秒");
    expect(duration.textContent).toContain(`OP/ED 實測 0 秒 · 預算上限 ${spec.op_ed_budget_seconds} 秒`);
    expect(duration.textContent).toContain(`播出時段 ${spec.broadcast_slot_seconds} 秒 · 時段預留 ${spec.slot_reserve_seconds} 秒`);
    expect(duration.textContent).toContain("已依據目前的製作規格驗證");
    expect(within(card).getByRole("button", { name: "核准" })).toHaveProperty("disabled", false);
  });

  it("lets the owner approve a current measured anime using manual-review QA without an automatic QA report", async () => {
    const checked = { ...final, payload: { ...final.payload, production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec,
      runtime_policy_hash: measuredRuntimeProof.policy_hash, runtime_proof: measuredRuntimeProof, manual_review: true,
      manual_review_qa: { ok: true, final_sha256: final.content_sha256, policy_hash: measuredRuntimeProof.policy_hash, items: [{ id: "duration_policy", ok: true }] },
    } };
    expect(checked.payload).not.toHaveProperty("qa");
    const posts: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") posts.push({ url: String(input), body: JSON.parse(String(init.body)) });
      return Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [checked] }));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "成片" });
    expect(within(card).getByRole("region", { name: "單集實測長度" }).textContent).toContain("已依據目前的製作規格驗證");
    const approve = within(card).getByRole("button", { name: "核准" });
    expect(approve).toHaveProperty("disabled", false);
    expect(posts).toHaveLength(0);
    fireEvent.click(approve);
    await waitFor(() => expect(posts).toEqual([{ url: `/api/travel/admin/videos/ai-model-choice/reviews/${final.id}/decision`, body: { decision: "approve" } }]));
  });

  it.each([
    ["an estimate without proof", undefined],
    ["proof for earlier media", { ...measuredRuntimeProof, final_sha256: "f".repeat(64) }],
    ["a missing policy hash", { ...measuredRuntimeProof, policy_hash: undefined }],
    ["a different current policy hash", { ...measuredRuntimeProof, policy_hash: "f".repeat(64) }],
    ["inconsistent measured frames", { ...measuredRuntimeProof, body_frames: 30000 }],
    ["an invalid short speech cache hash", { ...measuredRuntimeProof, speech_hash: "e".repeat(15) }],
    ["a different speech hash format", { ...measuredRuntimeProof, speech_hash: "e".repeat(64) }],
    ["an estimated basis", { ...measuredRuntimeProof, basis: "estimated" }],
    ["an earlier specification", { ...measuredRuntimeProof, runtime_spec: { ...animeRuntimeSpec, body_target_seconds: 1200 } }],
  ])("does not present %s as current measured anime runtime", async (_label, proof) => {
    const checked = { ...final, payload: { ...final.payload, minutes: 22, production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec, runtime_policy_hash: measuredRuntimeProof.policy_hash, runtime_proof: proof,
      qa: { final_sha256: final.content_sha256, policy_hash: measuredRuntimeProof.policy_hash, items: [] },
    } };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [checked] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "成片" });
    const duration = within(card).getByRole("region", { name: "單集實測長度" });
    expect(duration.textContent).toContain("正文目標 1320 秒 · 實測驗收範圍 1260–1380 秒");
    expect(duration.textContent).not.toContain("正文實測");
    expect(duration.textContent).not.toContain("已依據目前的製作規格驗證");
    expect(within(duration).getByRole("status").textContent).toContain(proof ? "尚未通過目前製作規格的驗證" : "目標分鐘數不能證明成片的實際長度");
    expect(within(card).getByRole("button", { name: "核准" })).toHaveProperty("disabled", true);
  });

  it.each([
    ["story below 21 minutes", { ...measuredRuntimeProof, body_frames: 37770, body_seconds: 1259, presentation_frames: 38310, presentation_seconds: 1277 }],
    ["OP/ED over its budget", { ...measuredRuntimeProof, op_ed_frames: 5430, op_ed_seconds: 181, presentation_frames: 44865, presentation_seconds: 1495.5 }],
    ["media consuming the broadcast reserve", { ...measuredRuntimeProof, body_frames: 41400, body_seconds: 1380, op_ed_frames: 5400, op_ed_seconds: 180, presentation_frames: 46800, presentation_seconds: 1560 }],
  ])("keeps %s behind the anime duration approval gate", async (_label, proof) => {
    const checked = { ...final, payload: { ...final.payload, production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec, runtime_policy_hash: proof.policy_hash, runtime_proof: proof,
      qa: { final_sha256: final.content_sha256, policy_hash: proof.policy_hash, items: [] },
    } };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [checked] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "成片" });
    expect(within(card).getByRole("region", { name: "單集實測長度" }).textContent).toContain("正文實測");
    expect(within(card).getByRole("button", { name: "核准" })).toHaveProperty("disabled", true);
  });

  it("binds publish runtime proof to the final media hash separately from the upload package metadata", async () => {
    const published = { ...final, gate: "publish", content_sha256: "a".repeat(64), payload: {
      production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec, runtime_policy_hash: measuredRuntimeProof.policy_hash, runtime_proof: measuredRuntimeProof, final_media_sha256: final.content_sha256,
      package: { ok: true, final_sha256: "a".repeat(64), items: [{ id: "files", ok: true }] },
    } };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 1, reviews: [published] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "上架確認" });
    expect(within(card).getByRole("region", { name: "單集實測長度" }).textContent).toContain("正文實測 1314.5 秒");
  });

  it("shows script targets and measured story audio without claiming a finished episode duration", async () => {
    const script = { ...final, id: "script-runtime", gate: "script", payload: { minutes: 22, scenes: [], production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec } };
    const audio = { ...final, id: "audio-runtime", gate: "audio", payload: { production_policy: "long-anime-v1", runtime_spec: animeRuntimeSpec, runtime_policy_hash: measuredRuntimeProof.policy_hash,
      runtime_measurement: { basis: "measured", stage: "audio", policy_hash: measuredRuntimeProof.policy_hash, runtime_spec: animeRuntimeSpec, body_seconds: 1314.5, body_frames: 39435, fps: 30, speech_hash: measuredRuntimeProof.speech_hash },
    } };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 2, reviews: [script, audio] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const scriptCard = await screen.findByRole("article", { name: "劇本" });
    expect(within(scriptCard).getByRole("region", { name: "單集實測長度" }).textContent).toContain("正文目標 1320 秒");
    const audioCard = screen.getByRole("article", { name: "旁白" });
    const duration = within(audioCard).getByRole("region", { name: "單集實測長度" });
    expect(duration.textContent).toContain("正文音訊實測 1314.5 秒");
    expect(duration.textContent).not.toContain("成片實測");
    expect(duration.textContent).not.toContain("已依據目前的製作規格驗證");
  });

  it("puts what needs the owner first, then what is ready to upload with its package, copy buttons and the uploaded form", async () => {
    const ready = { ...summary, slug: "upload-ready", title: "上傳包影片", stage: "done", pending: 0, publish_approved_at: "2026-09-27T05:00:00Z", last_synced_at: "2026-09-27T05:00:00Z" };
    const blocked = { ...summary, slug: "stuck-video", title: "卡住的影片", stage: "blocked", pending: 0, checklist: [{ key: "blocked", label: "卡住，需要人處理：缺金鑰", done: false }] };
    const published = { ...summary, slug: "on-youtube", title: "已上架的影片", pending: 0, youtube_video_id: "abcdefghijk", youtube_publish_at: "2026-10-01T12:00:00Z", publish_approved_at: "2026-09-20T05:00:00Z" };
    const confirmation = {
      id: "66666666-6666-4666-8666-666666666666", gate: "publish", content_sha256: "5".repeat(64), summary: "上傳包 4 項齊全",
      payload: {
        package: { ok: true, final_sha256: "5".repeat(64), items: [{ id: "files", ok: true, detail: "13 files" }, { id: "descriptions", ok: true, detail: "5 locales" }, { id: "captions", ok: true, detail: "5 locales" }, { id: "disclosure", ok: true, detail: "slides and TTS" }] },
        minutes: 9.5, chapters: 6, locales: ["zh-TW", "zh-CN", "en", "ja", "ko"],
        zh: { title: "AI 模型怎麼挑：三個問題", description: "先把帳算清楚。\n\n0:00 開場", tags: ["AI", "模型"] },
        disclosure: { synthetic: false, reason: "投影片加一般 TTS，不需要勾" },
      },
      files: [
        { role: "final", sha256: "6".repeat(64), size: 95_000_000, content_type: "video/mp4" },
        { role: "thumbnail", sha256: "7".repeat(64), size: 180_000, content_type: "image/jpeg" },
        { role: "captions_zh-TW", sha256: "8".repeat(64), size: 12_000, content_type: "text/plain" },
        { role: "captions_zh_cn", sha256: "b".repeat(64), size: 11_000, content_type: "application/x-subrip" },
        { role: "description_zh-TW", sha256: "9".repeat(64), size: 2_000, content_type: "text/plain" },
        { role: "metadata", sha256: "a".repeat(64), size: 4_000, content_type: "application/json" },
      ],
      status: "approved", choice: null, note: "上傳包 4 項齊全，依設定自動核准", decided_at: "2026-09-27T05:00:00Z", created_at: "2026-09-27T05:00:00Z",
    };
    const posts: Array<{ url: string; body: unknown }> = [];
    let linked = false;
    const listed = () => [published, linked ? { ...ready, youtube_video_id: "dQw4w9WgXcQ" } : ready, blocked, summary];
    vi.stubGlobal("fetch", withBrowse((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        linked = true;
        return Promise.resolve(Response.json({ ...ready, youtube_video_id: "dQw4w9WgXcQ", reviews: [confirmation] }));
      }
      const current = listed()[1];
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json(listed()));
      if (url.endsWith("/admin/videos/upload-ready")) return Promise.resolve(Response.json({ ...current, reviews: [confirmation] }));
      return Promise.resolve(Response.json({ ...summary, reviews: [] }));
    }, listed));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const card = await screen.findByRole("article", { name: "上傳包影片" });
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["全部影片", "可以上架", "需要你"]);
    // Folded until opened (owner, 2026-11-01): one line, no package, and the package is not even asked for.
    const summaryOf = (article: HTMLElement) => article.querySelector("summary") as HTMLElement;
    expect(summaryOf(card).getAttribute("aria-expanded")).toBe("false");
    expect(card.querySelectorAll("a[download]")).toHaveLength(0);
    expect(card.textContent).not.toContain("9.5 分鐘");
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith("/admin/videos/upload-ready"))).toBe(false);
    fireEvent.click(summaryOf(card));
    expect(summaryOf(card).getAttribute("aria-expanded")).toBe("true");
    const needs = screen.getByRole("region", { name: "需要你" });
    expect([...needs.querySelectorAll("button")].map((button) => button.textContent)).toEqual([expect.stringContaining("卡住的影片"), expect.stringContaining("AI 模型怎麼挑")]);
    expect(needs.textContent).toContain("卡住");
    expect(tableRows(await screen.findByRole("table", { name: "全部影片" })).find((row) => row.includes("已上架的影片"))).toContain("YouTube 影片 abcdefghijk");

    await waitFor(() => expect(card.textContent).toContain("9.5 分鐘"));
    expect(card.textContent).toContain("6 章");
    expect(card.textContent).toContain("5 個語系");
    // A package without thumbnail_<locale> files (every one before #1100) keeps exactly these buttons.
    const downloads = [...card.querySelectorAll("a[download]")];
    expect(downloads.map((link) => link.getAttribute("download"))).toEqual(["final.mp4", "thumbnail.jpg", "zh-TW.srt", "zh-CN.srt", "description.zh-TW.txt", "metadata.json"]);
    expect(downloads[0].getAttribute("href")).toBe(`/api/admin-video-files/upload-ready/${"6".repeat(64)}`);
    expect(downloads[0].textContent).toContain("95.0 MB");
    expect(card.textContent).toContain("不用勾");
    expect(card.textContent).toContain("投影片加一般 TTS，不需要勾");
    expect((screen.getByRole("textbox", { name: "標籤" }) as HTMLTextAreaElement).value).toBe("AI, 模型");
    fireEvent.click(screen.getByRole("button", { name: "複製 中文標題" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("AI 模型怎麼挑：三個問題"));
    expect(screen.getByRole("button", { name: "複製 中文標題" }).textContent).toContain("已複製");

    const form = screen.getByRole("form", { name: "已上傳到 YouTube" });
    const submit = within(form).getByRole("button", { name: "已上傳" });
    expect(submit).toHaveProperty("disabled", true);
    const address = within(form).getByRole("textbox", { name: "YouTube 網址或影片 id" });
    fireEvent.change(address, { target: { value: "https://example.com/watch?v=dQw4w9WgXcQ" } });
    expect(form.textContent).toContain("看不出影片 id");
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.change(address, { target: { value: " https://youtu.be/dQw4w9WgXcQ?si=share " } });
    expect(form.textContent).toContain("影片 id：dQw4w9WgXcQ");
    expect(submit).toHaveProperty("disabled", false);
    fireEvent.change(within(form).getByLabelText("上架時間（選填）"), { target: { value: "2026-10-01T20:00" } });
    fireEvent.click(submit);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].url).toContain("/admin/videos/upload-ready/youtube");
    expect(posts[0].body).toEqual({ url: "https://youtu.be/dQw4w9WgXcQ?si=share", publish_at: new Date("2026-10-01T20:00").toISOString() });
    // Linking the video reads the groups and the catalog again: the card goes, its line says it is on YouTube.
    await waitFor(() => expect(screen.queryByRole("region", { name: "可以上架" })).toBeNull());
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" })).find((row) => row.includes("上傳包影片"))).toContain("YouTube 影片 dQw4w9WgXcQ"));
  });

  it("offers each language's own thumbnail from the upload package, beside the main one", () => {
    // tools/video/package/check.mjs attaches thumbnails/<locale>.jpg as thumbnail_<locale>; an older
    // spelling (thumbnail_zh_cn) maps back to the listed locale the way captions do.
    const review = {
      id: "77777777-7777-4777-8777-777777777777", gate: "publish", content_sha256: "5".repeat(64), summary: "上傳包",
      payload: { locales: ["zh-TW", "zh-CN", "en"] },
      files: [
        { role: "thumbnail", sha256: "7".repeat(64), size: 180_000, content_type: "image/jpeg" },
        { role: "thumbnail_en", sha256: "c".repeat(64), size: 170_000, content_type: "image/jpeg" },
        { role: "thumbnail_zh_cn", sha256: "d".repeat(64), size: 175_000, content_type: "image/jpeg" },
        { role: "captions_en", sha256: "e".repeat(64), size: 9_000, content_type: "text/plain" },
      ],
      status: "approved", choice: null, note: null, decided_at: "2026-10-01T05:00:00Z", created_at: "2026-10-01T05:00:00Z",
    } as Review;
    render(<UploadPackage slug="upload-ready" review={review} />);
    const downloads = [...screen.getByLabelText("上傳包").querySelectorAll("a[download]")];
    expect(downloads.map((link) => link.getAttribute("download"))).toEqual(["thumbnail.jpg", "thumbnail.en.jpg", "thumbnail.zh-CN.jpg", "en.srt"]);
    expect(downloads.map((link) => link.textContent)).toEqual([expect.stringContaining("縮圖 thumbnail.jpg"), expect.stringContaining("縮圖 en"), expect.stringContaining("縮圖 zh-CN"), expect.stringContaining("字幕 en")]);
    expect(downloads[1].getAttribute("href")).toBe(`/api/admin-video-files/upload-ready/${"c".repeat(64)}`);
  });

  it("filters the catalog by show and state, searches it, and keeps the typed search across reloads", async () => {
    const news = { ...summary, slug: "gemini-student", title: "Gemini 學生方案", pending: 0, category: "ai-news" };
    const unfiled = { ...summary, pending: 0 };
    const gone = { ...summary, slug: "old-tutorial", title: "舊教學", pending: 0, category: "tutorial", dropped_at: "2026-09-25T13:00:00Z" };
    const items: Item[] = [news, unfiled, gone];
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/admin/videos/browse")) {
        urls.push(url);
        const query = new URL(url, "http://test").searchParams;
        const matches = (item: Item, skip: string) => (skip === "category" || !query.get("shelf") || (item.category ?? "none") === query.get("shelf"))
          && (skip === "state" || !query.get("state") || browseState(item) === query.get("state"))
          && (!query.get("q") || String(item.title).includes(query.get("q") ?? ""));
        const shown = items.filter((item) => matches(item, ""));
        // Each facet is counted with the other filters kept and its own dropped, as the server does.
        const facets = { category: pageOf(items.filter((item) => matches(item, "category"))).facets.category, state: pageOf(items.filter((item) => matches(item, "state"))).facets.state };
        return Promise.resolve(Response.json({ ...pageOf(shown), facets }));
      }
      return Promise.resolve(Response.json(url.endsWith("/admin/videos?shorts=exclude") ? items : { ...unfiled, reviews: [] }));
    }));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const table = await screen.findByRole("table", { name: "全部影片" });
    expect(tableRows(table)).toHaveLength(3);
    expect(tableRows(table).find((row) => row.includes("Gemini 學生方案"))).toContain("AI／科技時事");
    expect(tableRows(table).find((row) => row.includes("AI 模型怎麼挑"))).toContain("未分類");
    expect(screen.getByText("共 3 支")).toBeTruthy();
    expect(urls[0]).toContain("/admin/videos/browse?page=1&limit=30");

    // The pills carry the server's counts; a category with none is not clickable. This answer has no
    // shelf facet (an API from before shows), so the categories count and the two shows are not offered.
    const categories = screen.getByRole("group", { name: "節目" });
    expect(within(categories).getByRole("button", { name: /^全部節目/ }).textContent).toBe("全部節目3");
    expect(within(categories).queryByRole("button", { name: /^奇聞檔案局/ })).toBeNull();
    expect(within(categories).getByRole("button", { name: /^AI／科技時事/ }).textContent).toBe("AI／科技時事1");
    expect(within(categories).getByRole("button", { name: /^觀念解說/ })).toHaveProperty("disabled", true);
    fireEvent.click(within(categories).getByRole("button", { name: /^AI／科技時事/ }));
    expect(window.location.search).toBe("?shelf=ai-news");
    await waitFor(() => expect(urls.at(-1)).toContain("shelf=ai-news"));
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toHaveLength(1));
    fireEvent.click(within(categories).getByRole("button", { name: /^未分類/ }));
    expect(window.location.search).toBe("?shelf=none");
    await waitFor(() => expect(urls.at(-1)).toContain("shelf=none"));
    expect(screen.queryByRole("group", { name: "系列" })).toBeNull();
    expect(screen.queryByRole("group", { name: "分類" })).toBeNull();
    fireEvent.click(within(categories).getByRole("button", { name: /^全部節目/ }));
    expect(window.location.search).toBe("");

    const states = screen.getByRole("group", { name: "狀態" });
    expect(within(states).getByRole("button", { name: /^已連結 YouTube/ })).toBeTruthy();
    fireEvent.click(within(states).getByRole("button", { name: /^已放棄/ }));
    expect(window.location.search).toBe("?state=dropped");
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toEqual([expect.stringContaining("舊教學")]));

    // What is typed stays through a reload for another filter; Enter sends it as q and resets the page.
    const box = screen.getByRole("searchbox", { name: "搜尋" });
    fireEvent.change(box, { target: { value: "學生" } });
    fireEvent.click(within(states).getByRole("button", { name: /^全部/ }));
    await waitFor(() => expect(urls.at(-1)).not.toContain("state="));
    expect((screen.getByRole("searchbox", { name: "搜尋" }) as HTMLInputElement).value).toBe("學生");
    fireEvent.submit(box.closest("form") as HTMLFormElement);
    expect(window.location.search).toBe(`?q=${encodeURIComponent("學生")}`);
    await waitFor(() => expect(urls.at(-1)).toContain(`q=${encodeURIComponent("學生")}`));
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toEqual([expect.stringContaining("Gemini 學生方案")]));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜尋" }), { target: { value: "沒有這支" } });
    fireEvent.submit(box.closest("form") as HTMLFormElement);
    await screen.findByText("沒有符合條件的影片。");
  });

  it("files 奇聞檔案局 and 原來如此事務所 on their own, narrows a show by topic and the dramas by drama, and reads an old category link", async () => {
    const curio = (code: string, topic: string) => ({ ...summary, slug: `curio-${code}`, title: `奇聞 ${code}`, pending: 0, category: "explainer", series_key: "curio", topic });
    const drama = (series: string, number: number) => ({ ...summary, slug: `${series}-e00${number}`, title: `${series} ${number}`, pending: 0, category: "drama", series_key: series });
    const items: Item[] = [
      { ...curio("h01", "H-歷史懸案"), drive_folder_url: "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn", drive_final_url: "https://drive.google.com/file/d/9ZyXwVuTsRqPoNm/view" },
      curio("h02", "H-歷史懸案"), curio("p01", "P-預言與末日"),
      { ...summary, slug: "sothatswhy-p17", title: "壁虎的腳", pending: 0, category: "explainer", series_key: "sothatswhy", topic: "生物動物與植物" },
      { ...summary, slug: "concept", title: "其他解說", pending: 0, category: "explainer" },
      drama("tai-nainai", 1), drama("tai-nainai", 2), drama("zhong-tian-qu-qi", 1),
    ];
    const labels: Record<string, string> = { curio: "奇聞檔案局", sothatswhy: "原來如此事務所", "tai-nainai": "恁祖媽今年18", "zhong-tian-qu-qi": "種田娶妻打天下" };
    const shelfOf = (item: Item) => (["curio", "sothatswhy"].includes(String(item.series_key)) ? String(item.series_key) : String(item.category ?? "none"));
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/admin/videos/browse")) {
        urls.push(url);
        const query = new URL(url, "http://test").searchParams;
        const want = (name: string, value: string) => !query.get(name) || value === query.get(name);
        const matches = (item: Item, skip: string[]) => (skip.includes("shelf") || want("shelf", shelfOf(item)))
          && (skip.includes("series") || want("series", String(item.series_key ?? "none")))
          && (skip.includes("topic") || want("topic", String(item.topic ?? "none")));
        const facet = (key: (item: Item) => string, pool: Item[], named = false) => [...new Set(pool.map(key))].map((code) => ({ code, count: pool.filter((item) => key(item) === code).length, ...(named ? { label: labels[code] ?? null } : {}) }));
        const base = pageOf(items.filter((item) => matches(item, [])));
        const picked = Boolean(query.get("shelf"));
        const shelves = items.filter((item) => matches(item, ["shelf", "series", "topic"]));
        const topics = facet((item) => String(item.topic ?? "none"), items.filter((item) => matches(item, ["topic"])));
        return Promise.resolve(Response.json({
          ...base,
          facets: {
            ...base.facets,
            shelf: ["curio", "sothatswhy", ...VIDEO_CATEGORIES, "none"].map((code) => ({ code, count: shelves.filter((item) => shelfOf(item) === code).length })),
            series: picked ? facet((item) => String(item.series_key ?? "none"), items.filter((item) => matches(item, ["series", "topic"])), true) : [],
            topic: picked && topics.some((each) => each.code !== "none") ? topics : [],
          },
        }));
      }
      return Promise.resolve(Response.json(url.endsWith("/admin/videos?shorts=exclude") ? [] : { ...summary, reviews: [] }));
    }));
    window.history.replaceState(null, "", "/?category=explainer");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    // An old ?category= link is the shelf of the same name: 觀念解說 now holds the other explainers only.
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toEqual([expect.stringContaining("其他解說")]));
    expect(urls[0]).toContain("shelf=explainer");
    const shows = screen.getByRole("group", { name: "節目" });
    expect(within(shows).getByRole("button", { name: /^觀念解說（其他）/ }).getAttribute("aria-pressed")).toBe("true");
    expect(within(shows).getByRole("button", { name: /^奇聞檔案局/ }).textContent).toBe("奇聞檔案局3");
    expect(within(shows).getByRole("button", { name: /^原來如此事務所/ }).textContent).toBe("原來如此事務所1");
    expect(within(shows).getByRole("button", { name: /^漫劇/ }).textContent).toBe("漫劇3");

    // A show offers its topics, not a series row with itself as the one choice.
    fireEvent.click(within(shows).getByRole("button", { name: /^奇聞檔案局/ }));
    expect(window.location.search).toBe("?shelf=curio");
    const topics = await screen.findByRole("group", { name: "分類" });
    expect(screen.queryByRole("group", { name: "系列" })).toBeNull();
    expect(within(topics).getByRole("button", { name: /^H-歷史懸案/ }).textContent).toBe("H-歷史懸案2");
    fireEvent.click(within(topics).getByRole("button", { name: /^H-歷史懸案/ }));
    expect(window.location.search).toBe(`?shelf=curio&topic=${encodeURIComponent("H-歷史懸案")}`);
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toHaveLength(2));
    expect(tableRows(screen.getByRole("table", { name: "全部影片" }))[0]).toContain("H-歷史懸案");
    // A backed-up episode links its Drive folder and final cut from its row.
    const linked = within(screen.getByRole("table", { name: "全部影片" })).getByRole("link", { name: "雲端資料夾" });
    expect(linked.getAttribute("href")).toBe("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn");
    expect(within(screen.getByRole("table", { name: "全部影片" })).getAllByRole("link", { name: "成片" })).toHaveLength(1);

    // 漫劇 offers its dramas by name; picking a show again clears the topic and the drama.
    fireEvent.click(within(screen.getByRole("group", { name: "節目" })).getByRole("button", { name: /^漫劇/ }));
    expect(window.location.search).toBe("?shelf=drama");
    const dramas = await screen.findByRole("group", { name: "系列" });
    await waitFor(() => expect(screen.queryByRole("group", { name: "分類" })).toBeNull());
    expect(within(dramas).getByRole("button", { name: /^恁祖媽今年18/ }).textContent).toBe("恁祖媽今年182");
    fireEvent.click(within(dramas).getByRole("button", { name: /^種田娶妻打天下/ }));
    expect(window.location.search).toBe("?shelf=drama&shelf_series=zhong-tian-qu-qi");
    await waitFor(() => expect(urls.at(-1)).toContain("series=zhong-tian-qu-qi"));
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toEqual([expect.stringContaining("zhong-tian-qu-qi 1")]));
  });

  it("lists the Shorts under their own shelf, counted beside the long videos and never among them", async () => {
    const long = { ...summary, slug: "a-tutorial", title: "教學片", category: "tutorial" };
    const short = { ...summary, slug: "a-short", title: "直式短片", format: "shorts", shorts_line: "lab", category: "other", pending: 0 };
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/admin/videos/browse")) {
        urls.push(url);
        const base = pageOf(new URL(url, "http://test").searchParams.get("shelf") === "shorts" ? [short] : [long]);
        // The server counts the long shelves and the Shorts apart, whichever is open.
        return Promise.resolve(Response.json({ ...base, facets: { ...base.facets, shelf: [{ code: "tutorial", count: 1 }, { code: "shorts", count: 1 }], series: [], topic: [] } }));
      }
      return Promise.resolve(Response.json(url.endsWith("/admin/videos?shorts=exclude") ? [] : { ...short, reviews: [] }));
    }));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toEqual([expect.stringContaining("教學片")]));
    const shows = screen.getByRole("group", { name: "節目" });
    expect(within(shows).getByRole("button", { name: /^全部節目/ }).textContent).toBe("全部節目1");
    const pill = within(shows).getByRole("button", { name: /^Shorts/ });
    expect(pill.textContent).toBe("Shorts1");
    expect(within(shows).getAllByRole("button").at(-1)).toBe(pill);

    fireEvent.click(pill);
    expect(window.location.search).toBe("?shelf=shorts");
    await waitFor(() => expect(urls.at(-1)).toContain("shelf=shorts"));
    await waitFor(() => expect(tableRows(screen.getByRole("table", { name: "全部影片" }))).toEqual([expect.stringContaining("直式短片")]));
    // Filed under its shelf, whatever category the worker reported.
    const row = tableRows(screen.getByRole("table", { name: "全部影片" }))[0];
    expect(row).toContain("Shorts");
    expect(row).not.toContain("其他");
    expect(within(screen.getByRole("group", { name: "節目" })).getByRole("button", { name: /^全部節目/ }).textContent).toBe("全部節目1");
    // A Short opens on the video page like every other video.
    fireEvent.click(screen.getByRole("button", { name: "直式短片" }));
    expect(await screen.findByRole("heading", { name: "直式短片" })).toBeTruthy();
    expect(new URL(window.location.href).searchParams.get("video")).toBe("a-short");
  });

  it("offers no Shorts shelf when the server is from before it", async () => {
    vi.stubGlobal("fetch", withBrowse((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).endsWith("/admin/videos?shorts=exclude") ? [] : { ...summary, reviews: [] })), [summary]));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByRole("table", { name: "全部影片" });
    expect(within(screen.getByRole("group", { name: "節目" })).queryByRole("button", { name: /^Shorts/ })).toBeNull();
  });

  it("pages through the catalog and falls back to the last page when the URL is past it", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/admin/videos/browse")) {
        urls.push(url);
        const page = Number(new URL(url, "http://test").searchParams.get("page") ?? "1");
        return Promise.resolve(Response.json(pageOf([{ ...summary, pending: 0 }], { total: 40, page: Math.min(page, 2), pages: 2 })));
      }
      return Promise.resolve(Response.json(url.endsWith("/admin/videos?shorts=exclude") ? [] : { ...summary, reviews: [] }));
    }));
    window.history.replaceState(null, "", "/?page=7");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByRole("table", { name: "全部影片" });
    expect(urls[0]).toContain("page=7");
    await waitFor(() => expect(window.location.search).toBe("?page=2"));
    await waitFor(() => expect(urls.at(-1)).toContain("page=2&"));
    const paging = await screen.findByRole("navigation", { name: "第 2／2 頁" });
    expect(within(paging).getByRole("button", { name: "下一頁" })).toHaveProperty("disabled", true);
    fireEvent.click(within(paging).getByRole("button", { name: "上一頁" }));
    expect(window.location.search).toBe("");
    await waitFor(() => expect(urls.at(-1)).toContain("page=1&"));
    fireEvent.click(screen.getByRole("button", { name: "下一頁" }));
    expect(window.location.search).toBe("?page=2");
  });

  it("lets a content manager file the video under a category on its page, and a reader only see it", async () => {
    const posts = stubFetch();
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /AI 模型怎麼挑/ }));
    const form = await screen.findByRole("form", { name: "分類" });
    const select = within(form).getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect([...select.options].map((option) => option.textContent)).toEqual(["未分類", "AI 名詞解釋", "AI／科技時事", "教學實作", "比較評測", "觀念解說", "品牌故事", "漫劇", "長篇劇", "動漫", "旅遊", "其他"]);
    const save = within(form).getByRole("button", { name: "儲存" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(select, { target: { value: "tutorial" } });
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    await waitFor(() => expect(posts.filter((post) => post.method === "PUT")).toHaveLength(1));
    expect(posts.at(-1)?.url).toContain("/admin/videos/ai-model-choice/category");
    expect(posts.at(-1)?.body).toEqual({ category: "tutorial" });
    await within(form).findByRole("status");
    expect(within(form).getByRole("status").textContent).toBe("分類已儲存");
    // Back to none is a choice too, sent as null.
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(within(form).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(posts.filter((post) => post.method === "PUT")).toHaveLength(2));
    expect(posts.at(-1)?.body).toEqual({ category: null });
  });

  it("shows a reader the category without a save", async () => {
    stubFetch();
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /AI 模型怎麼挑/ }));
    const form = await screen.findByRole("form", { name: "分類" });
    expect(within(form).getByRole("combobox")).toHaveProperty("disabled", true);
    expect(within(form).queryByRole("button")).toBeNull();
  });

  it("offers a compilation's 1080p cut on its ready card and its page, says when it is still being cut, and nothing for an ordinary video", async () => {
    const ready = { ...summary, slug: "upload-ready", title: "上傳包影片", stage: "done", pending: 0, publish_approved_at: "2026-09-27T05:00:00Z" };
    const compilation = { ...ready, slug: "wenjian-full", title: "問劍 合集", series_slug: "wenjian", episode_number: null, compilation: true, download_available: true };
    const cutting = { ...compilation, slug: "wenjian-cut", title: "問劍 合集（剪接中）", download_available: false };
    const projects = [ready, compilation, cutting];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/admin/videos?shorts=exclude")) return Promise.resolve(Response.json(projects));
      const project = projects.find((each) => url.endsWith(`/admin/videos/${each.slug}`)) ?? ready;
      return Promise.resolve(Response.json({ ...project, reviews: [] }));
    }));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    const full = await screen.findByRole("article", { name: "問劍 合集" });
    for (const name of ["問劍 合集", "問劍 合集（剪接中）", "上傳包影片"]) fireEvent.click(screen.getByRole("article", { name }).querySelector("summary") as HTMLElement);
    const link = within(full).getByRole("link", { name: "下載 1080p 成片" });
    expect(link.getAttribute("href")).toBe("/api/admin-video-download/wenjian-full");
    expect(link.getAttribute("download")).toBe("wenjian-full.mp4");
    const cut = screen.getByRole("article", { name: "問劍 合集（剪接中）" });
    expect(cut.textContent).toContain("成片還在工人的工作區");
    expect(within(cut).queryByRole("link")).toBeNull();
    const plain = screen.getByRole("article", { name: "上傳包影片" });
    expect(plain.textContent).not.toContain("1080p");
    expect(plain.textContent).not.toContain("工作區");
    // The video page says whose compilation it is and offers the same download.
    fireEvent.click(within(full).getByRole("button", { name: "打開 wenjian-full" }));
    await screen.findByText("作品 wenjian 的合集");
    expect(screen.getByRole("link", { name: "下載 1080p 成片" }).getAttribute("href")).toBe("/api/admin-video-download/wenjian-full");
    expect(screen.queryByText(/第 0 集/)).toBeNull();
  });

  it("selects the text for Ctrl+C when the clipboard is refused, and shows the form on a ready video's page", async () => {
    const confirmation = {
      id: "66666666-6666-4666-8666-666666666666", gate: "publish", content_sha256: "5".repeat(64), summary: "上傳包",
      payload: {
        package: { ok: true, final_sha256: "5".repeat(64), items: [{ id: "files", ok: true, detail: "13 files" }, { id: "descriptions", ok: true }, { id: "captions", ok: true }, { id: "disclosure", ok: true }] },
        zh: { title: "標題", description: "說明", tags: [] },
      },
      files: [],
      status: "approved", choice: null, note: null, decided_at: "2026-09-27T05:00:00Z", created_at: "2026-09-27T05:00:00Z",
    };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ ...summary, pending: 0, publish_approved_at: "2026-09-27T05:00:00Z", reviews: [confirmation] }))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read", "content.manage"])}><AdminVideoReviews /></AdminOperationsProvider>);
    expect(await screen.findByRole("form", { name: "已上傳到 YouTube" })).toBeTruthy();
    const confirmed = screen.getByRole("article", { name: "上架確認" });
    expect(within(confirmed).getByLabelText("上傳包檢查").textContent).toContain("4 項全過");
    expect(within(confirmed).getByLabelText("上傳包檢查").textContent).toContain("檔案 · 13 files");
    fireEvent.click(screen.getByRole("button", { name: "複製 中文說明欄" }));
    expect((await screen.findByRole("status")).textContent).toContain("沒辦法自動複製");
    const field = screen.getByRole("textbox", { name: "中文說明欄" }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, "說明".length]);
  });

  it("tells a published video's page whether its mp4 is still in the store", async () => {
    const gone = { ...summary, pending: 0, youtube_video_id: "dQw4w9WgXcQ", youtube_publish_at: "2026-09-01T12:00:00Z", publish_approved_at: "2026-08-30T00:00:00Z", reviews: [] };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json(gone))));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    const { unmount } = render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByText(/YouTube 影片 dQw4w9WgXcQ/);
    expect(screen.getByText(/YouTube 影片 dQw4w9WgXcQ/).textContent).toContain("排定");
    expect(screen.getByText(/已從審核區刪除/)).toBeTruthy();
    unmount();
    const fresh = { ...gone, youtube_publish_at: new Date(Date.now() + 86_400_000).toISOString(), publish_approved_at: new Date().toISOString() };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json(fresh))));
    render(<AdminOperationsProvider bootstrap={bootstrap(["content.read"])}><AdminVideoReviews /></AdminOperationsProvider>);
    await screen.findByText(/YouTube 影片 dQw4w9WgXcQ/);
    expect(screen.getByText(/上架滿 7 天後從審核區刪除/)).toBeTruthy();
  });

  it("reads a video id out of every address shape and nothing else", () => {
    const id = "dQw4w9WgXcQ";
    for (const pasted of [id, `https://youtu.be/${id}?si=x`, `https://www.youtube.com/watch?t=30s&v=${id}`, `https://youtube.com/shorts/${id}`, `https://studio.youtube.com/video/${id}/edit`, `youtu.be/${id}`, `m.youtube.com/watch?v=${id}`]) {
      expect(youtubeVideoId(pasted)).toBe(id);
    }
    for (const pasted of ["", "dQw4w9WgXc", `https://example.com/watch?v=${id}`, `https://youtube.com.evil.example/watch?v=${id}`, "https://www.youtube.com/channel/UCabcdefghij", "javascript:alert(1)", "https://["]) {
      expect(youtubeVideoId(pasted)).toBeNull();
    }
  });
});

// Ticket 2026-10-10-let-the-owner-re-request-a: a dub track the worker gave up on stayed "skipped"
// for good, since unticking and ticking it again changes nothing the worker reads. The dub's cell
// now offers to make it again (docs/videos/DUBS.md) and says where that request stands. Everything
// after the click is read from the project the server sends back, so these move the stubbed project
// on instead of looking at local state.
describe("asking for a skipped dub again from the language panel", () => {
  const REASON = "k7p2 重錄後還是塞不進時間";
  const ID = "0d3b7c1e-6f0a-4c59-9d57-0d6a3f1c2b11";
  const ASKED = "2026-10-10T12:40:03Z";
  const TAKEN = "2026-10-10T12:44:10Z";
  const ENDED = "2026-10-10T13:05:42Z";
  // The page writes a time in the runtime's own zone (useWhen passes no timeZone: Taipei on the
  // owner's machine, UTC on CI), so no test types one; the expected text is built the same way.
  const at = (iso: string) => new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)).replace(/\s+/g, " ");
  const COST = "會再花語音合成、逐句聽寫和 Jev 檢查的額度，送出前會先看本月的語音額度。影片上架滿 7 天後，只要沒有等你決定的審核卡，工作檔就會清掉，清掉後不能再做；還想再做的語言，請在按語言審核卡的按鈕之前先要求";
  const BUTTON = "日文 配音 再做一次";
  // What the made line says of the other languages' tracks on the card: true whether or not they were confirmed.
  const OTHERS = "卡片會把其他語言的音軌再列一次：這個面板上寫「你說已上傳」的不用重傳，其餘的還沒有確認過，要和這一條一起上傳。";
  const part = (state: string, reason: string | null = null) => ({ state, reason });
  const made = { metadata: part("ready"), captions: part("ready") };
  const all = { metadata: true, captions: true, dub: true };
  // A finished tutorial: the English track is confirmed, the Japanese one was given up on.
  const video = {
    ...summary, pending: 0, ready_to_upload: false, locales_decided_at: "2026-10-08T04:30:00Z",
    checklist: [{ key: "final_video_approved", label: "成片核准", done: true }],
    locales: { en: all, ja: all } as Record<string, typeof all>,
    languages: { en: { ...made, dub: part("uploaded") }, ja: { ...made, dub: part("skipped", REASON) } } as Record<string, Record<string, ReturnType<typeof part>>>,
    reviews: [] as unknown[],
  };
  const request = (status: string, fields: Record<string, unknown> = {}) => ({ id: ID, status, open: false, stalled: false, requested_at: ASKED, taken_at: null, finished_at: null, reason: null, replaced_reason: REASON, ...fields });

  /** Answers every read with `project()` as it is at that moment, and records each POST before `answer` replies to it. */
  function stub(project: () => Record<string, unknown>, answer: (posts: string[]) => Response = () => Response.json({})) {
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        posts.push(url);
        return Promise.resolve(answer(posts));
      }
      return Promise.resolve(Response.json(url.endsWith("/admin/videos?shorts=exclude") ? [project()] : project()));
    }));
    window.history.replaceState(null, "", "/?video=ai-model-choice");
    return posts;
  }
  /** The video's page; `row(1)` is the Japanese row as it is now, its third cell the dub's. */
  async function open(capabilities = ["content.read", "content.manage"]) {
    const view = render(<AdminOperationsProvider bootstrap={bootstrap(capabilities)}><AdminVideoReviews /></AdminOperationsProvider>);
    const panel = await screen.findByRole("region", { name: "這支影片的語言" });
    return { panel, row: (index: number) => [...panel.querySelectorAll("tbody tr")][index] as HTMLElement, unmount: view.unmount };
  }
  const offers = (panel: HTMLElement) => within(panel).queryAllByRole("button", { name: /再做一次/ });

  it("a manager asks for a skipped dub again: the cost is on the cell, the confirmation names it, the POST goes to that locale, and the cell then says it waits", async () => {
    let asked = false;
    const posts = stub(() => (asked ? { ...video, dub_retries: { ja: request("requested", { open: true }) } } : video), () => {
      asked = true;
      return Response.json(video);
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      const { panel, row } = await open();
      expect(row(1).textContent).toContain(`跳過（${REASON}）`);
      expect(within(row(1)).getByText(COST)).toBeTruthy();
      fireEvent.click(within(row(1)).getByRole("button", { name: BUTTON }));
      await waitFor(() => expect(posts).toEqual(["/api/travel/admin/videos/ai-model-choice/languages/ja/dub/retry"]));
      expect(confirm).toHaveBeenCalledOnce();
      const question = String(confirm.mock.calls[0][0]);
      expect(question).toMatch(/^要再做一次日文配音嗎？/);
      expect(question).toContain("會再花語音合成、聽寫和 Jev 檢查的額度（最多一整條音軌）");
      // The page reads the video again, and what the cell says now is the server's word.
      expect(await within(panel).findByText(`已要求再做一次（${at(ASKED)}），等工人下一輪接手；這時還沒開始做`)).toBeTruthy();
      expect(offers(panel)).toHaveLength(0);
      expect(within(panel).queryByText(COST)).toBeNull();
      expect(row(1).textContent).toContain(`跳過（${REASON}）`);
      expect(within(panel).queryByRole("alert")).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  it("only the skipped dub's row offers to try again, under its own name", async () => {
    // Korean's captions were given up on and its dub is not reported yet: neither is a skipped dub.
    stub(() => ({ ...video, locales: { ...video.locales, ko: all }, languages: { ...video.languages, ko: { metadata: part("ready"), captions: part("skipped", "翻譯沒過"), dub: part("working") } } }));
    const { panel, row } = await open();
    expect(row(2).textContent).toContain("跳過（翻譯沒過）");
    expect(offers(panel)).toHaveLength(1);
    const button = within(row(1)).getByRole("button", { name: BUTTON });
    expect(button.textContent).toBe("再做一次");
    // In the dub's cell and outside the checkbox's label, so a click on it ticks nothing.
    expect(button.closest("td")).toBe(row(1).querySelectorAll("td")[2]);
    expect(button.closest("label")).toBeNull();
    expect(within(row(0)).queryByRole("button")).toBeNull();
    expect(within(row(2)).queryByRole("button")).toBeNull();
  });

  it("cancelling the confirmation asks for no dub", async () => {
    const posts = stub(() => video);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      const { panel } = await open();
      const button = within(panel).getByRole("button", { name: BUTTON });
      fireEvent.click(button);
      expect(confirm).toHaveBeenCalledOnce();
      expect(posts).toEqual([]);
      expect(button).toHaveProperty("disabled", false);
      expect(button.textContent).toBe("再做一次");
      expect(within(panel).queryByRole("alert")).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  it("a reader sees why the dub was skipped and no button", async () => {
    stub(() => ({ ...video, dub_retries: { ja: request("expired") } }));
    const { panel, row } = await open(["content.read"]);
    expect(row(1).textContent).toContain(`跳過（${REASON}）`);
    // How the last request ended is for every reader; asking again and its price are the manager's.
    expect(within(row(1)).getByText(`${at(ASKED)} 的要求 24 小時內沒有工人接手，已自動取消，沒有花錢；確認工人在跑之後可以再要求`)).toBeTruthy();
    expect(offers(panel)).toHaveLength(0);
    expect(within(panel).queryByText(COST)).toBeNull();
  });

  it("a refused dub request leaves the alert with the API's sentence and the button in place", async () => {
    const refusals = [
      { status: 429, code: "video_speech_budget_exhausted", detail: "本月的 Gemini 語音字數預算（300000 字）只剩 1200 字，不夠再做一條配音（約 6120 字）；可調高 VIDEO_SPEECH_GEMINI_MONTHLY_CHARACTER_LIMIT，或等下個月" },
      { status: 409, code: "video_dub_retry_worker_stopped", detail: "工人被 STOP 檔停住了；移掉之後再要求" },
    ];
    const posts = stub(() => video, (sent) => {
      const { status, ...problem } = refusals[sent.length - 1];
      return Response.json(problem, { status });
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      const { panel, row } = await open();
      for (const [index, refusal] of refusals.entries()) {
        fireEvent.click(within(panel).getByRole("button", { name: BUTTON }));
        await waitFor(() => expect(within(panel).getByRole("alert").textContent).toBe(`沒有送出：${refusal.detail}`));
        expect(posts).toHaveLength(index + 1);
        // Nothing was recorded: the cell is as it was, and the button is back for another try.
        await waitFor(() => expect(within(panel).getByRole("button", { name: BUTTON })).toHaveProperty("disabled", false));
        expect(within(panel).getByRole("button", { name: BUTTON }).textContent).toBe("再做一次");
        expect(row(1).textContent).toContain(`跳過（${REASON}）`);
        expect(within(row(1)).getByText(COST)).toBeTruthy();
      }
      expect(posts.every((url) => url === "/api/travel/admin/videos/ai-model-choice/languages/ja/dub/retry")).toBe(true);
    } finally {
      confirm.mockRestore();
    }
  });

  it("a tidied video says why the dub cannot be made again instead of offering the button", async () => {
    // English is blocked by a code this page has no sentence for: it says nothing more, and offers nothing.
    stub(() => ({ ...video, languages: { ...video.languages, en: { ...made, dub: part("skipped", "1.15 倍還塞不下") } }, dub_retry_blocked: { ja: "tidied", en: "a_later_code" } }));
    const { panel, row } = await open();
    expect(row(1).textContent).toContain(`跳過（${REASON}）`);
    expect(within(row(1)).getByText("不能再做：這支影片的工作檔已經清掉，成片與配音的錄音都不在了。要補這條音軌，只能請人在工人主機上手動重新合成，再自己上傳到 Studio")).toBeTruthy();
    expect(row(0).querySelectorAll("td")[2].textContent).toBe("跳過（1.15 倍還塞不下）");
    expect(offers(panel)).toHaveLength(0);
    expect(within(panel).queryByText(COST)).toBeNull();
  });

  it("a dub the worker took shows since when and the reason it replaces", async () => {
    let stalled = false;
    const taken = () => ({ ...video, languages: { ...video.languages, ja: { ...made, dub: part("working") } }, dub_retries: { ja: request("taken", { open: true, stalled, taken_at: TAKEN }) } });
    stub(taken);
    const first = await open();
    const cell = first.row(1).querySelectorAll("td")[2] as HTMLElement;
    // The dub is in the making again, so its state no longer carries the old reason; the cell keeps it.
    expect(cell.textContent).toContain("尚未完成");
    expect(within(cell).getByText(`工人已接手再做一次（${at(TAKEN)}）；結果出來後這一格會更新`)).toBeTruthy();
    expect(within(cell).getByText(`原本跳過的原因：${REASON}`)).toBeTruthy();
    expect(offers(first.panel)).toHaveLength(0);
    first.unmount();

    // Two hours on with no result: where to look, and what the video's own retry can and cannot do.
    stalled = true;
    const second = await open();
    expect(within(second.row(1)).getByText(`工人 ${at(TAKEN)} 接手後超過 2 小時沒有結果：原因看這支影片上方的等待或卡住說明。卡住的話，按「重試這支影片」會再試一次；說明寫的如果是付費請求沒有收到回覆，要先有人在工人主機上清掉那筆記錄，不然重試還是停在同一個地方`)).toBeTruthy();
    expect(within(second.row(1)).getByText(`原本跳過的原因：${REASON}`)).toBeTruthy();
    expect(offers(second.panel)).toHaveLength(0);
  });

  it("a waiting dub request that stalled says how it ends", async () => {
    stub(() => ({ ...video, dub_retries: { ja: request("requested", { open: true, stalled: true }) } }));
    const { panel, row } = await open();
    expect(within(row(1)).getByText(`已要求再做一次（${at(ASKED)}），超過 30 分鐘還沒有工人接手：工人可能正忙或沒在跑。滿 24 小時沒接手會自動取消，不會花錢`)).toBeTruthy();
    expect(row(1).textContent).toContain(`跳過（${REASON}）`);
    // It ends by itself; the cell does not send the owner to the checkbox, which past the upload would leave the video unsyncable.
    expect(row(1).textContent).not.toContain("勾");
    expect(offers(panel)).toHaveLength(0);
  });

  it("a made, a skipped-again, a refused and an expired dub request each show their line", async () => {
    const AGAIN = "k7p2 縮短兩輪後還是塞不進時間";
    const WHY = "配音工具說現在做不了：timeline.json was built for an older script; run tts again";
    // One request per row: English made and waiting on its card, Japanese given up on again, Korean refused by the worker.
    stub(() => ({
      ...video, locales: { ...video.locales, ko: all },
      languages: { en: { ...made, dub: part("ready") }, ja: { ...made, dub: part("skipped", AGAIN) }, ko: { ...made, dub: part("skipped", "1.15 倍還塞不下") } },
      dub_retries: { en: request("made", { taken_at: TAKEN, finished_at: ENDED }), ja: request("skipped", { taken_at: TAKEN, finished_at: ENDED, reason: AGAIN }), ko: request("refused", { finished_at: ENDED, reason: WHY }) },
    }));
    const first = await open();
    expect(within(first.row(0)).getByText(`再做一次做出來了（${at(ENDED)}）：到下面的語言審核卡下載這條音軌，上傳到 Studio 後按卡片上的按鈕。${OTHERS}這個語言的字幕也照新配音重切過，YouTube 上已有的字幕不會自動更換。其他跳過的語言還想再做的話，請先要求再按卡片上的按鈕：影片上架滿 7 天後，審核卡一核准工作檔就會清掉`)).toBeTruthy();
    expect(within(first.row(0)).queryByRole("button")).toBeNull();
    expect(first.row(1).textContent).toContain(`跳過（${AGAIN}）`);
    expect(within(first.row(1)).getByText(`${at(ENDED)} 再做了一次，還是做不出來，原因如上`)).toBeTruthy();
    expect(within(first.row(2)).getByText(`${at(ASKED)} 的要求沒有做出新的音軌：${WHY}`)).toBeTruthy();
    // A try that ended without a track can be asked for again.
    expect(offers(first.panel).map((button) => button.getAttribute("aria-label"))).toEqual([BUTTON, "韓文 配音 再做一次"]);
    first.unmount();

    // Nobody took the Japanese request for a day; the English card was approved, so that track is simply uploaded.
    stub(() => ({ ...video, dub_retries: { en: request("made", { taken_at: TAKEN, finished_at: ENDED }), ja: request("expired") } }));
    const second = await open();
    expect(within(second.row(1)).getByText(`${at(ASKED)} 的要求 24 小時內沒有工人接手，已自動取消，沒有花錢；確認工人在跑之後可以再要求`)).toBeTruthy();
    expect(second.row(0).querySelectorAll("td")[2].textContent).toBe("你說已上傳");
    expect(offers(second.panel).map((button) => button.getAttribute("aria-label"))).toEqual([BUTTON]);
  });

  it("a re-made track whose card was sent back says so above the button", async () => {
    // The request ended as made; the review that carried the track was rejected, so the dub reads skipped again.
    stub(() => ({ ...video, dub_retries: { ja: request("made", { taken_at: TAKEN, finished_at: ENDED }) } }));
    const { row } = await open();
    expect(row(1).textContent).toContain(`跳過（${REASON}）`);
    const line = within(row(1)).getByText(`${at(ENDED)} 再做一次做出來的音軌，那一批語言審核被退回了，所以這一格又是先前跳過的原因。再做一次會沿用同樣的錄音：翻譯或規則沒變的話，做出來的還是同一條，也不會有新的審核卡`);
    const button = within(row(1)).getByRole("button", { name: BUTTON });
    expect(line.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row(1).textContent).not.toContain("再做一次做出來了");
  });

  it("a made dub beside another language's track nobody confirmed does not call its own track the only new one", async () => {
    // Asked while the first languages card still waited: the new batch replaced it, so the English track was never confirmed.
    stub(() => ({ ...video, pending: 1, languages: { en: { ...made, dub: part("ready") }, ja: { ...made, dub: part("ready") } }, dub_retries: { ja: request("made", { taken_at: TAKEN, finished_at: ENDED }) } }));
    const { panel, row } = await open();
    const [english, japanese] = [0, 1].map((index) => row(index).querySelectorAll("td")[2] as HTMLElement);
    // The English cell is in the panel's own words a track still to upload, and the Japanese line sends the owner to it.
    expect(english.textContent).toBe("已完成");
    expect(japanese.textContent).toContain(OTHERS);
    expect(panel.textContent).not.toContain("只有這一條是新的");
    expect(offers(panel)).toHaveLength(0);
  });

  it("a re-made track sent back when no earlier languages review counts says so and offers nothing", async () => {
    // The new batch had replaced a card that still waited; sent back, no batch counts, so every part reads as not made.
    const none = { metadata: part("working"), captions: part("working"), dub: part("working") };
    stub(() => ({ ...video, languages: { en: none, ja: none }, dub_retries: { ja: request("made", { taken_at: TAKEN, finished_at: ENDED }) } }));
    const { panel, row } = await open();
    const cell = row(1).querySelectorAll("td")[2] as HTMLElement;
    const line = `${at(ENDED)} 再做一次做出來的音軌，那一批語言審核被退回了，在它之前也沒有還算數的語言審核（它取代了當時還在等你決定的那一張），所以這支影片現在沒有算數的語言審核，這一格暫時不能再要求。翻譯或規則沒變之前，工人送出的還是被退回的那一批，不會有新的審核卡`;
    expect(within(cell).getByText(line)).toBeTruthy();
    // The state's own label stays the only place that word is written, and the server would refuse a click.
    expect(cell.textContent).toBe(`尚未完成${line}`);
    expect(offers(panel)).toHaveLength(0);
    expect(within(panel).queryByText(COST)).toBeNull();
    expect(row(0).querySelectorAll("td")[2].textContent).toBe("尚未完成");
  });

  it("the alert of a request whose answer was lost goes once the video reads as asked", async () => {
    // The server stored the request and the answer failed on the way back: the page reads the video again at once.
    let stored = false;
    const posts = stub(() => (stored ? { ...video, dub_retries: { ja: request("requested", { open: true }) } } : video), () => {
      stored = true;
      return Response.json({ code: "bad_gateway", detail: "上游沒有回應" }, { status: 502 });
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      const { panel, row } = await open();
      fireEvent.click(within(panel).getByRole("button", { name: BUTTON }));
      const waiting = await within(row(1)).findByText(`已要求再做一次（${at(ASKED)}），等工人下一輪接手；這時還沒開始做`);
      expect(posts).toHaveLength(1);
      // What the cell says is the server's word, and nothing beside it says the request was not sent.
      await waitFor(() => expect(within(panel).queryByRole("alert")).toBeNull());
      expect(panel.textContent).not.toContain("沒有送出");
      expect(offers(panel)).toHaveLength(0);
      // The line arrives in a region a screen reader announces; every saved dub has one, also while it says nothing.
      expect(waiting.parentElement?.getAttribute("aria-live")).toBe("polite");
      expect(row(0).querySelectorAll("td")[2].querySelector("[aria-live=polite]")?.textContent).toBe("");
      expect(row(0).querySelectorAll("td")[1].querySelector("[aria-live]")).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  it("a dub that failed again while a languages card waits says the card has nothing new for it", async () => {
    const AGAIN = "k7p2 縮短兩輪後還是塞不進時間";
    // The batch of the failed try restates the English track, so it waits for the owner with nothing new on it.
    const batch = {
      id: "66666666-6666-4666-8666-666666666666", gate: "languages", content_sha256: "6".repeat(64), summary: "語言：en 配音、ja 配音跳過",
      payload: { locales: { en: { metadata: "ready", captions: "ready", dub: "ready", file: "en.m4a", format: "m4a", file_role: "dub_en" }, ja: { metadata: "ready", captions: "ready", dub: { status: "skipped", reason: AGAIN } } } },
      files: [{ role: "dub_en", sha256: "1".repeat(64), size: 10, content_type: "audio/mp4" }],
      status: "pending", choice: null, note: null, decided_at: null, created_at: ENDED,
    };
    const failed = (review: Record<string, unknown>) => ({ ...video, pending: review.status === "pending" ? 1 : 0, languages: { ...video.languages, ja: { ...made, dub: part("skipped", AGAIN) } }, dub_retries: { ja: request("skipped", { taken_at: TAKEN, finished_at: ENDED, reason: AGAIN }) }, reviews: [review] });
    const plain = `${at(ENDED)} 再做了一次，還是做不出來，原因如上`;
    const withCard = `${plain}。下面那張等你決定的語言審核卡上沒有這個語言的新音軌；你已經確認上傳的音軌不用重傳，但要按下它的按鈕，網站才會再把這支影片的語言送到 YouTube`;
    stub(() => failed(batch));
    const waiting = await open();
    await screen.findByRole("article", { name: "語言" });
    expect(within(waiting.row(1)).getByText(withCard)).toBeTruthy();
    expect(within(waiting.row(1)).queryByText(plain)).toBeNull();
    expect(offers(waiting.panel)).toHaveLength(1);
    waiting.unmount();

    // Once that card is decided nothing waits below, and the cell says only that the try failed.
    stub(() => failed({ ...batch, status: "approved", decided_at: "2026-10-10T14:00:00Z" }));
    const decided = await open();
    expect(within(decided.row(1)).getByText(plain)).toBeTruthy();
    expect(within(decided.row(1)).queryByText(withCard)).toBeNull();
    expect(offers(decided.panel)).toHaveLength(1);
  });

  it("an unsaved un-tick hides the dub's try-again button", async () => {
    stub(() => video);
    const { panel, row } = await open();
    const box = within(panel).getByRole("checkbox", { name: "日文 配音" });
    expect(offers(panel)).toHaveLength(1);
    fireEvent.click(box);
    // The saved choice still shows where the dub stands; asking for a part being unticked is not offered.
    expect(row(1).textContent).toContain(`跳過（${REASON}）`);
    expect(offers(panel)).toHaveLength(0);
    expect(within(panel).queryByText(COST)).toBeNull();
    fireEvent.click(box);
    expect(within(panel).getByRole("button", { name: BUTTON })).toBeTruthy();
    expect(within(panel).getByText(COST)).toBeTruthy();
  });
});
