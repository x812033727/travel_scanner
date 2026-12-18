import { cleanup, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { guideArticleMetadata, renderGuideArticle } from "./article-page";
import type { LearningEntry } from "@/lib/codex-learning";

const mocks = vi.hoisted(() => ({
  article: vi.fn(), series: vi.fn(),
  list: vi.fn<(locale: string, filters: Record<string, string>, limit: number) => Promise<{ articles: Record<string, unknown>[]; next_cursor: null }>>(
    async () => ({ articles: [], next_cursor: null }),
  ),
  topics: vi.fn(async (): Promise<Record<string, unknown>[]> => []),
  trending: vi.fn<(locale: string, filters?: Record<string, string>, limit?: number) => Promise<{ articles: Record<string, unknown>[]; next_cursor: null; available: boolean }>>(
    async () => ({ articles: [], next_cursor: null, available: true }),
  ),
  permanentRedirect: vi.fn((url: string) => { throw new Error(`NEXT_REDIRECT ${url}`); }),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(), permanentRedirect: mocks.permanentRedirect,
}));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/lib/adsense.server", () => ({ getAdsenseSlot: async () => ({ enabled: false }) }));
vi.mock("@/lib/guides.server", () => ({
  getGuideArticle: mocks.article, getGuideSeries: mocks.series,
  getGuideList: mocks.list,
  getGuideTopics: mocks.topics,
  getTrendingGuides: mocks.trending,
}));
vi.mock("@/components/codex-learning/hub", () => ({ LearningHub: ({ entries, available }: { entries: LearningEntry[]; available: boolean }) =>
  <section aria-label="Learning directory" data-available={available}>
    {entries.filter(entry => entry.published).map(entry => <a key={entry.slug} href={`/life/${entry.slug}`}>{entry.title}</a>)}
  </section>,
}));

const reference = { kind: "life", slug: "codex-learning-hub", title: "Codex hub" };
const current = { kind: "life", slug: "codex-agents-md", title: "Project rules", description: "Rules",
  number: 20, group: "D", level: "beginner", platforms: ["cli"], aliases: ["AGENTS.md"], minutes: 12, operation_minutes: 20 };
const document = {
  title: "Codex hub", description: "Find a lesson", version: 1,
  published_at: "2026-09-14T00:00:00Z", modified_at: "2026-09-14T00:00:00Z", sources: [],
  blocks: [1, 2, 3].map(number => ({ type: "heading", level: 2, text: `Step ${number}` })),
};
const state = { ...reference, locale: "en", status: "published", destination_id: null,
  destination_label: null, topics: [], published_locales: ["en", "ja"], expired: false, document,
  series: { slug: "codex", hub: reference, current: null, previous: null, next: null, prerequisites: [], related: [] }, article_links: [] };

beforeEach(() => { vi.clearAllMocks(); mocks.headers.mockResolvedValue(new Headers()); mocks.article.mockResolvedValue(state); mocks.series.mockResolvedValue({
  slug: "codex", locale: "en", hub: reference, groups: [], paths: [], entries: [current],
}); });

describe("a capitalised slug", () => {
  it("is sent to the canonical lowercase address for good, before anything is fetched", async () => {
    const route = { locale: "en" as const, kind: "howto" as const, slug: "Narita-To-Tokyo" };
    await expect(renderGuideArticle(route)).rejects.toThrow("NEXT_REDIRECT /en/guides/howto/narita-to-tokyo");
    await expect(guideArticleMetadata(route)).rejects.toThrow("NEXT_REDIRECT /en/guides/howto/narita-to-tokyo");
    expect(mocks.permanentRedirect).toHaveBeenCalledTimes(2);
    expect(mocks.article).not.toHaveBeenCalled();
    // A lifestyle slug lands under /life, and a lowercase slug is left alone.
    await expect(renderGuideArticle({ locale: "zh-TW", kind: "life", slug: "AI-Notes" })).rejects.toThrow("/zh-TW/life/ai-notes");
    mocks.permanentRedirect.mockClear();
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: "codex-learning-hub" }));
    expect(mocks.permanentRedirect).not.toHaveBeenCalled();
  });

  it("keeps the query string, so a campaign-tagged link does not lose its tags", async () => {
    const query = "?utm_source=youtube&utm_medium=video&utm_campaign=ai-notes";
    mocks.headers.mockResolvedValue(new Headers({ "x-travel-pathname": `/zh-TW/life/AI-Notes${query}` }));
    const route = { locale: "zh-TW" as const, kind: "life" as const, slug: "AI-Notes" };
    await expect(renderGuideArticle(route)).rejects.toThrow(`NEXT_REDIRECT /zh-TW/life/ai-notes${query}`);
    await expect(guideArticleMetadata(route)).rejects.toThrow(`NEXT_REDIRECT /zh-TW/life/ai-notes${query}`);
  });
});

describe("Codex articles on the shared page", () => {
  it("renders the Codex directory and CollectionPage from current locale publication", async () => {
    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(mocks.series).toHaveBeenCalledWith("codex", "en");
    expect(screen.getByRole("link", { name: "Project rules" }).getAttribute("href")).toBe("/life/codex-agents-md");
    const json = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    const collection = json.find(item => item["@type"] === "CollectionPage");
    expect(collection.mainEntity.itemListElement).toEqual([{ "@type": "ListItem", position: 1, name: "Project rules", url: expect.stringContaining("/en/life/codex-agents-md") }]);
  });
  it("keeps the directory visible but links and ItemList absent when publication lookup fails", async () => {
    mocks.article.mockResolvedValue({ ...state, series: null });
    mocks.series.mockResolvedValue(null);
    const { container } = render(await renderGuideArticle({ locale: "ja", kind: "life", slug: reference.slug }));
    expect(screen.getByRole("region", { name: "Learning directory" }).getAttribute("data-available")).toBe("false");
    expect(screen.queryByRole("link", { name: "Project rules" })).toBeNull();
    expect(container.querySelector('script[type="application/ld+json"]')?.textContent).not.toContain("ItemList");
  });
  it("shows shared chapter navigation and separate practice time on a lesson", async () => {
    mocks.article.mockResolvedValue({ ...state, slug: current.slug, document: { ...document, title: current.title }, series: { ...state.series, current } });
    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug: current.slug }));
    expect(mocks.series).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Practice 20 min");
    expect(container.querySelector("details.lg\\:hidden")).not.toBeNull();
    expect(container.querySelector("aside nav.sticky")).not.toBeNull();
    expect(container.querySelectorAll('a[href="/en/life/codex-learning-hub"]').length).toBeGreaterThanOrEqual(2);
    const graphs = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    const lessonGraph = graphs.find(item => item["@type"] === "Article");
    expect(lessonGraph.isPartOf).toEqual({
      "@type": "CreativeWorkSeries",
      name: "Codex hub",
      url: expect.stringContaining("/en/life/codex-learning-hub"),
    });
  });
  it("does not fetch a series when the hub translation is unpublished", async () => {
    mocks.article.mockResolvedValue({ ...state, status: "unpublished", document: null });
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(mocks.series).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Learning directory" })).toBeNull();
  });
});

describe("further reading", () => {
  it("keeps the chapter navigation beside a news story and moves trending links after it", async () => {
    const slug = "ai-news-field-notes";
    mocks.article.mockResolvedValue({
      ...state, slug, series: null, news_date: "2026-11-17",
      document: { ...document, title: "Field notes" },
    });
    mocks.trending.mockResolvedValueOnce({
      articles: [{ kind: "life", slug: "another-story", title: "Another story", topics: [] }],
      next_cursor: null, available: true,
    });
    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug }));
    const story = container.querySelector("article[data-news-reading]")!;
    expect(story.querySelector(":scope > header h1")?.textContent).toBe("Field notes");
    expect(story.querySelector(":scope > aside nav")).not.toBeNull();
    const trending = screen.getByRole("link", { name: "Another story" });
    expect(story.compareDocumentPosition(trending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(story.contains(trending)).toBe(false);
  });

  const ref = (slug: string, title: string, kind: "life" | "howto" = "life") =>
    ({ kind, slug, title, description: `${title} 的描述` });

  it("shows the API's ranked list, minus what the series navigation already lists, then who cites the article", async () => {
    mocks.article.mockResolvedValue({
      ...state,
      series: { ...state.series, related: [ref("already", "已列")] },
      related: [ref("already", "已列"), ref("next", "接著讀"), ref("guide", "旅遊攻略", "howto")],
      backlinks: [ref("citing", "引用者")],
    });
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    const grid = screen.getByRole("region", { name: "同主題延伸閱讀" });
    expect(within(grid).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringContaining("接著讀"), expect.stringContaining("旅遊攻略"),
    ]);
    expect(within(grid).queryByRole("link", { name: "已列" })).toBeNull();
    expect(within(grid).getByRole("link", { name: "旅遊攻略" }).getAttribute("href")).toBe("/guides/howto/guide");
    expect(screen.getByRole("region", { name: "引用本文的文章" }).textContent).toContain("引用者");
    const order = [screen.getByTestId("related-grid"), screen.getByTestId("backlinks")];
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("ends an article that names no destination without travel cards or city chips", async () => {
    // What an AI, tech or finance article looks like: topical related reading, no destination.
    // The site's newest travel guides used to follow every one of them, whatever it was about.
    mocks.list.mockResolvedValue({ articles: [{ ...ref("okinawa-lodging-tax-2027", "沖繩住宿稅", "howto"), kind: "intel", destination_label: null, hero: null, topics: [] }], next_cursor: null });
    mocks.article.mockResolvedValue({ ...state, related: [ref("next", "接著讀")] });
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(screen.getByTestId("related-grid")).toBeTruthy();
    expect(screen.queryByTestId("travel-crosslinks")).toBeNull();
    expect(screen.queryByText("沖繩住宿稅")).toBeNull();
    expect(mocks.list).not.toHaveBeenCalledWith("en", { section: "travel" }, expect.anything());
  });

  it("hands an article that names a destination over to that destination's travel guides, after its own lists", async () => {
    mocks.list.mockImplementation(async (_locale, filters) => ({
      articles: filters.destination === "tokyo"
        ? [{ ...ref("tokyo-transit-passes", "東京交通票券", "howto"), destination_label: "Tokyo", hero: null, topics: [] }]
        : [],
      next_cursor: null,
    }));
    mocks.article.mockResolvedValue({
      ...state, destination_id: "tokyo", related: [ref("next", "接著讀")], backlinks: [ref("citing", "引用者")],
    });
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(mocks.list).toHaveBeenCalledWith("en", { section: "travel", destination: "tokyo" }, 3);
    const handover = screen.getByTestId("travel-crosslinks");
    expect(within(handover).getByRole("link", { name: "東京交通票券" }).getAttribute("href")).toBe("/guides/howto/tokyo-transit-passes");
    // The chips are that country's cities, not one city of every country.
    const chips = within(handover).getAllByRole("link").map((link) => link.getAttribute("href")).filter((href) => href?.startsWith("/destinations/"));
    expect(chips).toContain("/destinations/tokyo");
    expect(chips).not.toContain("/destinations/seoul");
    const order = [screen.getByTestId("related-grid"), screen.getByTestId("backlinks"), handover];
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("draws neither section for an article the API sent without them", async () => {
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(screen.queryByTestId("related-grid")).toBeNull();
    expect(screen.queryByTestId("backlinks")).toBeNull();
  });

  it("falls back to same-topic then same-section lifestyle articles when a standalone life article has no API related list", async () => {
    mocks.article.mockResolvedValue({
      ...state,
      slug: "ai-tools-2026-overview",
      series: null,
      topics: [{ slug: "ai", label: "AI" }],
      related: [],
    });
    mocks.list.mockImplementation(async (_locale, filters) => {
      if (filters.section === "life" && filters.topic === "ai") {
        return {
          articles: [
            { ...ref("ai-tools-2026-overview", "Self article"), topics: [{ slug: "ai", label: "AI" }] },
            { ...ref("claude-code-mcp-guide", "Claude Code MCP 指南"), topics: [{ slug: "ai", label: "AI" }] },
          ],
          next_cursor: null,
        };
      }
      if (filters.section === "life" && !filters.topic) {
        return {
          articles: [
            { ...ref("claude-code-mcp-guide", "Claude Code MCP 指南"), topics: [{ slug: "ai", label: "AI" }] },
            { ...ref("etf-dca-checklist", "ETF 定期定額檢查清單"), topics: [{ slug: "finance", label: "理財" }] },
            { ...ref("tokyo-rail-pass", "東京交通票券", "howto"), topics: [{ slug: "transport", label: "交通" }] },
          ],
          next_cursor: null,
        };
      }
      return { articles: [], next_cursor: null };
    });

    render(await renderGuideArticle({ locale: "en", kind: "life", slug: "ai-tools-2026-overview" }));
    expect(mocks.list).toHaveBeenCalledWith("en", { section: "life", kind: "life", topic: "ai" }, 4);
    expect(mocks.list).toHaveBeenCalledWith("en", { section: "life", kind: "life" }, 4);
    const grid = screen.getByRole("region", { name: "同主題延伸閱讀" });
    expect(within(grid).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Claude Code MCP 指南",
      "ETF 定期定額檢查清單",
    ]);
    expect(within(grid).queryByText("Self article")).toBeNull();
    expect(within(grid).queryByText("東京交通票券")).toBeNull();
    expect(screen.queryByTestId("travel-crosslinks")).toBeNull();
  });

  it("hands the definition-card words to the body, so a term link can show its target's description", async () => {
    mocks.article.mockResolvedValue({
      ...state,
      document: { ...document, blocks: [{ type: "rich_paragraph", inlines: [{ type: "article", kind: "life", slug: "term", text: "the term" }] }] },
      article_links: [ref("term", "Term")],
    });
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(screen.getByRole("link", { name: "the term" }).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("breadcrumb, summary, FAQ and glossary markup", () => {
  it("shows a breadcrumb on every article, through the topic's parent hub when the vocabulary knows it", async () => {
    mocks.topics.mockResolvedValue([
      { slug: "ai", label: "AI", section: "life", parent: null },
      { slug: "ai-terms", label: "AI 名詞解釋", section: "life", parent: "ai" },
    ]);
    mocks.article.mockResolvedValue({ ...state, series: null, topics: [{ slug: "ai-terms", label: "AI 名詞解釋", parent: "ai" }] });
    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    const nav = screen.getByRole("navigation", { name: "頁面路徑" });
    expect(within(nav).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/life", "/ai", "/life/topics/ai-terms",
    ]);
    expect(mocks.topics).toHaveBeenCalledWith("en", "life");
    const json = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    const crumbs = json.find(item => item["@type"] === "BreadcrumbList");
    expect(crumbs.itemListElement.map((item: { name: string }) => item.name)).toEqual(["首頁", "生活分享", "AI", "AI 名詞解釋", "Codex hub"]);
  });

  it("keeps the topic crumb when the vocabulary is unavailable, and skips it for an article without topics", async () => {
    mocks.article.mockResolvedValue({ ...state, series: null, topics: [{ slug: "ai", label: "AI" }] });
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(within(screen.getByRole("navigation", { name: "頁面路徑" })).getAllByRole("link").map((link) => link.getAttribute("href")))
      .toEqual(["/life", "/ai"]);
    cleanup();
    mocks.article.mockResolvedValue({ ...state, series: null, topics: [] });
    render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    expect(within(screen.getByRole("navigation", { name: "頁面路徑" })).getAllByRole("link").map((link) => link.getAttribute("href")))
      .toEqual(["/life"]);
  });

  it("emits the abstract, the FAQ and the glossary entry exactly when the page shows them", async () => {
    mocks.article.mockResolvedValue({
      ...state,
      series: null,
      document: { ...document, blocks: [
        { type: "summary", items: ["先讀這句。", "再讀那句。"] },
        ...document.blocks,
        { type: "faq", items: [{ question: "要多久？", answer: "十分鐘。" }, { question: "要錢嗎？", answer: "不用。" }] },
      ] },
      aliases: ["ML"],
      term_set: { kind: "life", slug: "ai-terms-index", title: "AI 名詞總索引", description: "全部名詞" },
    });
    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    const json = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    // The fixture is the Codex hub, so its graph is a CollectionPage; the fields are the same.
    const article = json.find(item => item["@type"] === "CollectionPage" || item["@type"] === "Article");
    expect(article.abstract).toBe("先讀這句。 再讀那句。");
    expect(article.speakable.cssSelector).toEqual(["#article-summary"]);
    expect(container.querySelector("#article-summary")).not.toBeNull();
    const faq = json.find(item => item["@type"] === "FAQPage");
    expect(faq.mainEntity.map((item: { name: string }) => item.name)).toEqual(["要多久？", "要錢嗎？"]);
    expect(container.querySelectorAll("#article-faq details")).toHaveLength(2);
    const term = json.find(item => item["@type"] === "DefinedTerm");
    expect(term.name).toBe(document.title);
    expect(term.alternateName).toEqual(["ML"]);
    expect(term.inDefinedTermSet.url).toContain("/en/life/ai-terms-index");
    cleanup();
    mocks.article.mockResolvedValue({ ...state, series: null });
    const plain = render(await renderGuideArticle({ locale: "en", kind: "life", slug: reference.slug }));
    const graphs = [...plain.container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    expect(graphs.map(item => item["@type"])).not.toEqual(expect.arrayContaining(["FAQPage", "DefinedTerm"]));
    expect(graphs.find(item => item["@type"] === "CollectionPage" || item["@type"] === "Article")).not.toHaveProperty("abstract");
  });

  it("emits NewsArticle JSON-LD and renders news_date when the article is a dated news item", async () => {
    mocks.article.mockResolvedValue({
      ...state,
      slug: "claude-code-news-2026-11-12",
      series: null,
      news_date: "2026-11-12",
      topics: [{ slug: "ai-news", label: "AI 新聞" }],
    });
    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug: "claude-code-news-2026-11-12" }));
    const graphs = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    expect(graphs.find(item => item["@type"] === "NewsArticle")).toBeTruthy();
    expect(container.querySelector('time[datetime="2026-11-12"]')?.textContent).toBe("2026-11-12");
    expect(container.querySelector("details.lg\\:hidden")).not.toBeNull();
    expect(container.querySelector("aside nav.sticky")).not.toBeNull();
  });

  it("omits synthetic news-assets placeholder artwork from OpenGraph, Twitter and NewsArticle JSON-LD", async () => {
    const syntheticHero = {
      src: "/guides/news-assets/deadbeef1234567890abcdef-hero.webp",
      alt: "Placeholder",
      width: 1600,
      height: 900,
      credit: { author: "Mokaair", license: "Original editorial artwork", source_url: null },
    };
    mocks.article.mockResolvedValue({
      ...state,
      slug: "claude-code-news-2026-11-12",
      series: null,
      news_date: "2026-11-12",
      topics: [{ slug: "ai-news", label: "AI 新聞" }],
      document: { ...document, hero: syntheticHero },
    });
    const meta = await guideArticleMetadata({ locale: "en", kind: "life", slug: "claude-code-news-2026-11-12" });
    const dynamicCard = "/og/en/life/claude-code-news-2026-11-12/card.png";
    expect(meta.openGraph).toMatchObject({
      type: "article", url: meta.alternates?.canonical, title: document.title, description: document.description,
      publishedTime: document.published_at, section: "AI 新聞", tags: ["AI 新聞"], locale: "en_US", alternateLocale: [],
      images: [{ url: dynamicCard, width: 1200, height: 630, alt: document.title }],
    });
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image", title: document.title, description: document.description,
      images: [{ url: dynamicCard, width: 1200, height: 630, alt: document.title }],
    });

    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug: "claude-code-news-2026-11-12" }));
    const graphs = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    const newsGraph = graphs.find(item => item["@type"] === "NewsArticle");
    expect(newsGraph.articleSection).toBe("AI 新聞");
    expect(newsGraph.image).toMatchObject({ "@type": "ImageObject", width: 1200, height: 630 });
    expect(new URL(newsGraph.image.url).pathname).toBe(dynamicCard);
    expect(container.querySelector("img")).toBeNull();
  });

  it.each(["2026-11-17", null])("offers the original body figure only for dated news (news_date=%s)", async (newsDate) => {
    const route = { locale: "zh-TW", kind: "life", slug: "new-display" } as const;
    const src = "/guides/new-display/ports.png";
    mocks.article.mockResolvedValue({
      ...state, ...route, series: null, news_date: newsDate,
      document: { ...document, blocks: [{ type: "image", src, alt: "螢幕背面接孔圖解", width: 1600, height: 900 }] },
    });
    render(await renderGuideArticle(route));
    const figure = screen.getByRole("img", { name: "螢幕背面接孔圖解" }).closest("figure")!;
    const link = within(figure).queryByRole("link", { name: /^查看原圖/ });
    expect(link?.getAttribute("href") ?? null).toBe(newsDate ? src : null);
  });

  it("shares the first suitable published news figure, leaving it in its original position", async () => {
    const route = { locale: "ja", kind: "life", slug: "new-display" } as const;
    const photo = {
      type: "image", src: "/guides/new-display/ports.webp", alt: "背面の HDMI と USB 端子",
      width: 1440, height: 810, credit: null,
    };
    const synthetic = { author: "Mokaair", license: "Original editorial artwork", source_url: null };
    mocks.article.mockResolvedValue({
      ...state, ...route, series: null, news_date: "2026-11-17",
      topics: [{ slug: "hardware", label: "ハードウェア" }, { slug: "tech-news", label: "テクノロジーニュース" }],
      document: { ...document, hero: { ...photo, credit: synthetic }, blocks: [
        { ...photo, src: "/guides/news-assets/placeholder.webp" },
        { ...photo, src: "/guides/new-display/placeholder.webp", credit: synthetic },
        { ...photo, src: "/guides/new-display/diagram.svg" },
        { ...photo, src: "https://example.com/foreign.jpg" },
        { ...photo, src: "/guides/new-display/small.jpg", width: 1000 },
        { ...photo, src: "/guides/new-display/portrait.jpg", height: 1600 },
        { ...photo, src: "/guides/new-display/banner.jpg", height: 180 },
        { ...photo, src: "/guides/new-display/decorative.jpg", alt: "  " },
        { ...photo, src: "/guides/new-display/generic.jpg", alt: "画像" },
        { ...photo, src: "/guides/new-display/filename.jpg", alt: "filename.jpg" },
        { type: "paragraph", text: "Connection details" }, photo,
        { ...photo, src: "/guides/new-display/rear.jpg", alt: "背面にある電源ボタン" },
      ] },
    });
    const meta = await guideArticleMetadata(route);
    const selected = { url: photo.src, width: photo.width, height: photo.height, alt: photo.alt };
    expect(meta.openGraph).toMatchObject({ section: "テクノロジーニュース", images: [selected] });
    expect(meta.twitter).toMatchObject({ card: "summary_large_image", images: [selected] });

    const { container } = render(await renderGuideArticle(route));
    const graphs = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    const article = graphs.find(item => item["@type"] === "NewsArticle");
    expect(article).toMatchObject({
      articleSection: "テクノロジーニュース",
      image: { "@type": "ImageObject", width: photo.width, height: photo.height },
    });
    expect(new URL(article.image.url).pathname).toBe(photo.src);
    const rendered = container.querySelectorAll(`img[src="${photo.src}"]`);
    expect(rendered).toHaveLength(1);
    expect(screen.getByText("Connection details").compareDocumentPosition(rendered[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    { newsDate: "2026-11-17", topic: "crypto", hasHero: true, section: "암호화폐", expectedImage: "/guides/network/cover.jpg" },
    { newsDate: null, topic: "crypto", hasHero: false, section: "生活分享", expectedImage: null },
    { newsDate: "2026-11-17", topic: "finance", hasHero: false, section: "生活分享", expectedImage: "/guides/network/photo.jpg" },
  ])("keeps cover precedence and section fallbacks for $topic, newsDate=$newsDate", async ({ newsDate, topic, hasHero, section, expectedImage }) => {
    const route = { locale: "ko", kind: "life", slug: "network" } as const;
    const picture = { src: "/guides/network/photo.jpg", width: 1280, height: 720, alt: "데이터 센터의 네트워크 연결", credit: null };
    mocks.article.mockResolvedValue({
      ...state, ...route, series: null, news_date: newsDate, topics: [{ slug: topic, label: topic === "crypto" ? "암호화폐" : "금융" }],
      document: { ...document, hero: hasHero ? { ...picture, src: "/guides/network/cover.jpg" } : null, blocks: [{ type: "image", ...picture }] },
    });
    const fallbackCard = "/og/ko/life/network/card.png";
    const meta = await guideArticleMetadata(route);
    expect(meta.openGraph).toMatchObject({ section, images: [{ url: expectedImage ?? fallbackCard }] });
    expect(meta.twitter).toMatchObject({ images: [{ url: expectedImage ?? fallbackCard }] });
    const { container } = render(await renderGuideArticle(route));
    const graphs = [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => JSON.parse(script.textContent!));
    const article = graphs.find(item => item["@type"] === (newsDate ? "NewsArticle" : "Article"));
    expect(article.articleSection).toBe(section);
    expect(new URL(article.image.url).pathname).toBe(expectedImage ?? fallbackCard);
  });

  it("emits Discover max-image-preview:large metadata and renders share actions plus right-rail trending recirculation", async () => {
    mocks.article.mockResolvedValue({
      ...state,
      slug: "short-news-20261113",
      series: null,
      news_date: "2026-11-13",
      topics: [{ slug: "ai-news", label: "AI 新聞" }],
      related: [
        { kind: "life", slug: "already-related", title: "已列延伸閱讀", description: "D" },
      ],
      document: {
        ...document,
        blocks: [{ type: "heading", level: 2, text: "重點" }],
        sources: [
          { title: "Official Announcement", url: "https://example.com/official", checked_on: "2026-11-13" },
          { title: "Independent Report", url: "https://example.com/report", checked_on: "2026-11-13" },
        ],
      },
    });
    mocks.trending.mockImplementation(async (_locale, filters) => {
      if (filters?.section === "life" && filters?.topic === "ai-news") {
        return {
          articles: [
            {
              slug: "short-news-20261113",
              kind: "life",
              destination_id: null,
              destination_label: null,
              topics: [{ slug: "ai-news", label: "AI 新聞" }],
              title: "Self article should be excluded",
              description: "D",
              published_at: "2026-11-13T00:00:00Z",
              valid_until: null,
              featured: false,
            },
            {
              slug: "already-related",
              kind: "life",
              destination_id: null,
              destination_label: null,
              topics: [{ slug: "ai-news", label: "AI 新聞" }],
              title: "已列延伸閱讀",
              description: "D",
              published_at: "2026-11-13T00:30:00Z",
              valid_until: null,
              featured: false,
            },
            {
              slug: "claude-code-mcp-guide",
              kind: "life",
              destination_id: null,
              destination_label: null,
              topics: [{ slug: "ai-news", label: "AI 新聞" }],
              title: "Claude Code MCP 指南",
              description: "D",
              published_at: "2026-11-13T01:00:00Z",
              valid_until: null,
              featured: true,
            },
            {
              slug: "tokyo-esim-pick",
              kind: "howto",
              destination_id: "tokyo",
              destination_label: "東京",
              topics: [{ slug: "connectivity", label: "網路" }],
              title: "日本 eSIM 實測比較",
              description: "D",
              published_at: "2026-11-13T01:30:00Z",
              valid_until: null,
              featured: true,
            },
          ],
          next_cursor: null,
          available: true,
        };
      }
      if (filters?.section === "life" && !filters?.topic) {
        return {
          articles: [
            {
              slug: "claude-code-mcp-guide",
              kind: "life",
              destination_id: null,
              destination_label: null,
              topics: [{ slug: "ai-news", label: "AI 新聞" }],
              title: "Claude Code MCP 指南",
              description: "D",
              published_at: "2026-11-13T01:00:00Z",
              valid_until: null,
              featured: true,
            },
            {
              slug: "etf-dca-checklist",
              kind: "life",
              destination_id: null,
              destination_label: null,
              topics: [{ slug: "finance", label: "理財" }],
              title: "ETF 定期定額檢查清單",
              description: "D",
              published_at: "2026-11-13T02:00:00Z",
              valid_until: null,
              featured: false,
            },
          ],
          next_cursor: null,
          available: true,
        };
      }
      return { articles: [], next_cursor: null, available: true };
    });

    const zhTwMeta = await guideArticleMetadata({ locale: "zh-TW", kind: "life", slug: "short-news-20261113" });
    expect(zhTwMeta.robots).toMatchObject({
      index: true,
      follow: true,
      googleBot: { "max-image-preview": "large", "max-snippet": -1 },
    });

    const enMeta = await guideArticleMetadata({ locale: "en", kind: "life", slug: "short-news-20261113" });
    expect(enMeta.robots).toEqual({ index: false, follow: true });
    expect(enMeta.alternates?.languages).toBeUndefined();

    const { container } = render(await renderGuideArticle({ locale: "en", kind: "life", slug: "short-news-20261113" }));
    const headerShare = screen.getByRole("group", { name: "分享文章" });
    expect(within(headerShare).getByRole("button", { name: "複製連結" })).toBeTruthy();
    expect(within(headerShare).getByRole("link", { name: "LINE 分享" }).getAttribute("href")).toContain("social-plugins.line.me/lineit/share");
    expect(within(headerShare).getByRole("link", { name: "Threads" }).getAttribute("href")).toContain("threads.net/intent/post");
    expect(within(headerShare).getByRole("link", { name: "Facebook" }).getAttribute("href")).toContain("facebook.com/sharer/sharer.php");
    expect(within(headerShare).getByRole("link", { name: "X" }).getAttribute("href")).toContain("x.com/intent/post");
    const footerShare = screen.getByTestId("article-share-footer");
    const story = container.querySelector("[data-news-body]");
    expect(story).toBeTruthy();
    expect(story!.contains(footerShare)).toBe(false);
    expect(within(footerShare).getByText("覺得這篇整理實用嗎？分享給需要的朋友")).toBeTruthy();
    expect(within(footerShare).getByRole("button", { name: "複製連結" })).toBeTruthy();
    expect(container.querySelector("div.fixed.inset-x-0.lg\\:hidden")).not.toBeNull();
    expect(mocks.trending).toHaveBeenCalledWith("en", { section: "life", topic: "ai-news" }, 8);
    expect(mocks.trending).toHaveBeenCalledWith("en", { section: "life" }, 10);
    const trendingSection = screen.getByRole("region", { name: "熱門閱讀" });
    expect(trendingSection.closest("aside")?.className).not.toContain("hidden");
    expect(within(trendingSection).getByRole("link", { name: "Claude Code MCP 指南" })).toBeTruthy();
    expect(within(trendingSection).getByRole("link", { name: "ETF 定期定額檢查清單" })).toBeTruthy();
    expect(within(trendingSection).queryByText("Self article should be excluded")).toBeNull();
    expect(within(trendingSection).queryByText("已列延伸閱讀")).toBeNull();
    expect(within(trendingSection).queryByText("日本 eSIM 實測比較")).toBeNull();
  });

  it("restricts lifestyle indexing to zh-TW, multi-source dated news and non-crypto slugs while keeping travel guides indexed in all locales", async () => {
    const multiSourceDoc = {
      ...document,
      sources: [
        { title: "Vendor", url: "https://example.com/vendor", checked_on: "2026-12-10" },
        { title: "Outlet", url: "https://example.com/outlet", checked_on: "2026-12-10" },
      ],
    };
    const singleSourceDoc = {
      ...document,
      sources: [
        { title: "Single Outlet", url: "https://example.com/single", checked_on: "2026-12-10" },
      ],
    };

    mocks.article.mockResolvedValueOnce({
      ...state,
      locale: "zh-TW",
      slug: "ai-news-primary-20261210",
      news_date: "2026-12-10",
      published_locales: ["zh-TW", "en", "ja", "ko", "zh-CN"],
      series: null,
      document: multiSourceDoc,
    });
    const newsZhTw = await guideArticleMetadata({ locale: "zh-TW", kind: "life", slug: "ai-news-primary-20261210" });
    expect(newsZhTw.robots).toMatchObject({ index: true, follow: true });
    expect(Object.keys(newsZhTw.alternates?.languages ?? {})).toEqual(["zh-TW"]);

    mocks.article.mockResolvedValueOnce({
      ...state,
      locale: "zh-TW",
      slug: "ai-news-single-20261210",
      news_date: "2026-12-10",
      published_locales: ["zh-TW"],
      series: null,
      document: singleSourceDoc,
    });
    const singleNews = await guideArticleMetadata({ locale: "zh-TW", kind: "life", slug: "ai-news-single-20261210" });
    expect(singleNews.robots).toEqual({ index: false, follow: true });
    expect(singleNews.alternates?.languages).toBeUndefined();

    mocks.article.mockResolvedValueOnce({
      ...state,
      locale: "zh-TW",
      slug: "crypto-news-btc-20261210",
      news_date: "2026-12-10",
      published_locales: ["zh-TW"],
      series: null,
      document: multiSourceDoc,
    });
    const cryptoNews = await guideArticleMetadata({ locale: "zh-TW", kind: "life", slug: "crypto-news-btc-20261210" });
    expect(cryptoNews.robots).toEqual({ index: false, follow: true });
    expect(cryptoNews.alternates?.languages).toBeUndefined();

    mocks.article.mockResolvedValueOnce({
      ...state,
      locale: "en",
      slug: "evergreen-ai-guide",
      news_date: null,
      published_locales: ["zh-TW", "en", "ja"],
      series: null,
    });
    const evergreenEn = await guideArticleMetadata({ locale: "en", kind: "life", slug: "evergreen-ai-guide" });
    expect(evergreenEn.robots).toEqual({ index: false, follow: true });
    expect(evergreenEn.alternates?.languages).toBeUndefined();

    mocks.article.mockResolvedValueOnce({
      ...state,
      kind: "howto",
      locale: "en",
      slug: "tokyo-airport-transfer",
      news_date: null,
      published_locales: ["zh-TW", "en", "ja"],
      series: null,
    });
    const travelEn = await guideArticleMetadata({ locale: "en", kind: "howto", slug: "tokyo-airport-transfer" });
    expect(travelEn.robots).toMatchObject({ index: true, follow: true });
    expect(Object.keys(travelEn.alternates?.languages ?? {}).sort()).toEqual(["en", "ja", "x-default", "zh-TW"]);
  });

});

