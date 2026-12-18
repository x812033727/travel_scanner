import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderTopicHub, topicHubMetadata } from "./topic-hub-page";

/**
 * The topic hub is the page that ranks for a topic. Its rules: the label is the API's,
 * the lead falls back parent → section, an unknown topic is a 404, an unreachable
 * vocabulary is a page that says so and stays out of the index, and hreflang lists only
 * the languages with something under the topic.
 */

const mocks = vi.hoisted(() => ({
  list: vi.fn(), vocabulary: vi.fn(), series: vi.fn(),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
// `hubIsEmpty` stays the real rule for the older-API case below.
vi.mock("@/lib/guides.server", async (original) => ({
  ...await original<typeof import("@/lib/guides.server")>(),
  getGuideList: mocks.list, getGuideTopicList: mocks.vocabulary, getSeriesIndex: mocks.series,
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

const summary = {
  slug: "ai-term-quantization", kind: "life" as const, destination_id: null, destination_label: null,
  topics: [{ slug: "ai-terms", label: "AI 名詞解釋", section: "life" as const, parent: "ai" }],
  title: "量化（Quantization）是什麼", description: "用較少位元執行模型的取捨",
  published_at: "2026-09-10T00:00:00Z", valid_until: null, featured: false,
};
const topics = [
  { slug: "ai", label: "AI 工具", section: "life" as const, parent: null, description: "AI 的一切。", count: 5, counts: { "zh-TW": 5, en: 2 } },
  { slug: "ai-terms", label: "AI 名詞解釋", section: "life" as const, parent: "ai", description: null, count: 2, counts: { "zh-TW": 2 } },
  { slug: "ai-news", label: "AI 新聞與趨勢", section: "life" as const, parent: "ai", description: null, count: 0, counts: {} },
  { slug: "ai-chat", label: "對話助理", section: "life" as const, parent: "ai", description: null, count: 3, counts: { "zh-TW": 3 } },
];
const route = (over: Partial<Parameters<typeof renderTopicHub>[0]> = {}) =>
  ({ locale: "zh-TW" as const, section: "life" as const, topic: "ai-terms", ...over });

const glossary = {
  slug: "ai-terms", section: "life" as const, source: "catalogue" as const, topic: "ai-terms", entries: 81,
  hub: { kind: "life" as const, slug: "ai-terms-index", title: "AI 名詞總索引", description: "從這份總索引開始" },
};
const gemini = {
  slug: "gemini", section: "life" as const, source: "web-gemini" as const, topic: "ai-chat", entries: null,
  hub: { kind: "life" as const, slug: "gemini-guide", title: "Gemini 完整教學", description: "電腦、手機、CLI" },
};
const travelSeries = { ...glossary, slug: "packing", section: "travel" as const, topic: "ai-terms" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.vocabulary.mockResolvedValue({ topics, available: true });
  mocks.list.mockResolvedValue({ articles: [summary], next_cursor: null, available: true });
  mocks.series.mockResolvedValue([glossary, gemini, travelSeries]);
});

describe("the topic hub", () => {
  it("offers both orders as links, newest first by default, and reads a ?sort= view as reordered", async () => {
    render(await renderTopicHub(route()));
    const latest = screen.getByRole("link", { name: "最新優先" });
    expect(latest.getAttribute("aria-current")).toBe("page");
    expect(latest.getAttribute("href")).toBe("/life/topics/ai-terms");
    expect(screen.getByRole("link", { name: "精選優先" }).getAttribute("href")).toBe("/life/topics/ai-terms?sort=curated");
    await renderTopicHub(route({ sort: "curated" }));
    expect(mocks.list).toHaveBeenLastCalledWith("zh-TW", { section: "life", topic: "ai-terms", cursor: undefined, sort: "curated" }, 24);
    expect((await topicHubMetadata(route({ sort: "curated" }))).robots).toEqual({ index: false, follow: true });
  });

  it("titles itself with the topic, falls back to the parent's lead, and lists the articles", async () => {
    render(await renderTopicHub(route()));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("AI 名詞解釋");
    expect(screen.getByText("AI 的一切。")).toBeTruthy();
    // `topic.count` is 2 here and decides indexability below; the page never prints it.
    expect(screen.queryByText(/篇文章/)).toBeNull();
    expect(screen.getByRole("link", { name: "量化（Quantization）是什麼" }).getAttribute("href"))
      .toBe("/life/ai-term-quantization");
    expect(mocks.list).toHaveBeenCalledWith("zh-TW", { section: "life", topic: "ai-terms", cursor: undefined, sort: "latest" }, 24);
    expect(mocks.vocabulary).toHaveBeenCalledWith("zh-TW", "life");
  });

  it("offers the series this topic owns, and on a parent hub the ones its children own", async () => {
    render(await renderTopicHub(route()));
    // The sub-topic's own series, and not the one belonging to a sibling sub-topic.
    expect(screen.getByRole("link", { name: "AI 名詞總索引" }).getAttribute("href")).toBe("/life/ai-terms-index");
    expect(screen.queryByRole("link", { name: "Gemini 完整教學" })).toBeNull();
    // `entries` is 81 and is never printed: a series gains articles.
    expect(screen.queryByText(/81/)).toBeNull();
  });

  it("gathers its children's series on a parent hub, and never another section's", async () => {
    render(await renderTopicHub(route({ topic: "ai" })));
    expect(screen.getByRole("link", { name: "AI 名詞總索引" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Gemini 完整教學" })).toBeTruthy();
  });

  it("draws no series block for a topic that owns none", async () => {
    mocks.list.mockResolvedValue({ articles: [], next_cursor: null, available: true });
    render(await renderTopicHub(route({ topic: "ai-news" })));
    expect(screen.queryByTestId("series-row")).toBeNull();
  });

  it("lists a news topic by the day the news happened, one line each, with no order toggle", async () => {
    const newer = { ...summary, slug: "ai-news-siri-20260914", title: "Siri AI 隨 iOS 27 推出", news_date: "2026-09-14" };
    const evergreen = { ...summary, slug: "ai-news-sources-to-follow", title: "追新聞的來源", news_date: null };
    mocks.list.mockResolvedValue({ articles: [newer, evergreen], next_cursor: "c1", available: true });
    render(await renderTopicHub(route({ topic: "ai-news" })));
    expect(mocks.list).toHaveBeenCalledWith("zh-TW", { section: "life", topic: "ai-news", cursor: undefined, sort: "news" }, 24);
    const rows = within(screen.getByTestId("news-list")).getAllByRole("listitem");
    expect(rows[0].querySelector("time")?.getAttribute("dateTime")).toBe("2026-09-14");
    expect(within(rows[1]).getByRole("link", { name: "追新聞的來源" })).toBeTruthy();
    expect(rows[1].querySelector("time")).toBeNull();
    const browse = screen.getByText("依主題瀏覽");
    const filters = browse.closest("details");
    expect(browse.tagName).toBe("SUMMARY");
    expect(filters?.open).toBe(false);
    expect(filters?.contains(rows[0])).toBe(false);
    fireEvent.click(browse);
    expect(filters?.open).toBe(true);
    expect(within(screen.getByTestId("listing-toolbar")).getByRole("link", { name: "AI 名詞解釋" }).getAttribute("href"))
      .toBe("/life/topics/ai-terms");
    // One order only: no toggle, and `?sort=` does not change what is read.
    expect(screen.queryByRole("navigation", { name: "排序" })).toBeNull();
    expect(screen.getByRole("link", { name: "看更多" }).getAttribute("href")).toBe("/life/topics/ai-news?cursor=c1");
    await renderTopicHub(route({ topic: "ai-news", sort: "curated" }));
    expect(mocks.list).toHaveBeenLastCalledWith("zh-TW", expect.objectContaining({ topic: "ai-news", sort: "news" }), 24);
  });

  it("keeps cards and both orders on every other topic, and does not offer the news order there", async () => {
    render(await renderTopicHub(route()));
    expect(screen.queryByTestId("news-list")).toBeNull();
    expect(screen.getByRole("navigation", { name: "排序" })).toBeTruthy();
    await renderTopicHub(route({ sort: "news" }));
    expect(mocks.list).toHaveBeenLastCalledWith("zh-TW", expect.objectContaining({ topic: "ai-terms", sort: "latest" }), 24);
  });

  it.each([["ai-news", "ai-terms", "tech-news"], ["tech-news", "gadgets", "ai-news"]])(
    "pairs the %s wire with its illustrated guides without including them in the news order", async (channel, guides, other) => {
      const story = { ...summary, slug: "headline", title: "今日頭條", news_date: "2026-11-18" };
      const hero = { src: "/guides/how-it-works/cover.jpg", alt: "A diagram of the settings", width: 1600, height: 900, credit: null };
      const guide = { ...summary, slug: "how-it-works", title: "操作圖解", hero };
      const synthetic = { ...guide, slug: "placeholder", hero: { ...hero, src: "/guides/news-assets/cover.webp" } };
      mocks.vocabulary.mockResolvedValue({ available: true, topics: [
        { slug: channel, label: "目前頻道", count: 4 }, { slug: other, label: "另一個頻道", count: 3 },
      ] });
      mocks.list.mockImplementation(async (_locale, filters) => ({
        available: true, next_cursor: null, articles: filters.topic === guides
          ? [synthetic, { ...guide, slug: story.slug }, { ...guide, news_date: story.news_date }, guide] : [story],
      }));
      const { container } = render(await renderTopicHub(route({ topic: channel })));
      const feature = screen.getByRole("complementary", { name: "圖解指南" });
      expect(within(feature).getByRole("img", { name: hero.alt }).getAttribute("src")).toBe(hero.src);
      expect(within(feature).getByRole("link", { name: guide.title }).getAttribute("href")).toBe("/zh-TW/life/how-it-works");
      expect(within(screen.getByTestId("news-list")).getByRole("heading", { name: story.title, level: 2 })).toBeTruthy();
      expect(within(screen.getByTestId("news-list")).queryByText(guide.title)).toBeNull();
      expect(within(container.querySelector<HTMLElement>("main header")!).getByRole("link", { name: "另一個頻道" }).getAttribute("href"))
        .toBe(`/life/topics/${other}`);
      expect(container.querySelector("script[type='application/ld+json']")?.textContent).not.toContain(guide.title);
    },
  );

  it("keeps the archive compact and skips the extra guide read on subsequent pages", async () => {
    const article = { ...summary, news_date: "2026-11-18" };
    mocks.list.mockResolvedValue({ articles: [article], next_cursor: null, available: true });
    render(await renderTopicHub(route({ topic: "ai-news", cursor: "next" })));
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("complementary", { name: "圖解指南" })).toBeNull();
    expect(screen.queryByRole("heading", { name: article.title })).toBeNull();
    expect(screen.getByRole("link", { name: article.title })).toBeTruthy();
  });

  it("walks the breadcrumb home › section › parent › topic, and marks the topic chip current", async () => {
    render(await renderTopicHub(route()));
    const crumbs = screen.getByRole("navigation", { name: "頁面路徑" });
    const links = Array.from(crumbs.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([["首頁", "/"], ["生活分享", "/life"], ["AI 工具", "/ai"]]);
    expect(screen.getByRole("link", { name: /^AI 名詞解釋/ }).getAttribute("aria-current")).toBe("page");
  });

  it("answers 404 for a topic the vocabulary does not know", async () => {
    await expect(renderTopicHub(route({ topic: "recipes" }))).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(topicHubMetadata(route({ topic: "recipes" }))).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("says the topic is empty in this language rather than showing a bare heading", async () => {
    mocks.list.mockResolvedValue({ articles: [], next_cursor: null, available: true });
    render(await renderTopicHub(route({ topic: "ai-news" })));
    expect(screen.getByText("這裡還沒有已發布的內容。")).toBeTruthy();
    expect(screen.queryByText(/篇文章/)).toBeNull();
  });

  it("offers the next page at its own URL only when the API says there is one", async () => {
    mocks.list.mockResolvedValue({ articles: [summary], next_cursor: "abc123", available: true });
    render(await renderTopicHub(route()));
    expect(screen.getByRole("link", { name: "看更多" }).getAttribute("href")).toBe("/life/topics/ai-terms?cursor=abc123");
  });

  it("survives an unreachable vocabulary as a page that says so, never as a 404", async () => {
    mocks.vocabulary.mockResolvedValue({ topics: [], available: false });
    render(await renderTopicHub(route()));
    expect(mocks.notFound).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("ai-terms");
    expect(screen.getByText("暫時無法取得這個主題，請稍後再試。")).toBeTruthy();
  });
});

describe("what the topic hub tells search engines", () => {
  it("uses the displayed lead's own art for a channel share, falls back to dynamic topic OG card over synthetic art, and skips archive pages", async () => {
    const publishedTopic = { ...topics[2], count: 4, counts: { "zh-TW": 4, en: 1 } };
    const hero = { src: "/guides/lead/shot.webp", width: 1600, height: 900, alt: "The model settings", credit: null };
    const lead = { ...summary, news_date: "2026-11-18", hero };
    mocks.vocabulary.mockResolvedValue({ topics: [publishedTopic], available: true });
    mocks.list.mockResolvedValue({ articles: [lead], next_cursor: null });
    const channel = route({ topic: "ai-news" });
    const metadata = await topicHubMetadata(channel);
    expect(metadata.openGraph).toMatchObject({ title: metadata.title, images: [{ url: hero.src, alt: hero.alt }], alternateLocale: [] });
    expect(metadata.twitter?.images).toEqual(metadata.openGraph?.images);
    expect((await topicHubMetadata({ ...channel, cursor: "next" })).openGraph).toBeUndefined();
    mocks.list.mockResolvedValue({ articles: [{ ...lead, hero: { ...hero, src: "/guides/news-assets/hero.webp" } }] });
    const fallback = await topicHubMetadata(channel);
    expect(fallback.openGraph?.images).toEqual([
      { url: "/og/zh-TW/topics/life/ai-news/card.png", width: 1200, height: 630, alt: fallback.title },
    ]);
  });

  it("is indexable in zh-TW for life topics and marks non-primary locales and crypto noindex without hreflang", async () => {
    const metadata = await topicHubMetadata(route({ topic: "ai" }));
    expect(metadata.title).toBe("AI 工具：文章與攻略 | Mokaair");
    expect(metadata.description).toBe("AI 的一切。");
    expect(metadata.robots).toBeUndefined();
    expect(metadata.alternates?.canonical).toBe("http://localhost:3000/zh-TW/ai");
    expect(metadata.alternates?.languages).toEqual({
      "zh-TW": "http://localhost:3000/zh-TW/ai",
    });

    const secondary = await topicHubMetadata(route({ locale: "en", topic: "ai" }));
    expect(secondary.robots).toEqual({ index: false, follow: true });
    expect(secondary.alternates?.languages).toBeUndefined();

    mocks.vocabulary.mockResolvedValueOnce({ topics: [{ slug: "crypto", label: "加密貨幣", section: "life", count: 5, counts: { "zh-TW": 5 } }], available: true });
    const cryptoHub = await topicHubMetadata(route({ topic: "crypto" }));
    expect(cryptoHub.robots).toEqual({ index: false, follow: true });
    expect(cryptoHub.alternates?.languages).toBeUndefined();
  });

  it("describes a topic without a lead from the catalogue and lists no x-default without English", async () => {
    const metadata = await topicHubMetadata(route());
    expect(metadata.description).toBe("Mokaair 歸在「AI 名詞解釋」主題下的所有文章與攻略，依最新發布排序，每篇都附資料來源。");
    expect(metadata.alternates?.languages).toEqual({ "zh-TW": "http://localhost:3000/zh-TW/life/topics/ai-terms" });
  });

  it.each([
    ["ai-news", "AI 新聞與趨勢", "模型發布、工具更新與價格變動", "AI 模型發布"],
    ["tech-news", "科技新聞", "產品更新、資安與產業政策", "平台與電信服務"],
    ["crypto", "加密貨幣與區塊鏈", "監管、技術與產業動態", "區塊鏈技術"],
  ])("describes the %s beat in search and on the page when the catalogue supplies no lead", async (slug, label, title, excerpt) => {
    mocks.vocabulary.mockResolvedValue({ topics: [{ slug, label, section: "life", count: 2 }], available: true });
    const metadata = await topicHubMetadata(route({ topic: slug }));
    expect(metadata.title).toBe(`${label}｜${title}｜Mokaair`);
    expect(metadata.description).toContain(excerpt);
    render(await renderTopicHub(route({ topic: slug })));
    expect(screen.getByText(metadata.description!)).toBeTruthy();
  });

  it("uses the editor's localized news lead for both the search description and the introduction", async () => {
    const description = "本月的 AI 產品動態與定價異動。";
    mocks.vocabulary.mockResolvedValue({
      topics: [{ slug: "ai-news", label: "AI 新聞", section: "life", description, count: 2 }], available: true,
    });
    const news = route({ topic: "ai-news" });
    expect((await topicHubMetadata(news)).description).toBe(description);
    render(await renderTopicHub(news));
    expect(screen.getByText(description)).toBeTruthy();
  });

  it("keeps a topic with nothing published in this language out of the index, but followed, while advertising its news Atom feed", async () => {
    const metadata = await topicHubMetadata(route({ topic: "ai-news" }));
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.alternates?.languages).toBeUndefined();
    expect(metadata.alternates?.types?.["application/atom+xml"]).toEqual([
      { url: "http://localhost:3000/zh-TW/life/topics/ai-news/feed.xml", title: expect.any(String) },
    ]);
    const nonNews = await topicHubMetadata(route({ topic: "ai-terms" }));
    expect(nonNews.alternates?.types).toBeUndefined();
  });

  it("offers an RSS feed link on news topic hubs and omits it on non-news hubs", async () => {
    render(await renderTopicHub(route({ topic: "ai-news" })));
    expect(screen.getByRole("link", { name: /RSS 訂閱/ }).getAttribute("href"))
      .toBe("/zh-TW/life/topics/ai-news/feed.xml");
  });

  it("keeps a paged view out of the index", async () => {
    const metadata = await topicHubMetadata(route({ cursor: "abc" }));
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(mocks.list).toHaveBeenCalledWith("zh-TW", { section: "life", topic: "ai-terms", cursor: "abc", sort: "latest" }, 24);
  });

  it("keeps an unreachable vocabulary out of the index rather than claiming the topic is gone", async () => {
    mocks.vocabulary.mockResolvedValue({ topics: [], available: false });
    const metadata = await topicHubMetadata(route());
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.title).toBe("ai-terms：文章與攻略 | Mokaair");
  });

  it("falls back to the listing's own emptiness when an older API sends no counts", async () => {
    mocks.vocabulary.mockResolvedValue({ topics: [{ slug: "ai-terms", label: "AI 名詞解釋", section: "life" }], available: true });
    expect((await topicHubMetadata(route())).robots).toBeUndefined();
    mocks.list.mockResolvedValue({ articles: [], next_cursor: null, available: true });
    expect((await topicHubMetadata(route())).robots).toEqual({ index: false, follow: true });
    // A failed listing read is not an empty topic.
    mocks.list.mockResolvedValue({ articles: [], next_cursor: null, available: false });
    expect((await topicHubMetadata(route())).robots).toBeUndefined();
  });

  it("reads the vocabulary and the listing once for the metadata and the body together", async () => {
    await topicHubMetadata(route());
    render(await renderTopicHub(route()));
    expect(mocks.list.mock.calls).toEqual([
      ["zh-TW", { section: "life", topic: "ai-terms", cursor: undefined, sort: "latest" }, 24],
      ["zh-TW", { section: "life", topic: "ai-terms", cursor: undefined, sort: "latest" }, 24],
    ]);
  });
});
