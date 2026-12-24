import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminOperationsProvider } from "./admin-operations-provider";
import { AdminVideoReviews } from "./admin-video-reviews";
import { AdminVideoScripts, type ScriptEpisode, type ScriptPage, type ScriptSync } from "./admin-video-scripts";
import { api } from "@/lib/api";
import { videoScriptsCopy } from "@/lib/video-scripts-copy";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
vi.mock("@/components/header-session", () => ({ useHeaderSession: () => ({ user: null, sessionIdentity: null, status: undefined }) }));
const copy = videoScriptsCopy("zh-TW");
const sync: ScriptSync = { checked_at: "2026-12-24T03:00:00Z", synced_at: "2026-12-24T03:00:00Z", status: "updated", error: null, requested_at: null, remaining: 0, episodes: 2,
  listed: [{ series: "奇聞檔案局", episodes: 1, found: true }, { series: "Shorts", episodes: 0, found: false }] };
const curio: ScriptEpisode = {
  path: "奇聞檔案局/H-歷史懸案/H01/製作檔/curio-h01-lost-colony", series: "奇聞檔案局", category: "H-歷史懸案", code: "H01", slug: "curio-h01-lost-colony",
  folder_url: "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp", modified_at: "2026-12-20T03:00:00Z", synced_at: "2026-12-24T03:00:00Z", files: 12, bytes: 3 * 1024 * 1024,
  has: ["script", "review", "thumbnails"], parts: [{ name: "腳本定稿", files: 4, bytes: 4000 }],
  docs: [{ name: "腳本定稿/script.md", bytes: 30, url: "https://drive.google.com/file/d/1ScriptFileId0001/view" }, { name: "review/round-1.md", bytes: 4, url: null }],
  site: { title: "消失的殖民地", stage: "published", state: "published", youtube_video_id: "abcdefghijk", youtube_publish_at: "2026-12-21T12:00:00Z" },
};
const stw: ScriptEpisode = { ...curio, path: "原來如此事務所/A-生活/A02/製作檔/sothatswhy-a02-salt", series: "原來如此事務所", category: "A-生活", code: "A02", slug: "sothatswhy-a02-salt", folder_url: null, has: ["script"], docs: [], site: null };
const provider = { admin_roles: [], admin_capabilities: ["content.read", "content.manage"], navigation: [], pending_counts: {}, system_status: {}, environment: "test", can_deploy: false, can_manage_database: false };

function respond(changes: Partial<ScriptPage> = {}) {
  const calls: string[] = [];
  vi.mocked(api).mockImplementation(async (path, options) => {
    const value = String(path);
    calls.push(`${options?.method ?? "GET"} ${value}`);
    if (value === "/admin/video-scripts/drive-sync" && options?.method === "POST") return { ...sync, requested_at: "2026-12-24T04:00:00Z" };
    if (value.startsWith("/admin/video-scripts/document?")) {
      const name = new URLSearchParams(value.split("?")[1]).get("name");
      return { path: curio.path, name, text: name === "review/round-1.md" ? "盲審通過" : "# 消失的殖民地 腳本" };
    }
    if (value.startsWith("/admin/video-scripts?")) {
      const query = new URLSearchParams(value.split("?")[1]);
      const series = query.get("series");
      const items = [stw, curio].filter((item) => !series || item.series === series);
      return { sync, series: [{ name: "原來如此事務所", count: 1 }, { name: "奇聞檔案局", count: 1 }], categories: series ? [{ name: items[0].category, count: 1 }] : [], items, total: items.length, page: 1, page_size: 25, ...changes };
    }
    if (value === "/admin/video-dramas") return { schema_version: 1, status: "AUTHORED_TEXT_NOT_PRODUCTION_STATE", series: [{ key: "tai-nainai", name: "恁祖媽今年18", content_sha256: "a".repeat(64), counts: { episodes: 0, brief: 0, script: 0, storyboard: 0, review: 0 }, episodes: [], documents: [] }] };
    throw new Error(`unexpected ${value}`);
  });
  return calls;
}
const show = (url: string, node = <AdminVideoScripts />) => {
  window.history.replaceState(null, "", url);
  return render(<AdminOperationsProvider bootstrap={provider}>{node}</AdminOperationsProvider>);
};
afterEach(() => {
  vi.mocked(api).mockReset();
  window.history.replaceState(null, "", "/");
});

describe("the scripts on Google Drive in video admin", () => {
  it("is the scripts tab: each episode with what Drive holds, its video on the site and its texts", async () => {
    const calls = respond();
    show("/zh-TW/admin/videos?tab=scripts", <AdminVideoReviews />);
    expect(await screen.findByRole("heading", { name: "消失的殖民地" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "腳本" }).getAttribute("aria-selected")).toBe("true");
    expect(calls[0]).toBe("GET /admin/video-scripts?page=1&page_size=25");
    // An episode not imported to the site is listed by its folder name.
    expect(screen.getByRole("heading", { name: "sothatswhy-a02-salt" })).toBeTruthy();
    const [, card] = screen.getAllByTestId("script-episode");
    expect(within(card).getByText("腳本定稿").className).toContain("emerald");
    expect(within(card).getByText("配音").className).toContain("slate");
    expect(within(card).getByText("已在 YouTube")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "YouTube" }).getAttribute("href")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
    expect(within(card).getByRole("link", { name: "雲端資料夾" }).getAttribute("href")).toBe(curio.folder_url);
    expect(within(card).getByText(/12 個檔案、3 MB/)).toBeTruthy();
    expect(within(screen.getAllByTestId("script-episode")[0]).getByText("尚未匯入網站")).toBeTruthy();
    expect(within(screen.getAllByTestId("script-episode")[0]).queryByRole("link", { name: "雲端資料夾" })).toBeNull();

    // The script first; a review note is one click away, each read only when opened.
    expect(calls.some((call) => call.includes("/document"))).toBe(false);
    fireEvent.click(within(card).getByText(copy.read));
    expect(await within(card).findByText("# 消失的殖民地 腳本")).toBeTruthy();
    expect(within(card).getByRole("link", { name: copy.driveFile }).getAttribute("href")).toBe(curio.docs[0].url);
    fireEvent.click(within(card).getByRole("tab", { name: "review/round-1.md" }));
    expect(await within(card).findByText("盲審通過")).toBeTruthy();
    expect(within(card).queryByRole("link", { name: copy.driveFile })).toBeNull();

    // The video of the same slug opens on the video page.
    fireEvent.click(within(card).getByRole("button", { name: copy.site.open }));
    await waitFor(() => expect(new URL(window.location.href).searchParams.get("video")).toBe("curio-h01-lost-colony"));
  });

  it("narrows by series, category and search in the address, and asks only GET until the owner asks for Drive", async () => {
    const calls = respond();
    show("/zh-TW/admin/videos?tab=scripts");
    const series = await screen.findByRole("group", { name: copy.seriesLabel });
    expect(within(series).getByRole("button", { name: /^全部系列/ }).textContent).toBe("全部系列 2");
    expect(screen.queryByRole("combobox", { name: copy.categoryLabel })).toBeNull();
    fireEvent.click(within(series).getByRole("button", { name: /^奇聞檔案局/ }));
    await waitFor(() => expect(calls.at(-1)).toContain("series=%E5%A5%87%E8%81%9E%E6%AA%94%E6%A1%88%E5%B1%80"));
    await waitFor(() => expect(screen.getAllByTestId("script-episode")).toHaveLength(1));
    fireEvent.change(await screen.findByRole("combobox", { name: copy.categoryLabel }), { target: { value: "H-歷史懸案" } });
    await waitFor(() => expect(new URL(window.location.href).searchParams.get("drive_category")).toBe("H-歷史懸案"));
    fireEvent.change(screen.getByRole("searchbox", { name: copy.search }), { target: { value: " h01 " } });
    fireEvent.click(screen.getByRole("button", { name: copy.searchButton }));
    await waitFor(() => expect(calls.at(-1)).toContain("q=h01"));
    expect(calls.every((call) => call.startsWith("GET "))).toBe(true);

    const line = screen.getByTestId("script-drive-sync");
    expect(within(line).getByText(/上次讀取雲端硬碟：.*共 2 集/)).toBeTruthy();
    expect(within(line).getByText("Shorts：雲端硬碟上還沒有這個資料夾")).toBeTruthy();
    fireEvent.click(within(line).getByRole("button", { name: copy.sync.button }));
    expect(await within(line).findByText(copy.sync.requested)).toBeTruthy();
    expect(within(line).getByRole("button", { name: copy.sync.button })).toHaveProperty("disabled", true);
    expect(calls.filter((call) => call.startsWith("POST "))).toEqual(["POST /admin/video-scripts/drive-sync"]);
  });

  it("says when Drive was never read, when a read failed or was cut short, and pages a long list", async () => {
    respond({ sync: { ...sync, checked_at: null, status: null, episodes: 0, listed: [] }, items: [], total: 0 });
    const first = show("/zh-TW/admin/videos?tab=scripts");
    expect(await screen.findByText(copy.sync.never)).toBeTruthy();
    expect(screen.getByText(copy.empty)).toBeTruthy();
    first.unmount();

    const calls = respond({ sync: { ...sync, status: "failed", error: "rclone lsjson: 403" }, total: 60 });
    const second = show("/zh-TW/admin/videos?tab=scripts&drive_page=2");
    expect(await screen.findByText("上次讀雲端硬碟失敗：rclone lsjson: 403")).toBeTruthy();
    expect(calls[0]).toContain("page=2");
    expect(screen.getByText("第 2 / 3 頁")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: copy.next }));
    await waitFor(() => expect(new URL(window.location.href).searchParams.get("drive_page")).toBe("3"));
    second.unmount();

    respond({ sync: { ...sync, status: "partial", remaining: 7 } });
    show("/zh-TW/admin/videos?tab=scripts");
    expect(await screen.findByText("還有 7 集排在下一輪送達")).toBeTruthy();
  });

  it("keeps the scripts packaged with the deploy folded below, read only when opened", async () => {
    const calls = respond();
    show("/zh-TW/admin/videos?tab=scripts");
    const legacy = await screen.findByText(copy.legacyTitle);
    expect(calls.some((call) => call.includes("/admin/video-dramas"))).toBe(false);
    const details = legacy.closest("details") as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(await screen.findByRole("combobox", { name: "劇名" })).toBeTruthy();
    expect(calls).toContain("GET /admin/video-dramas");
  });
});
