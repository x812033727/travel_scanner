import { expect, test as base, type Page, type Request } from "@playwright/test";
import messages from "../messages/zh-TW/admin.json" with { type: "json" };
import scripts from "../lib/video-scripts-messages/zh-TW.json" with { type: "json" };
import pools from "../lib/video-pools-messages/zh-TW.json" with { type: "json" };
import { pretendSignedIn } from "./session";

// Read through the real same-origin BFF to tools/e2e-runtime-api.mjs. Nothing in this spec
// supplies API or media responses, uploads, or changes a setting. The Shorts tab went on
// 2026-12-24: a Short is found under the catalog's Shorts shelf and opens on the video page.
const t = messages.videoShorts;
const reviews = messages.videoReviews;
const states = ["making", "needs_you", "library", "slotted", "scheduled", "published", "missed", "dropped"] as const;
const title = (state: typeof states[number]) => `Synthetic Shorts ${state}`;
const test = base.extend<{ runtimeGuard: void }>({
  runtimeGuard: [async ({ page, baseURL }, use, info) => {
    expect(baseURL, "A local runtime fixture URL is required").toBeTruthy();
    const origin = new URL(baseURL!).origin;
    // pretendSignedIn's owner cookie is deliberately restricted to this host.
    expect(new URL(origin).hostname).toBe("127.0.0.1");
    const errors: string[] = [], failedResponses: string[] = [], external: string[] = [], writes: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    page.on("response", (response) => {
      if (new URL(response.url()).origin === origin && response.status() >= 400) {
        failedResponses.push(`${response.status()} ${new URL(response.url()).pathname}`);
      }
    });
    await page.context().route("**/*", (route) => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) {
        external.push(url.origin + url.pathname);
        return route.abort("blockedbyclient");
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) {
        writes.push(`${request.method()} ${url.pathname}`);
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
    await pretendSignedIn(page);
    // Fix dates without stopping React's timers, media loading or polling.
    await page.clock.setFixedTime(new Date("2026-10-05T03:00:00Z"));
    await use();
    await expect.poll(() => page.locator("html").evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath("synthetic-shorts.png"), fullPage: true });
    await info.attach("runtime-traffic", { body: JSON.stringify({ errors, failedResponses, external, writes }, null, 2), contentType: "application/json" });
    expect(failedResponses, "All first-party reads must succeed").toEqual([]);
    expect(errors, "No browser or console errors").toEqual([]);
    expect(external, "Synthetic fixture must not contact other origins").toEqual([]);
    expect(writes, "Reading Shorts must not write").toEqual([]);
  }, { auto: true }],
});
test.use({ timezoneId: "Asia/Taipei", serviceWorkers: "block", trace: "retain-on-failure" });

const TAB_LABELS = [reviews.tabReviews, scripts.tab, pools.tab, reviews.tabSettings];

/** The page's tabs as the viewport shows them: a tab list, or a select on a phone. */
async function tabLabels(page: Page) {
  if (page.viewportSize()!.width < 768) {
    return page.getByRole("combobox", { name: reviews.tabsLabel, exact: true }).locator("option").allTextContents();
  }
  return page.getByRole("tablist", { name: reviews.tabsLabel, exact: true }).getByRole("tab").allTextContents();
}

async function onVideosTab(page: Page) {
  if (page.viewportSize()!.width < 768) {
    await expect(page.getByRole("combobox", { name: reviews.tabsLabel, exact: true })).toHaveValue("reviews");
  } else {
    await expect(page.getByRole("tablist", { name: reviews.tabsLabel, exact: true }).getByRole("tab", { name: reviews.tabReviews, exact: true })).toHaveAttribute("aria-selected", "true");
  }
  await expect(page.getByRole("region", { name: reviews.browserTitle, exact: true })).toBeVisible();
}

async function openShortsShelf(page: Page) {
  const shelf = page.getByRole("group", { name: reviews.shelfFilter, exact: true });
  const pill = shelf.getByRole("button", { name: new RegExp(`^${reviews.shelves.shorts}\\s*${states.length}$`) });
  await expect(pill).toBeEnabled();
  const listed = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/travel/admin/videos/browse" && url.searchParams.get("shelf") === "shorts" && response.ok();
  });
  await pill.click();
  await listed;
  await expect(pill).toHaveAttribute("aria-pressed", "true");
  return page.getByRole("table", { name: reviews.browserTitle, exact: true });
}

async function openProject(page: Page, state: typeof states[number]) {
  const slug = `synthetic-shorts-${state.replaceAll("_", "-")}`;
  const requests = new Set<Request>();
  const started = (request: Request) => {
    // Only a request made after the URL selected this video can prove the page's own data arrived.
    if (new URL(request.url()).pathname === `/api/travel/admin/videos/${slug}` && new URL(page.url()).searchParams.get("video") === slug) requests.add(request);
  };
  page.on("request", started);
  try {
    const loaded = page.waitForResponse((response) => requests.has(response.request()));
    await page.getByRole("button", { name: title(state), exact: true }).click();
    const response = await loaded;
    expect(response.ok()).toBe(true);
    expect(await response.finished()).toBeNull();
    await expect(page.getByRole("heading", { name: title(state), exact: true })).toBeVisible();
  } finally {
    page.off("request", started);
  }
}

for (const retired of ["drama", "shorts", "plans"]) {
  test(`a bookmark of the retired ${retired} tab opens the videos, and four tabs remain`, async ({ page }) => {
    await page.goto(`/zh-TW/admin/videos?tab=${retired}`);
    await onVideosTab(page);
    expect(await tabLabels(page)).toEqual(TAB_LABELS);
  });
}

test("the scripts tab lists what the worker read from Google Drive, and opens a script", async ({ page }) => {
  await page.goto("/zh-TW/admin/videos?tab=scripts");
  const card = page.getByTestId("script-episode");
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("heading", { name: "synthetic-script-a01", exact: true })).toBeVisible();
  await expect(page.getByTestId("script-drive-sync")).toContainText("Google Drive");
  await expect(card.getByText(scripts.site.missing, { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: scripts.folder, exact: true })).toHaveAttribute("href", "https://drive.google.com/drive/folders/synthetic-folder-id");
  await card.getByText(scripts.read, { exact: true }).click();
  await expect(card.getByRole("tabpanel")).toContainText("A line of the finished script.");
  // The series is in the address, so the view survives a reload.
  await page.getByRole("group", { name: scripts.seriesLabel, exact: true }).getByRole("button", { name: /^Synthetic Series/ }).click();
  await expect(page).toHaveURL(/drive_series=Synthetic(\+|%20)Series/);
  await page.reload();
  await expect(page.getByTestId("script-episode")).toHaveCount(1);
});

test("the catalog lists the Shorts under their own shelf and nowhere else", async ({ page }) => {
  await page.goto("/zh-TW/admin/videos");
  await onVideosTab(page);
  // Unfiltered, the catalog is the long videos: the fixture has none, and no Short is mixed in.
  await expect(page.getByText(title("library"), { exact: true })).toHaveCount(0);
  const table = await openShortsShelf(page);
  await expect(table.locator("tbody tr")).toHaveCount(states.length);
  for (const state of states) {
    const row = table.getByRole("row").filter({ hasText: title(state) });
    await expect(row.getByText(reviews.shelves.shorts, { exact: true })).toBeVisible();
  }
  // The shelf is in the URL, so the view survives a reload.
  expect(new URL(page.url()).searchParams.get("shelf")).toBe("shorts");
  await page.reload();
  await expect(page.getByRole("table", { name: reviews.browserTitle, exact: true }).locator("tbody tr")).toHaveCount(states.length);
});

test("a Short opens on the video page with its state and a real portrait player", async ({ page }) => {
  await page.goto("/zh-TW/admin/videos?shelf=shorts");
  await onVideosTab(page);
  await expect(page.getByRole("table", { name: reviews.browserTitle, exact: true }).locator("tbody tr")).toHaveCount(states.length);
  await openProject(page, "library");
  const heading = page.getByRole("heading", { name: title("library"), exact: true });
  const header = heading.locator("..").locator("..");
  await expect(header.getByText(t.states.library, { exact: true })).toHaveCount(1);
  await expect(header.getByText(reviews.publishStates.deciding, { exact: true })).toHaveCount(0);
  const history = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: reviews.history }) });
  await expect(history).toHaveCount(1);
  if (!(await history.evaluate((node: HTMLDetailsElement) => node.open))) await history.locator("summary").click();
  const video = page.locator(`video[aria-label="${t.player.title}"]`);
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState >= 1 && node.videoWidth > 0)).toBe(true);
  expect(await video.evaluate((node: HTMLVideoElement) => node.videoWidth / node.videoHeight)).toBeCloseTo(9 / 16, 2);
  const frame = page.getByTestId("shorts-frame");
  await expect(frame).toBeVisible();
  const size = (await frame.boundingBox())!;
  expect(size.width / size.height).toBeCloseTo(9 / 16, 2);
  expect(size.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  const source = new URL((await video.getAttribute("src"))!, page.url());
  expect(source.origin).toBe(new URL(page.url()).origin);
  expect(source.pathname).toMatch(/^\/api\/admin-video-files\/synthetic-shorts-library\/[a-f0-9]{64}$/);
  const range = await page.request.get(source.href, { headers: { Range: "bytes=0-15" } });
  expect(range.status()).toBe(206);
  expect(range.headers()["content-range"]).toMatch(/^bytes 0-15\/\d+$/);
  expect((await range.body()).length).toBe(16);

  // Back returns to the Shorts shelf, not to the unfiltered catalog.
  await page.getByRole("button", { name: reviews.back, exact: true }).click();
  await expect(page.getByRole("table", { name: reviews.browserTitle, exact: true }).locator("tbody tr")).toHaveCount(states.length);
  await openProject(page, "published");
  const published = page.getByRole("heading", { name: title("published"), exact: true }).locator("..").locator("..");
  await expect(published.getByText(t.states.published, { exact: true })).toHaveCount(1);
  await expect(published.getByText(reviews.publishStates.published, { exact: true })).toHaveCount(0);
});
