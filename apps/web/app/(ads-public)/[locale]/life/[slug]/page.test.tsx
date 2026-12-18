import type { ResolvingMetadata } from "next";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LifeArticlePage, { generateMetadata } from "./page";

/**
 * A lifestyle article shares the article screen with `/guides/[kind]/[slug]`, so these cases
 * cover what the section changes: its own URL and breadcrumb, and the travel crosslinks and
 * partner panel that appear only when an editor named a destination.
 */

const mocks = vi.hoisted(() => ({ article: vi.fn(), list: vi.fn() }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/lib/adsense.server", () => ({ getAdsenseSlot: async () => ({ enabled: false, publisher_id: null, slot_id: null, cmp_enabled: false }) }));
vi.mock("@/lib/guides.server", () => ({ getGuideArticle: mocks.article, getGuideList: mocks.list, getGuideTopics: async () => [] }));
vi.mock("@/components/destination-affiliate-options", () => ({
  DestinationAffiliateOptions: (props: { destinationId: string; modules?: string[]; placement?: string; contextual?: boolean }) => (
    <div
      data-testid="affiliate"
      data-destination={props.destinationId}
      data-modules={(props.modules ?? []).join(",")}
      data-placement={props.placement}
      data-contextual={String(Boolean(props.contextual))}
    />
  ),
}));

const document = {
  title: "我每天在用的 AI 工具",
  description: "四個工具與各自的代價",
  version: 1,
  published_at: "2026-09-10T00:00:00Z",
  blocks: [{ type: "paragraph" as const, text: "先講結論。" }],
  sources: [],
};

const published = {
  slug: "ai-notes", kind: "life" as const, locale: "zh-TW", status: "published" as const,
  destination_id: null, destination_label: null,
  topics: [{ slug: "ai", label: "AI 工具", section: "life" as const }],
  valid_until: null, expired: false,
  document, published_locales: ["zh-TW" as const, "ja" as const],
};

const travelSummary = {
  slug: "narita-to-tokyo", kind: "howto" as const, destination_id: "tokyo",
  destination_label: "東京", topics: [{ slug: "transport", label: "交通" }],
  title: "成田到東京怎麼走", description: "三種選擇",
  published_at: "2026-09-01T00:00:00Z", valid_until: null, featured: false,
};

const emptyParent = Promise.resolve({}) as ResolvingMetadata;

const params = (over: Record<string, string> = {}) =>
  Promise.resolve({ locale: "zh-TW" as const, slug: "ai-notes", ...over });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.article.mockResolvedValue(published);
  mocks.list.mockResolvedValue({ articles: [travelSummary], next_cursor: null });
});

describe("a published lifestyle article", () => {
  it("loads itself by its own kind, which is fixed by the route", async () => {
    render(await LifeArticlePage({ params: params() }));
    expect(mocks.article).toHaveBeenCalledWith("life", "ai-notes", "zh-TW");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("我每天在用的 AI 工具");
    expect(screen.getByText("先講結論。")).toBeTruthy();
  });

  it("returns the reader to the lifestyle listing, not a /guides one", async () => {
    render(await LifeArticlePage({ params: params() }));
    // Twice: the breadcrumb's section crumb above the article and the return link below it.
    const listing = screen.getAllByRole("link", { name: "生活分享" }).map((link) => link.getAttribute("href"));
    expect(listing.length).toBeGreaterThanOrEqual(1);
    expect(listing.every((href) => href === "/life")).toBe(true);
  });

  it("declares only indexable zh-TW hreflang at the lifestyle URL in the head, and lists none under the article", async () => {
    const metadata = await generateMetadata({ params: params() }, emptyParent);
    expect(metadata.alternates!.languages!["zh-TW"]).toContain("/zh-TW/life/ai-notes");
    expect(metadata.alternates!.languages!.ja).toBeUndefined();
    const { container } = render(await LifeArticlePage({ params: params() }));
    expect(screen.queryByRole("link", { name: "日本語" })).toBeNull();
    expect(container.querySelector("a[hreflang]")).toBeNull();
  });

  it("ends without travel crosslinks when it names no destination, which is the usual case", async () => {
    // An AI or finance article has nothing to do with the site's newest travel guides.
    render(await LifeArticlePage({ params: params() }));
    expect(mocks.list).not.toHaveBeenCalledWith(
      "zh-TW",
      expect.objectContaining({ section: "travel" }),
      expect.anything(),
    );
    expect(screen.queryByTestId("travel-crosslinks")).toBeNull();
    expect(screen.queryByRole("heading", { name: "最新旅遊情報攻略" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "熱門目的地" })).toBeNull();
  });

  it("hands over to the named destination's travel guides and cities", async () => {
    mocks.article.mockResolvedValue({ ...published, destination_id: "tokyo", destination_label: "東京" });
    render(await LifeArticlePage({ params: params() }));
    expect(mocks.list).toHaveBeenCalledWith("zh-TW", { section: "travel", destination: "tokyo" }, 3);
    expect(screen.getByRole("heading", { name: "最新旅遊情報攻略" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "成田到東京怎麼走" }).getAttribute("href"))
      .toBe("/guides/howto/narita-to-tokyo");
    expect(screen.getByRole("heading", { name: "熱門目的地" })).toBeTruthy();
  });

  it("carries no partner buttons without a destination, which is the usual case", async () => {
    render(await LifeArticlePage({ params: params() }));
    expect(screen.queryByTestId("affiliate")).toBeNull();
  });

  it("offers the named destination's partners once an editor sets one", async () => {
    mocks.article.mockResolvedValue({
      ...published, destination_id: "tokyo", destination_label: "東京",
    });
    render(await LifeArticlePage({ params: params() }));
    const panel = screen.getByTestId("affiliate");
    expect(panel.getAttribute("data-destination")).toBe("tokyo");
    expect(panel.getAttribute("data-placement")).toBe("life");
    expect(panel.getAttribute("data-modules")).toBe("flight,hotel,activities,transport,connectivity");
  });

  it("still lists the destination's cities when there is no travel article about it", async () => {
    mocks.article.mockResolvedValue({ ...published, destination_id: "tokyo", destination_label: "東京" });
    mocks.list.mockResolvedValue({ articles: [], next_cursor: null });
    render(await LifeArticlePage({ params: params() }));
    expect(screen.queryByRole("heading", { name: "最新旅遊情報攻略" })).toBeNull();
    expect(screen.getByRole("heading", { name: "熱門目的地" })).toBeTruthy();
  });
});

describe("what a lifestyle article tells search engines", () => {
  it("declares only indexable zh-TW hreflang on lifestyle articles", async () => {
    const metadata = await generateMetadata({ params: params() }, emptyParent);
    const languages = metadata.alternates!.languages!;
    expect(Object.keys(languages)).toEqual(["zh-TW"]);
    expect(languages["zh-TW"]).toContain("/zh-TW/life/ai-notes");
    expect(metadata.alternates!.canonical).toContain("/zh-TW/life/ai-notes");
  });

  it("marks secondary-locale lifestyle articles noindex without hreflang or x-default", async () => {
    mocks.article.mockResolvedValue({ ...published, locale: "en", published_locales: ["zh-TW", "en"] });
    const enMetadata = await generateMetadata({ params: params({ locale: "en" }) }, emptyParent);
    expect(enMetadata.robots).toEqual({ index: false, follow: true });
    expect(enMetadata.alternates?.languages).toBeUndefined();

    mocks.article.mockResolvedValue({ ...published, published_locales: ["zh-TW", "en"] });
    const zhMetadata = await generateMetadata({ params: params() }, emptyParent);
    expect(zhMetadata.alternates!.languages!["x-default"]).toBeUndefined();
  });

  it("is never indexed in a language nobody wrote, so an empty page cannot outrank it", async () => {
    mocks.article.mockResolvedValue({
      ...published, status: "unpublished", document: null, published_locales: ["ja"],
    });
    const metadata = await generateMetadata({ params: params() }, emptyParent);
    expect(metadata.robots).toEqual({ index: false });
    expect(metadata.alternates?.languages).toBeUndefined();

    render(await LifeArticlePage({ params: params() }));
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByRole("link", { name: "日本語" }).getAttribute("href"))
      .toBe("/ja/life/ai-notes");
  });

  it("keeps a broken article out of the index rather than publishing a blank one", async () => {
    mocks.article.mockResolvedValue({
      ...published, status: "unavailable", document: null, published_locales: [],
    });
    const metadata = await generateMetadata({ params: params() }, emptyParent);
    expect(metadata.robots).toEqual({ index: false });

    render(await LifeArticlePage({ params: params() }));
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
