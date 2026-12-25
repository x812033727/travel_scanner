import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminDrivePanel, driveBackupLines, driveDatabaseLines, driveSizeText, type DriveOverview } from "./admin-drive-panel";
import { adminDriveCopy } from "@/lib/admin-drive-copy";

vi.mock("next-intl", () => ({ useLocale: () => "zh-TW" }));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={`/zh-TW${href}`} {...rest}>{children}</a>,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
// The videos' own card has its own test (admin-video-backup.test.tsx).
vi.mock("@/components/admin-video-backup", () => ({ VideoBackupCard: () => <section id="video-backup-settings" data-testid="video-backup-card" /> }));

const copy = adminDriveCopy("zh-TW");
const overview: DriveOverview = {
  sync: { checked_at: "2026-12-24T03:00:00Z", status: "ok", error: null, problems: [], requested_at: null },
  backup: { enabled: true, path: "AI/備份/AI劇", problem: null, uploaded: 12, backed_up: 10, unfinished: 2, overdue: 1, space: { free_bytes: 5 * 1024 ** 4, total_bytes: 10 * 1024 ** 4, at: "2026-12-24T02:00:00Z" } },
  database: { found: true, read_at: "2026-12-24T03:00:00Z", runs: 14, oldest_at: "2026-12-10T20:18:00Z", stale: false,
    newest: { name: "20261223T201910Z", at: "2026-12-23T20:19:10Z", files: 3, bytes: 52_000_000, folder_url: "https://drive.google.com/drive/folders/dump-folder" } },
  rules: { found: true, read_at: "2026-12-24T03:00:00Z", changelog_url: "https://drive.google.com/file/d/log/view",
    files: [
      { path: "CHANGELOG.md", folder: "", name: "CHANGELOG.md", bytes: 48_410, modified_at: "2026-12-24T14:42:59Z", url: "https://drive.google.com/file/d/log/view" },
      { path: "通用/lexicon.json", folder: "通用", name: "lexicon.json", bytes: 900, modified_at: null, url: null },
      { path: "解說系列共用/SCRIPT-REVIEW-RULES.md", folder: "解說系列共用", name: "SCRIPT-REVIEW-RULES.md", bytes: 20_000, modified_at: "2026-12-19T01:00:00Z", url: "https://drive.google.com/file/d/review/view" },
    ],
    changelog: [
      { at: "2026-12-24T14:42:00Z", agent: "gemini", target: "通用/lexicon.json", sha: "f8605c37223c", note: "補登詞條" },
      { at: null, agent: null, target: null, sha: null, note: "手寫的一行" },
    ] },
  sheets: { found: true, read_at: "2026-12-24T03:00:00Z", files: [
    { name: "奇聞檔案局", modified_at: "2026-12-22T06:49:57Z", url: "https://drive.google.com/open?id=sheet-1" },
    { name: "travel", modified_at: null, url: null },
  ] },
  scripts: { episodes: 31, checked_at: "2026-12-24T02:30:00Z" },
};

function stub(data: DriveOverview | null, asked?: DriveOverview["sync"]) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/travel/admin/drive/sync") && init?.method === "POST") return Promise.resolve(asked ? Response.json(asked) : new Response("{}", { status: 503 }));
    expect(url).toBe("/api/travel/admin/drive");
    return Promise.resolve(data ? Response.json(data) : new Response("{}", { status: 503 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

describe("AdminDrivePanel", () => {
  it("opens on the backups: the videos, the space, the nightly database copy and the scripts, above the videos' own card", async () => {
    window.history.replaceState(null, "", "/zh-TW/admin/drive");
    stub(overview);
    render(<AdminDrivePanel />);
    const videos = await screen.findByRole("article", { name: "影片備份" });
    expect(within(videos).getByText("10 / 12 支已備份，2 支未完成")).toBeTruthy();
    expect(within(videos).getByText("其中 1 支已超過時限")).toBeTruthy();
    expect(within(videos).getByRole("link", { name: "看每支影片的備份" }).getAttribute("href")).toBe("#video-backup-settings");
    expect(within(screen.getByRole("article", { name: "雲端空間" })).getByText("剩餘 5 TB，共 10 TB")).toBeTruthy();
    const database = screen.getByRole("article", { name: "資料庫每晚備份" });
    expect(within(database).getByText(/^最新一份：/)).toBeTruthy();
    expect(within(database).getByText("50 MB、3 個檔案")).toBeTruthy();
    expect(within(database).getByText(/^雲端共保留 14 份/)).toBeTruthy();
    expect(within(database).getByRole("link", { name: "雲端資料夾" }).getAttribute("href")).toBe("https://drive.google.com/drive/folders/dump-folder");
    const scripts = screen.getByRole("article", { name: "定稿腳本" });
    expect(within(scripts).getByText("雲端上有 31 集")).toBeTruthy();
    expect(within(scripts).getByRole("link", { name: "看腳本" }).getAttribute("href")).toBe("/zh-TW/admin/videos?tab=scripts");
    expect(screen.getByTestId("video-backup-card")).toBeTruthy();
    expect(within(screen.getByTestId("drive-sync")).getByText(/^上次讀取雲端硬碟：/)).toBeTruthy();
  });

  it("lists the rule files by folder with the newest changes first, filters them, and links each to Drive", async () => {
    window.history.replaceState(null, "", "/zh-TW/admin/drive?tab=rules");
    stub(overview);
    render(<AdminDrivePanel />);
    const changes = await screen.findAllByTestId("drive-rule-change");
    expect(changes).toHaveLength(2);
    expect(within(changes[0]).getByText("gemini")).toBeTruthy();
    expect(within(changes[0]).getByText("通用/lexicon.json")).toBeTruthy();
    expect(within(changes[0]).getByText("補登詞條")).toBeTruthy();
    expect(within(changes[1]).getByText("手寫的一行")).toBeTruthy();
    expect(screen.getByRole("link", { name: "開啟完整紀錄" }).getAttribute("href")).toBe("https://drive.google.com/file/d/log/view");
    expect(screen.getAllByTestId("drive-rule-folder").map((folder) => within(folder).getByRole("heading").textContent)).toEqual(["（_規則 根目錄）", "通用", "解說系列共用"]);
    expect(screen.getByRole("link", { name: "SCRIPT-REVIEW-RULES.md" }).getAttribute("href")).toBe("https://drive.google.com/file/d/review/view");
    expect(screen.queryByRole("link", { name: "lexicon.json" })).toBeNull();
    expect(screen.getByText("lexicon.json")).toBeTruthy();
    expect(screen.queryByTestId("video-backup-card")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "篩選檔名" }), { target: { value: "review" } });
    expect(screen.getAllByTestId("drive-rule-folder")).toHaveLength(1);
    expect(screen.getByText("1 個檔案")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "篩選檔名" }), { target: { value: "nothing-like-this" } });
    expect(screen.getByText("沒有符合的檔案")).toBeTruthy();
  });

  it("links the index sheets, and moves between tabs in the address", async () => {
    window.history.replaceState(null, "", "/zh-TW/admin/drive");
    stub(overview);
    render(<AdminDrivePanel />);
    fireEvent.click(await screen.findByRole("tab", { name: "總表" }));
    await waitFor(() => expect(new URL(window.location.href).searchParams.get("tab")).toBe("sheets"));
    const sheets = await screen.findAllByTestId("drive-sheet");
    expect(within(sheets[0]).getByRole("link", { name: "奇聞檔案局" }).getAttribute("href")).toBe("https://drive.google.com/open?id=sheet-1");
    expect(within(sheets[1]).queryByRole("link")).toBeNull();
    expect(within(sheets[1]).getByText("travel")).toBeTruthy();
  });

  it("says what the host has not read yet, names a section it could not read, and asks for another read", async () => {
    window.history.replaceState(null, "", "/zh-TW/admin/drive?tab=rules");
    const unread: DriveOverview = { ...overview, rules: null, sheets: null, database: null, scripts: { episodes: 0, checked_at: null },
      sync: { checked_at: "2026-12-24T03:00:00Z", status: "partial", error: null, requested_at: null, problems: [{ section: "sheets", message: "googleapi: Error 403" }] } };
    const fetchMock = stub(unread, { ...unread.sync, requested_at: "2026-12-24T04:00:00Z" });
    render(<AdminDrivePanel />);
    expect(await screen.findByText("主機還沒讀過規則")).toBeTruthy();
    expect(screen.getByText("總表讀不到，先顯示上一次的內容：googleapi: Error 403")).toBeTruthy();
    const button = screen.getByRole("button", { name: "重新讀取雲端硬碟" });
    fireEvent.click(button);
    expect(await screen.findByText("已請主機重新讀取；下一輪完成後重新整理這一頁就會更新。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重新讀取雲端硬碟" })).toHaveProperty("disabled", true);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    fireEvent.click(screen.getByRole("tab", { name: "總表" }));
    expect(await screen.findByText("主機還沒讀過總表")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "備份" }));
    expect(within(await screen.findByRole("article", { name: "資料庫每晚備份" })).getByText("主機還沒讀過資料庫備份")).toBeTruthy();
    expect(within(screen.getByRole("article", { name: "定稿腳本" })).getByText("主機還沒讀過腳本")).toBeTruthy();
  });

  it("shows a failed read with its reason, a request that did not go out, and a page that would not load", async () => {
    window.history.replaceState(null, "", "/zh-TW/admin/drive");
    stub({ ...overview, sync: { checked_at: "2026-12-24T03:00:00Z", status: "failed", error: "rclone: no config", problems: [], requested_at: null } });
    const first = render(<AdminDrivePanel />);
    expect(await screen.findByText("上次讀雲端硬碟失敗：rclone: no config")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新讀取雲端硬碟" }));
    expect((await screen.findByRole("alert")).textContent).toBe("請求沒有送出，請再試一次。");
    first.unmount();
    const fetchMock = stub(null);
    render(<AdminDrivePanel />);
    expect(await screen.findByText("雲端硬碟狀態讀取失敗")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(2));
  });
});

describe("the Drive lines the dashboard shares", () => {
  it("words the videos' backup by what is left to do", () => {
    const { backup } = overview;
    expect(driveBackupLines({ ...backup, enabled: false }, copy)).toEqual({ tone: "warning", lines: ["影片備份尚未開啟"] });
    expect(driveBackupLines({ ...backup, uploaded: 0, backed_up: 0, unfinished: 0, overdue: 0 }, copy)).toEqual({ tone: "ok", lines: ["還沒有上傳到 YouTube 的影片"] });
    expect(driveBackupLines({ ...backup, backed_up: 12, unfinished: 0, overdue: 0 }, copy)).toEqual({ tone: "ok", lines: ["12 支影片都已備份"] });
    expect(driveBackupLines({ ...backup, overdue: 0 }, copy)).toEqual({ tone: "pending", lines: ["10 / 12 支已備份，2 支未完成"] });
    expect(driveBackupLines({ ...backup, backed_up: 12, unfinished: 0, overdue: 0, problem: "lock_missing" }, copy)).toEqual({ tone: "failed", lines: ["12 支影片都已備份", "備份設定有問題：lock_missing"] });
  });

  it("words the nightly database copy, late or missing", () => {
    expect(driveDatabaseLines(null, copy, "zh-TW")).toEqual({ tone: "warning", lines: ["主機還沒讀過資料庫備份"] });
    expect(driveDatabaseLines({ found: false, read_at: null, runs: 0, oldest_at: null, stale: true, newest: null }, copy, "zh-TW")).toEqual({ tone: "failed", lines: ["雲端上還沒有資料庫備份"] });
    const late = driveDatabaseLines({ ...overview.database!, stale: true }, copy, "zh-TW");
    expect(late.tone).toBe("failed");
    expect(late.lines.at(-1)).toBe("超過一天半沒有新的備份");
    expect(driveSizeText(900, "en")).toBe("900 B");
    expect(driveSizeText(1536, "en")).toBe("1.5 KB");
    expect(driveSizeText(3 * 1024 ** 4, "en")).toBe("3 TB");
  });
});
