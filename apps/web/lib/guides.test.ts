import { describe, expect, it } from "vitest";
import { splitArticleExtras,
  articleSearchHref, guideHeadings, guideHref, guideListHref, guideSection, highlight, isExpired, isGuideKind,
  isGuidePartnerLink, isGuideSearchHit, isGuideSearchResult, isGuideSearchSort, isGuideSummary, isPublishedGuide,
  isSyntheticNewsArtwork, isSyntheticNewsBlock, isTravelGuideKind,
  partnerClickPath, readingMinutes, splitGuideBlocks, visibleGuideHero,
  type GuideBlock,
} from "./guides";

const summary = {
  slug: "narita-to-tokyo", kind: "howto", destination_id: "tokyo", destination_label: "東京",
  topics: [{ slug: "transport", label: "交通" }], title: "怎麼走", description: "三種選擇",
  published_at: "2026-09-01T00:00:00Z", valid_until: null, featured: false,
};

const document = {
  title: "怎麼走", description: "三種選擇", version: 2, published_at: "2026-09-01T00:00:00Z",
  blocks: [{ type: "paragraph", text: "Skyliner 最快。" }], sources: [],
};

describe("guide kinds", () => {
  it("accepts only the three kinds that exist as URLs", () => {
    expect(isGuideKind("intel")).toBe(true);
    expect(isGuideKind("howto")).toBe(true);
    expect(isGuideKind("life")).toBe(true);
    for (const value of ["guides", "article", "travel", "", null, undefined, 1]) {
      expect(isGuideKind(value)).toBe(false);
    }
  });

  it("keeps life out of the /guides route, which only serves the two travel kinds", () => {
    expect(isTravelGuideKind("intel")).toBe(true);
    expect(isTravelGuideKind("howto")).toBe(true);
    expect(isTravelGuideKind("life")).toBe(false);
    expect(guideSection("intel")).toBe("travel");
    expect(guideSection("howto")).toBe("travel");
    expect(guideSection("life")).toBe("life");
  });

  it("keeps the kind in the path so an article has exactly one URL", () => {
    expect(guideHref("intel", "jr-pass-sale")).toBe("/guides/intel/jr-pass-sale");
    expect(guideHref("howto", "narita-to-tokyo")).toBe("/guides/howto/narita-to-tokyo");
    expect(guideHref("life", "ai-notes")).toBe("/life/ai-notes");
  });

  it("builds every listing URL, with the topic filter encoded", () => {
    expect(guideListHref("howto")).toBe("/guides/howto");
    expect(guideListHref("intel", "deal")).toBe("/guides/intel?topic=deal");
    expect(guideListHref("life")).toBe("/life");
    expect(guideListHref("life", "ai")).toBe("/life?topic=ai");
    expect(guideListHref("life", null)).toBe("/life");
  });
});

describe("expiry", () => {
  const today = new Date("2026-09-11T08:00:00Z");

  it("treats an article with no validity date as current forever", () => {
    expect(isExpired(null, today)).toBe(false);
  });

  it("keeps a notice current through the whole of its last day", () => {
    expect(isExpired("2026-09-11", today)).toBe(false);
    expect(isExpired("2026-09-12", today)).toBe(false);
  });

  it("marks a notice expired once its last day has passed", () => {
    expect(isExpired("2026-09-10", today)).toBe(true);
  });

  it("does not call a garbled date expired", () => {
    expect(isExpired("not-a-date", today)).toBe(false);
  });
});

describe("response guards", () => {
  it("accepts a well-formed summary", () => {
    expect(isGuideSummary(summary)).toBe(true);
  });

  it.each([
    ["an unknown kind", { ...summary, kind: "recipe" }],
    ["a missing title", { ...summary, title: undefined }],
    ["topics that are not labelled", { ...summary, topics: [{ slug: "transport" }] }],
    ["a numeric published_at", { ...summary, published_at: 20260901 }],
    ["a numeric news_date", { ...summary, news_date: 20260914 }],
  ])("rejects %s", (_label, row) => {
    expect(isGuideSummary(row)).toBe(false);
  });

  it("accepts a news day, a null one, and none at all from an older API", () => {
    expect(isGuideSummary({ ...summary, news_date: "2026-09-14" })).toBe(true);
    expect(isGuideSummary({ ...summary, news_date: null })).toBe(true);
    const older: Record<string, unknown> = { ...summary };
    delete older.news_date;
    expect(isGuideSummary(older)).toBe(true);
  });

  it("accepts a published document", () => {
    expect(isPublishedGuide(document)).toBe(true);
  });

  it("rejects a body whose blocks are not the structured union", () => {
    expect(isPublishedGuide({ ...document, blocks: [{ type: "script", text: "x" }] })).toBe(false);
    expect(isPublishedGuide({ ...document, blocks: "<p>hi</p>" })).toBe(false);
  });

  it("rejects a link block whose URL the sanitizer refuses", () => {
    const blocks = [{ type: "link", text: "來源", url: "javascript:alert(1)" }];
    expect(isPublishedGuide({ ...document, blocks })).toBe(false);
  });

  it("rejects sources that are not titled links", () => {
    expect(isPublishedGuide({ ...document, sources: [{ url: "https://example.test/" }] })).toBe(false);
  });

  const hero = {
    src: "/guides/narita-to-tokyo/hero.jpg", alt: "Skyliner", width: 1600, height: 900,
    credit: { author: "Mokaair", license: "© Mokaair", source_url: null },
  };

  it("accepts a hero that is absent, null or a self-hosted raster", () => {
    expect(isPublishedGuide(document)).toBe(true);
    expect(isPublishedGuide({ ...document, hero: null })).toBe(true);
    expect(isPublishedGuide({ ...document, hero })).toBe(true);
    expect(isGuideSummary({ ...summary, hero })).toBe(true);
    expect(isGuideSummary({ ...summary, hero: null })).toBe(true);
  });

  it("rejects a hero that is a vector or hosted elsewhere, which the share card could not use", () => {
    expect(isPublishedGuide({ ...document, hero: { ...hero, src: "/guides/narita-to-tokyo/hero.svg" } })).toBe(false);
    expect(isGuideSummary({ ...summary, hero: { ...hero, src: "https://example.test/hero.jpg" } })).toBe(false);
  });

  it("accepts the guide-only blocks, including the editor's partner buttons", () => {
    const blocks = [
      { type: "image", src: "/guides/narita-to-tokyo/map.svg", alt: "地圖", width: 1600, height: 900 },
      { type: "table", header: ["a"], rows: [["b"]] },
      { type: "callout", tone: "tip", text: "x" },
      { type: "offer", module: "transport", destination_id: null, heading: "" },
    ];
    expect(isPublishedGuide({ ...document, blocks })).toBe(true);
  });

  it("rejects a partner block for a module the catalog does not sell", () => {
    const blocks = [{ type: "offer", module: "insurance", destination_id: null }];
    expect(isPublishedGuide({ ...document, blocks })).toBe(false);
  });

  const partnerLink = {
    type: "partner_link", partner: "hostinger", url: "https://www.hostinger.com/tw?aff_id=1", label: "看方案", note: "",
  };

  it("accepts a partner link for any program code, leaving the registry to the API", () => {
    // A program since removed from the registry must leave the article readable; the link
    // itself then finds no resolved entry and draws nothing.
    expect(isPublishedGuide({ ...document, blocks: [partnerLink] })).toBe(true);
    expect(isPublishedGuide({ ...document, blocks: [{ ...partnerLink, partner: "retired_program", note: undefined }] })).toBe(true);
  });

  it.each([
    ["plain http", { url: "http://www.hostinger.com/tw" }],
    ["a script URL", { url: "javascript:alert(1)" }],
    ["a missing label", { label: undefined }],
    ["a missing partner", { partner: undefined }],
  ])("rejects a partner link with %s", (_label, patch) => {
    expect(isPublishedGuide({ ...document, blocks: [{ ...partnerLink, ...patch }] })).toBe(false);
  });

  it("accepts only resolved partner links with a key the click endpoint understands", () => {
    const resolved = { key: "0123456789abcdef", partner: "hostinger", display_name: "Hostinger", url: partnerLink.url };
    expect(isGuidePartnerLink(resolved)).toBe(true);
    expect(isGuidePartnerLink({ ...resolved, key: "../../admin" })).toBe(false);
    expect(isGuidePartnerLink({ ...resolved, url: "http://www.hostinger.com/tw" })).toBe(false);
    expect(isGuidePartnerLink({ ...resolved, display_name: null })).toBe(false);
  });

  it("counts a partner click through the BFF, with the slug and locale encoded", () => {
    expect(partnerClickPath("life", "claude-code-vps", "zh-TW", "0123456789abcdef"))
      .toBe("/api/travel/guides/life/claude-code-vps/partner-links/0123456789abcdef/click?locale=zh-TW");
  });

  it("tolerates a document from an API that predates modified_at", () => {
    expect(isPublishedGuide({ ...document, modified_at: null })).toBe(true);
    expect(isPublishedGuide({ ...document, modified_at: "2026-09-12T00:00:00Z" })).toBe(true);
    expect(isPublishedGuide({ ...document, modified_at: 20260912 })).toBe(false);
  });
});

describe("reading the body", () => {
  const blocks: GuideBlock[] = [
    { type: "heading", level: 2, text: "怎麼買票" },
    { type: "paragraph", text: "先決定住哪一區。" },
    { type: "offer", module: "transport", destination_id: null, heading: "先買車票" },
    { type: "heading", level: 2, text: "怎麼搭" },
    { type: "heading", level: 3, text: "從第二航廈" },
    { type: "paragraph", text: "跟著指標走。" },
    { type: "offer", module: "activities", destination_id: "osaka-kyoto", heading: "" },
    { type: "paragraph", text: "結語。" },
  ];

  it("cuts the body at every partner block and numbers headings across the cuts", () => {
    const segments = splitGuideBlocks(blocks);
    expect(segments).toHaveLength(3);
    expect(segments[0].blocks.map((block) => block.type)).toEqual(["heading", "paragraph"]);
    expect(segments[0].headingStart).toBe(0);
    expect(segments[0].offer?.module).toBe("transport");
    expect(segments[1].blocks.map((block) => block.type)).toEqual(["heading", "heading", "paragraph"]);
    // One level-2 heading precedes this slice, so its own heading must become section-2.
    expect(segments[1].headingStart).toBe(1);
    expect(segments[1].offer?.destination_id).toBe("osaka-kyoto");
    expect(segments[2].blocks.map((block) => block.type)).toEqual(["paragraph"]);
    expect(segments[2].offer).toBeNull();
  });

  it("leaves a body without partner blocks as one slice", () => {
    const segments = splitGuideBlocks([{ type: "paragraph", text: "x" }]);
    expect(segments).toHaveLength(1);
    expect(segments[0].offer).toBeNull();
    expect(segments[0].partner).toBeNull();
  });

  it("cuts at a partner link too, and never leaves one for the shared renderer to draw", () => {
    const segments = splitGuideBlocks([
      { type: "heading", level: 2, text: "部署" },
      { type: "partner_link", partner: "hostinger", url: "https://www.hostinger.com/tw", label: "看方案" },
      { type: "offer", module: "hotel", destination_id: "tokyo", heading: "" },
      { type: "heading", level: 2, text: "收尾" },
    ]);
    expect(segments.map((segment) => [segment.offer?.type ?? null, segment.partner?.type ?? null])).toEqual([
      [null, "partner_link"], ["offer", null], [null, null],
    ]);
    expect(segments.flatMap((segment) => segment.blocks).some((block) => (block as { type: string }).type === "partner_link")).toBe(false);
    expect(segments[2].headingStart).toBe(1);
  });

  it("lists the level-2 headings with the ids the renderer gives them", () => {
    expect(guideHeadings(blocks)).toEqual([
      { id: "section-1", text: "怎麼買票" },
      { id: "section-2", text: "怎麼搭" },
    ]);
  });

  it("estimates reading time by character for CJK and by word for the rest, never below a minute", () => {
    const short = { title: "t", description: "d", blocks: [{ type: "paragraph" as const, text: "短" }], sources: [] };
    expect(readingMinutes(short)).toBe(1);
    const long = { ...short, blocks: [{ type: "paragraph" as const, text: "字".repeat(1000) }] };
    expect(readingMinutes(long)).toBe(3);
    const english = { ...short, blocks: [{ type: "paragraph" as const, text: Array(450).fill("word").join(" ") }] };
    expect(readingMinutes(english)).toBe(3);
  });
});

describe("article search", () => {
  it("builds the results URL from the query, the section, optional topic/sort and the offset only", () => {
    expect(articleSearchHref("")).toBe("/search/articles");
    expect(articleSearchHref(" JR Pass ")).toBe("/search/articles?q=JR+Pass");
    expect(articleSearchHref("機器學習", { section: "life" })).toBe("/search/articles?q=%E6%A9%9F%E5%99%A8%E5%AD%B8%E7%BF%92&section=life");
    expect(articleSearchHref("Gemini", { section: "life", topic: "ai", sort: "latest" })).toBe("/search/articles?q=Gemini&section=life&topic=ai&sort=latest");
    expect(articleSearchHref("Gemini", { sort: "relevance" })).toBe("/search/articles?q=Gemini");
    expect(articleSearchHref("x", { section: null, offset: 0 })).toBe("/search/articles?q=x");
    expect(articleSearchHref("x", { offset: 20 })).toBe("/search/articles?q=x&offset=20");
    expect(isGuideSearchSort("relevance")).toBe(true);
    expect(isGuideSearchSort("latest")).toBe(true);
    expect(isGuideSearchSort("popular")).toBe(false);
  });

  it("guards a hit and a result the way the API shapes them", () => {
    const hit = { ...summary, snippet: "…段落…", matched: ["jr"] };
    expect(isGuideSearchHit(hit)).toBe(true);
    expect(isGuideSearchHit({ ...hit, matched: [1] })).toBe(false);
    expect(isGuideSearchHit(summary)).toBe(false);
    const result = { query: "jr", total: 1, offset: 0, limit: 10, results: [hit], best_match: null, next_offset: null };
    expect(isGuideSearchResult(result)).toBe(true);
    expect(isGuideSearchResult({ ...result, best_match: summary })).toBe(true);
    expect(isGuideSearchResult({ ...result, results: [summary] })).toBe(false);
    expect(isGuideSearchResult({ ...result, total: "1" })).toBe(false);
    expect(isGuideSearchResult(null)).toBe(false);
  });

  it("splits text into the runs that match and the runs between, folded like the API", () => {
    expect(highlight("JR Pass 與 jr pass", ["jr pass"])).toEqual([
      { text: "JR Pass", hit: true }, { text: " 與 ", hit: false }, { text: "jr pass", hit: true },
    ]);
    // Full-width input folds to ASCII, so a full-width title still marks an ASCII term.
    expect(highlight("ＡＩ 工具", ["ai"])).toEqual([{ text: "ＡＩ", hit: true }, { text: " 工具", hit: false }]);
    // The longer term wins where two overlap, and a term is never marked twice.
    expect(highlight("machine learning", ["machine", "machine learning"])).toEqual([{ text: "machine learning", hit: true }]);
    expect(highlight("沒有命中", ["jr"])).toEqual([{ text: "沒有命中", hit: false }]);
    expect(highlight("", ["jr"])).toEqual([]);
    expect(highlight("text", [])).toEqual([{ text: "text", hit: false }]);
    // NFKC is not length-preserving (an ellipsis folds to three periods, `İ` to two code
    // units); the runs still come from the original text, in the right place.
    expect(highlight("…JR Pass…", ["jr pass"])).toEqual([
      { text: "…", hit: false }, { text: "JR Pass", hit: true }, { text: "…", hit: false },
    ]);
    expect(highlight("İstanbul pass", ["pass"])).toEqual([{ text: "İstanbul ", hit: false }, { text: "pass", hit: true }]);
    // A term inside one original character marks that character once, never three times.
    expect(highlight("A…B", ["."])).toEqual([{ text: "A", hit: false }, { text: "…", hit: true }, { text: "B", hit: false }]);
  });
});

describe("summary and FAQ blocks", () => {
  const summary = { type: "summary" as const, items: ["先買票。", "再上車。"] };
  const faq = { type: "faq" as const, items: [{ question: "要多久？", answer: "四十一分鐘。" }, { question: "多少錢？", answer: "兩千五。" }] };

  it("hoists the first summary while keeping every FAQ in its authored position", () => {
    const body = { type: "paragraph" as const, text: "Skyliner 最快。" };
    const secondFaq = { ...faq, items: [{ question: "Can I reserve?", answer: "Yes." }] };
    const conclusion = { type: "paragraph" as const, text: "接著安排旅程。" };
    const split = splitArticleExtras([summary, body, faq, conclusion, secondFaq]);
    expect(split.summary).toBe(summary);
    expect(split.faq).toBe(faq);
    expect(split.blocks).toEqual([body, faq, conclusion, secondFaq]);
    expect(splitArticleExtras([body])).toEqual({ summary: null, faq: null, blocks: [body] });
  });

  it("preserves authored headings and intervening prose without interpreting their language", () => {
    const heading = { type: "heading" as const, level: 2 as const, text: "Reader questions" };
    const introduction = { type: "paragraph" as const, text: "The booking rules follow." };
    expect(splitArticleExtras([heading, faq]).blocks).toEqual([heading, faq]);
    expect(splitArticleExtras([heading, introduction, faq]).blocks).toEqual([heading, introduction, faq]);
    expect(splitArticleExtras([heading, introduction])).toEqual({ summary: null, faq: null, blocks: [heading, introduction] });
  });

  it("count towards the reading time", () => {
    const base = { ...document, blocks: [{ type: "paragraph" as const, text: "短。" }] };
    const long = Array.from({ length: 5 }, (_, i) => `${"很長的句子".repeat(20)}${i}`);
    expect(readingMinutes({ ...base, blocks: [{ type: "summary", items: long }, ...base.blocks] }))
      .toBeGreaterThan(readingMinutes(base));
  });
});

describe("synthetic news artwork helpers", () => {
  const realHero = {
    src: "/guides/narita-to-tokyo/hero.jpg",
    alt: "Skyliner",
    width: 1600,
    height: 900,
    credit: { author: "Mokaair", license: "© Mokaair", source_url: null },
  };

  it("suppresses news-assets rasters and Original editorial artwork placeholders while keeping real editorial images", () => {
    // An older API sent the brand card without a credit; the path alone still hides it.
    const byPath = { src: "/guides/news-assets/0123456789abcdef-hero.webp", alt: "x", width: 1600, height: 900 };
    // The announcement's own picture lives under the same path, credited to its publisher.
    const pressImage = {
      ...byPath,
      credit: { author: "Google DeepMind", license: "Publisher's press image", source_url: "https://deepmind.google/blog/x" },
    };
    const byLicense = { ...realHero, credit: { author: "Mokaair", license: "Original editorial artwork", source_url: null } };
    expect(isSyntheticNewsArtwork(byPath)).toBe(true);
    expect(isSyntheticNewsArtwork(byLicense)).toBe(true);
    expect(isSyntheticNewsArtwork(realHero)).toBe(false);
    expect(isSyntheticNewsArtwork(null)).toBe(false);
    expect(visibleGuideHero(byPath)).toBeNull();
    expect(visibleGuideHero(byLicense)).toBeNull();
    expect(visibleGuideHero(realHero)).toBe(realHero);
    expect(isSyntheticNewsArtwork(pressImage)).toBe(false);
    expect(visibleGuideHero(pressImage)).toBe(pressImage);
    expect(visibleGuideHero(undefined)).toBeNull();
  });

  it("identifies synthetic news-assets body image blocks without touching guide maps or paragraphs", () => {
    expect(isSyntheticNewsBlock({
      type: "image", src: "/guides/news-assets/0123456789abcdef-diagram.svg", alt: "x", width: 1600, height: 900,
    })).toBe(true);
    expect(isSyntheticNewsBlock({
      type: "image", src: "/guides/narita-to-tokyo/map.svg", alt: "map", width: 1600, height: 900,
    })).toBe(false);
    expect(isSyntheticNewsBlock({ type: "paragraph", text: "hi" })).toBe(false);
  });
});

