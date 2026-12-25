import { expect, test as base } from "@playwright/test";
import copy from "../lib/admin-drive-messages/zh-TW.json" with { type: "json" };
import { pretendSignedIn } from "./session";

// /admin/drive through the real same-origin BFF to tools/e2e-runtime-api.mjs: what the worker
// last read on Google Drive. Nothing here supplies a response; the one write is the request to
// read Drive again.
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
const test = base.extend<{ runtimeGuard: void }>({
  runtimeGuard: [async ({ page, baseURL }, use) => {
    const origin = new URL(baseURL!).origin;
    expect(new URL(origin).hostname).toBe("127.0.0.1");
    const errors: string[] = [], failedResponses: string[] = [], external: string[] = [], writes: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    page.on("response", (response) => {
      if (new URL(response.url()).origin === origin && response.status() >= 400) failedResponses.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    await page.context().route("**/*", (route) => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) { external.push(url.origin + url.pathname); return route.abort("blockedbyclient"); }
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${url.pathname}`);
      return route.continue();
    });
    await pretendSignedIn(page);
    await use();
    await expect.poll(() => page.locator("html").evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    expect(failedResponses, "All first-party requests must succeed").toEqual([]);
    expect(errors, "No browser or console errors").toEqual([]);
    expect(external, "The fixture must not contact other origins").toEqual([]);
    expect(writes.filter((write) => write !== "POST /api/travel/admin/drive/sync"), "The page only asks for another read").toEqual([]);
  }, { auto: true }],
});
test.use({ timezoneId: "Asia/Taipei", serviceWorkers: "block", trace: "retain-on-failure" });

test("the backups tab shows the videos, the space, the nightly database copy and the scripts above the videos' card", async ({ page }) => {
  await page.goto("/zh-TW/admin/drive");
  await expect(page.getByRole("heading", { level: 1, name: copy.title, exact: true })).toBeVisible();
  const videos = page.getByRole("article", { name: copy.cards.videos, exact: true });
  await expect(videos).toContainText(fill(copy.cards.videosSome, { backedUp: 10, uploaded: 12, unfinished: 2 }));
  await expect(videos).toContainText(fill(copy.cards.videosOverdue, { overdue: 1 }));
  await expect(page.getByRole("article", { name: copy.cards.space, exact: true })).toContainText(fill(copy.cards.spaceLine, { free: "5 TB", total: "10 TB" }));
  const database = page.getByRole("article", { name: copy.cards.database, exact: true });
  await expect(database).toContainText(fill(copy.cards.databaseSize, { size: "50 MB", files: 3 }));
  await expect(database.getByRole("link", { name: copy.cards.openFolder, exact: true })).toHaveAttribute("href", "https://drive.google.com/drive/folders/synthetic-dump-folder");
  await expect(page.getByRole("article", { name: copy.cards.scripts, exact: true }).getByRole("link", { name: copy.cards.openScripts, exact: true }))
    .toHaveAttribute("href", "/zh-TW/admin/videos?tab=scripts");
  // The videos' own backup card moved here from the videos settings tab.
  await expect(page.locator("#video-backup-settings")).toBeVisible();
  // A section the worker could not read is named, and the earlier reading stays.
  const sync = page.getByTestId("drive-sync");
  await expect(sync).toContainText(fill(copy.sync.problem, { section: copy.sync.sections.sheets, message: "synthetic sheets problem" }));
  await sync.getByRole("button", { name: copy.sync.button, exact: true }).click();
  await expect(sync).toContainText(copy.sync.requested);
  await expect(sync.getByRole("button", { name: copy.sync.button, exact: true })).toBeDisabled();
});

test("the rules tab lists the rule files by folder under the newest changes, and the sheets tab links each sheet", async ({ page }) => {
  await page.goto("/zh-TW/admin/drive?tab=rules");
  const changes = page.getByTestId("drive-rule-change");
  await expect(changes).toHaveCount(2);
  await expect(changes.first()).toContainText("Synthetic change note");
  await expect(changes.first()).toContainText("common/synthetic-lexicon.json");
  await expect(page.getByRole("link", { name: copy.rules.changelogOpen, exact: true })).toHaveAttribute("href", "https://drive.google.com/file/d/synthetic-changelog/view");
  await expect(page.getByTestId("drive-rule-folder")).toHaveCount(3);
  await expect(page.getByRole("link", { name: "SYNTHETIC-REVIEW-RULES.md", exact: true })).toHaveAttribute("href", "https://drive.google.com/file/d/synthetic-rules/view");
  await page.getByRole("searchbox", { name: copy.rules.filter, exact: true }).fill("lexicon");
  await expect(page.getByTestId("drive-rule-folder")).toHaveCount(1);
  await expect(page.locator("#video-backup-settings")).toHaveCount(0);

  await page.goto("/zh-TW/admin/drive?tab=sheets");
  const sheets = page.getByTestId("drive-sheet");
  await expect(sheets).toHaveCount(2);
  await expect(sheets.first().getByRole("link", { name: "Synthetic index sheet", exact: true })).toHaveAttribute("href", "https://drive.google.com/open?id=synthetic-sheet");
  await expect(sheets.nth(1).getByRole("link")).toHaveCount(0);
});

test("the dashboard carries the Drive card", async ({ page }) => {
  await page.goto("/zh-TW/admin");
  const card = page.getByTestId("admin-drive-summary");
  await expect(card).toContainText(fill(copy.cards.videosSome, { backedUp: 10, uploaded: 12, unfinished: 2 }));
  await expect(card.getByRole("link", { name: copy.dashboard.open })).toHaveAttribute("href", "/zh-TW/admin/drive");
  // The link the videos settings tab keeps is covered in admin-video-settings.test.tsx: the
  // fixture API does not serve everything that tab reads.
});
