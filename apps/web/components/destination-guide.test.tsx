import { render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DestinationGuide } from "@/components/destination-guide";
import { locales } from "@/i18n/routing";
import { decisionDestinationIds, destinationDecisions, isIndexableDestination } from "@/lib/destination-decisions";
import { guideHref, type GuideSummary } from "@/lib/guides";

vi.mock("@/components/destination-affiliate-options", () => ({
  DestinationAffiliateOptions: (props: { destinationId: string; placement?: string; modules?: string[] }) => (
    <div data-testid="affiliate" data-destination={props.destinationId} data-placement={props.placement} data-modules={(props.modules ?? []).join(",")} />
  ),
}));
import { destinationsCopy } from "@/lib/destinations-copy";
import type { DestinationSummary } from "@/lib/destinations.server";

const tokyo: DestinationSummary = {
  id: "tokyo", city: "東京", localName: "東京", englishName: "Tokyo",
  country: "日本", countryCode: "JP", role: "primary", parentDestinationId: null,
  extensionIds: ["yokohama"], areas: ["新宿", "澀谷"],
  recommendedDays: { min: 4, max: 6 }, timezone: "Asia/Tokyo", currency: "JPY",
  center: { latitude: 35.68, longitude: 139.76 }, reason: "第一次去日本最順的城市。",
};
const seoul: DestinationSummary = {
  ...tokyo, id: "seoul", city: "首爾", localName: "서울", englishName: "Seoul", country: "韓國", countryCode: "KR",
  extensionIds: [], areas: ["明洞", "弘大", "東大門", "江南"], timezone: "Asia/Seoul", currency: "KRW",
};
const yokohama: DestinationSummary = { ...tokyo, id: "yokohama", city: "橫濱", localName: "横浜", extensionIds: [], role: "extension", parentDestinationId: "tokyo" };
const copy = destinationsCopy("zh-TW");
const emptyGuides = { articles: [], next_cursor: null, available: true };
const article: GuideSummary = {
  slug: "published-tokyo-guide", kind: "howto", destination_id: "tokyo", destination_label: "Tokyo",
  topics: [], title: "Published Tokyo transport guide", description: "A published transport overview.",
  published_at: "2026-10-03T00:00:00Z", valid_until: null, featured: false,
};

function draw(overrides: Partial<Parameters<typeof DestinationGuide>[0]> = {}) {
  return render(
    <DestinationGuide
      locale="zh-TW"
      destination={tokyo}
      hotspotsEnabled
      places={[{ id: "p1", name: "淺草寺", detail: "上野／淺草" }]}
      merchants={[{ id: "m1", name: "一蘭", detail: "新宿" }]}
      related={[yokohama]}
      guides={emptyGuides}
      {...overrides}
    />,
  );
}

describe("DestinationGuide", () => {
  it("puts the city name in the only h1", () => {
    draw();
    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent).toBe("東京");
  });

  it("renders the places and merchants as text, not a filter to be hydrated", () => {
    draw();
    expect(screen.getByText("淺草寺")).toBeTruthy();
    const places = screen.getByText(copy.seeTitle).parentElement as HTMLElement;
    expect(within(places).getByText("上野／淺草")).toBeTruthy();
    expect(screen.getByText("一蘭")).toBeTruthy();
  });

  it("shows the catalog facts and the Tokyo stay decisions", () => {
    const { container } = draw();
    expect(screen.getByText(`4–6 ${copy.daysUnit}`)).toBeTruthy();
    expect(screen.getByText("Asia/Tokyo")).toBeTruthy();
    expect(screen.getByText("JPY")).toBeTruthy();
    const decisions = destinationDecisions("zh-TW", "tokyo")!;
    const areas = within(container).getByText(decisions.title).parentElement as HTMLElement;
    expect(within(areas).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent))
      .toEqual(decisions.areas.map((area) => area.name));
  });

  it("says so plainly when a section has nothing reviewed yet", () => {
    draw({ places: [], merchants: [] });
    expect(screen.getByText(copy.emptyPlaces)).toBeTruthy();
    expect(screen.getByText(copy.emptyFood)).toBeTruthy();
  });

  it("mounts the partner entrances once, for this city, labelled as the city surface", () => {
    draw();
    const panels = screen.getAllByTestId("affiliate");
    expect(panels).toHaveLength(1);
    expect(panels[0].getAttribute("data-destination")).toBe("tokyo");
    expect(panels[0].getAttribute("data-placement")).toBe("city");
    // All modules: the city page is the reader's general entrance, not a topic page.
    expect(panels[0].getAttribute("data-modules")).toBe("");
  });

  it("links outward to the surfaces that hold the rest of the content", () => {
    draw();
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs).toContain("/hotspots?destination_id=tokyo");
    expect(hrefs).toContain("/foods?destination_id=tokyo");
    expect(hrefs).toContain("/search/new");
    expect(hrefs).toContain("/destinations/tokyo/services");
    expect(hrefs).toContain("/destinations");
  });

  it("links related destinations both ways", () => {
    const { container } = draw();
    const nearby = within(container).getByText(copy.nearbyTitle).parentElement;
    expect(within(nearby as HTMLElement).getByRole("link", { name: "橫濱" }).getAttribute("href")).toBe("/destinations/yokohama");
  });

  it("shows the original-script name only when it differs from the heading", () => {
    draw();
    expect(screen.getByText("日本")).toBeTruthy();
    const { container } = render(
      <DestinationGuide locale="en" destination={{ ...tokyo, city: "Tokyo", localName: "東京" }} hotspotsEnabled places={[]} merchants={[]} related={[]} guides={emptyGuides} />,
    );
    expect(container.textContent).toContain("東京");
  });

  it("hides the closed hotspot section including stale entries and its action", () => {
    draw({ hotspotsEnabled: false });
    expect(screen.queryByText("淺草寺")).toBeNull();
    expect(screen.queryByText(copy.seeTitle)).toBeNull();
    expect(screen.queryByRole("link", { name: copy.browsePlaces })).toBeNull();
    expect(screen.getByText("一蘭")).toBeTruthy();
  });

  it("links this city's intel and guides, filtered to it", () => {
    draw({});
    const intel = screen.getByRole("link", { name: copy.guidesIntel });
    const howto = screen.getByRole("link", { name: copy.guidesHowto });
    expect(intel.getAttribute("href")).toBe("/guides/intel?destination=tokyo");
    expect(howto.getAttribute("href")).toBe("/guides/howto?destination=tokyo");
    expect(screen.getByText(copy.guidesTitle)).toBeTruthy();
  });

  it("still offers the guides when both catalog listings are unavailable", () => {
    // They are separate systems: an article about the city is readable even when the
    // hotspot and merchant services are not.
    draw({ places: null, merchants: null, hotspotsEnabled: false });
    expect(screen.getByRole("link", { name: copy.guidesIntel })).toBeTruthy();
  });

  it("distinguishes failed listing services from genuinely empty review queues", () => {
    draw({ places: null, merchants: null });
    expect(screen.getByText(copy.unavailablePlaces)).toBeTruthy();
    expect(screen.getByText(copy.unavailableFood)).toBeTruthy();
    expect(screen.queryByText(copy.emptyPlaces)).toBeNull();
    expect(screen.queryByText(copy.emptyFood)).toBeNull();
  });

  const osakaKyoto: DestinationSummary = {
    ...tokyo,
    id: "osaka-kyoto",
    city: "大阪／京都",
    localName: "大阪・京都",
    englishName: "Osaka & Kyoto",
    extensionIds: [],
    areas: ["難波／心齋橋", "梅田", "京都站", "四條河原町"],
  };
  const cityFixture = (
    id: string,
    city: string,
    areas: string[],
    overrides: Partial<DestinationSummary> = {},
  ): DestinationSummary => ({
    ...tokyo, id, city, localName: city, englishName: id, extensionIds: [], areas, ...overrides,
  });
  const taipei = cityFixture("taipei", "台北", ["台北車站", "西門町", "信義區", "中山"], {
    localName: "臺北", englishName: "Taipei", country: "台灣", countryCode: "TW", timezone: "Asia/Taipei", currency: "TWD",
  });
  const taichung = cityFixture("taichung", "台中", ["中區", "西區", "草悟道", "逢甲"], {
    localName: "臺中", englishName: "Taichung", country: "台灣", countryCode: "TW", timezone: "Asia/Taipei", currency: "TWD",
  });
  const kaohsiung = cityFixture("kaohsiung", "高雄", ["鹽埕", "前金", "左營", "三多商圈"], {
    englishName: "Kaohsiung", country: "台灣", countryCode: "TW", timezone: "Asia/Taipei", currency: "TWD",
  });
  const tainan = cityFixture("tainan", "台南", ["中西區", "安平", "孔廟", "海安路"], {
    localName: "臺南", englishName: "Tainan", country: "台灣", countryCode: "TW", timezone: "Asia/Taipei", currency: "TWD",
  });
  const kanazawa = cityFixture("kanazawa", "金澤", ["金澤站", "近江町", "香林坊", "東茶屋街"], { localName: "金沢", englishName: "Kanazawa" });
  const hiroshima = cityFixture("hiroshima", "廣島", ["紙屋町", "八丁堀", "廣島站", "和平公園"], { localName: "広島", englishName: "Hiroshima" });
  const yokohamaWithAreas = cityFixture("yokohama", "橫濱", ["港未來", "關內／馬車道", "中華街／元町", "橫濱站"], {
    localName: "横浜", englishName: "Yokohama", role: "extension", parentDestinationId: "tokyo",
  });
  const kamakura = cityFixture("kamakura", "鎌倉", ["鎌倉站／小町通", "長谷", "北鎌倉", "由比濱"], {
    englishName: "Kamakura", role: "extension", parentDestinationId: "tokyo",
  });
  const gyeongju = cityFixture("gyeongju", "慶州", ["皇理團路", "大陵苑", "普門湖", "佛國寺"], {
    localName: "경주", englishName: "Gyeongju", country: "韓國", countryCode: "KR", timezone: "Asia/Seoul", currency: "KRW",
  });
  const jeonju = cityFixture("jeonju", "全州", ["韓屋村", "南部市場", "客理團路", "完山公園"], {
    localName: "전주", englishName: "Jeonju", country: "韓國", countryCode: "KR", timezone: "Asia/Seoul", currency: "KRW",
  });
  const chiangRai = cityFixture("chiang-rai", "清萊", ["鐘樓", "夜市", "河畔", "舊城"], {
    localName: "เชียงราย", englishName: "Chiang Rai", country: "泰國", countryCode: "TH", timezone: "Asia/Bangkok", currency: "THB",
  });
  const daLat = cityFixture("da-lat", "大叻", ["大叻市場", "春香湖", "第三坊", "舊法國區"], {
    localName: "Đà Lạt", englishName: "Da Lat", country: "越南", countryCode: "VN", timezone: "Asia/Ho_Chi_Minh", currency: "VND",
  });
  const hue = cityFixture("hue", "順化", ["皇城", "香江南岸", "東巴市場", "新城區"], {
    localName: "Huế", englishName: "Hue", country: "越南", countryCode: "VN", timezone: "Asia/Ho_Chi_Minh", currency: "VND",
  });
  const nagoya = cityFixture("nagoya", "名古屋", ["名古屋站", "榮", "伏見", "金山"], { englishName: "Nagoya" });
  const cities = {
    tokyo, seoul, "osaka-kyoto": osakaKyoto, taipei,
    taichung, kaohsiung, tainan, kanazawa, hiroshima,
    yokohama: yokohamaWithAreas, kamakura, gyeongju, jeonju,
    "chiang-rai": chiangRai, "da-lat": daLat, hue,
  };
  it.each(decisionDestinationIds.flatMap((id) => locales.map((locale) => [id, locale] as const)))(
    "renders four complete, sourced %s decision cards in %s", (id, locale) => {
    const decisions = destinationDecisions(locale, id)!;
    expect(decisions.areas).toHaveLength(4);
    const { container } = draw({ locale, destination: cities[id as keyof typeof cities] });
    const section = screen.getByRole("region", { name: decisions.title });
    const cards = within(section).getAllByRole("heading", { level: 3 });
    expect(cards.map((heading) => heading.textContent)).toEqual(decisions.areas.map((area) => area.name));
    for (const area of decisions.areas) {
      const card = within(section).getByRole("heading", { name: area.name }).parentElement as HTMLElement;
      expect(within(card).getByText(area.suitable)).toBeTruthy();
      expect(within(card).getByText(area.tradeoff)).toBeTruthy();
      expect(within(card).getByText(area.check)).toBeTruthy();
      expect(area.sources.length).toBeGreaterThan(0);
      for (const source of area.sources) {
        expect(source.url).toMatch(/^https:\/\//);
        expect(within(card).getByRole("link", { name: source.label }).getAttribute("href")).toBe(source.url);
      }
    }
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe(decisions.checkedOn);
  });

  it("covers every destination in the decision data with a test fixture", () => {
    expect([...decisionDestinationIds].sort()).toEqual(Object.keys(cities).sort());
  });

  it.each([
    ["seoul", seoul],
    ["osaka-kyoto", osakaKyoto],
    ["taipei", taipei],
    ["taichung", taichung],
    ["kaohsiung", kaohsiung],
    ["tainan", tainan],
    ["kanazawa", kanazawa],
    ["hiroshima", hiroshima],
    ["yokohama", yokohamaWithAreas],
    ["kamakura", kamakura],
    ["gyeongju", gyeongju],
    ["jeonju", jeonju],
    ["chiang-rai", chiangRai],
    ["da-lat", daLat],
    ["hue", hue],
  ] as const)("shows %s comparisons in place of its catalog area names", (id, city) => {
    draw({ destination: city });
    const decisions = destinationDecisions("zh-TW", id)!;
    const section = screen.getByRole("region", { name: decisions.title });
    expect(within(section).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent))
      .toEqual(city.areas);
    expect(screen.queryByText(copy.areasTitle)).toBeNull();
    expect(screen.queryByRole("region", { name: destinationDecisions("zh-TW", "tokyo")!.title })).toBeNull();
    expect(screen.queryByRole("link", { name: /GO TOKYO/ })).toBeNull();
  });

  it("preserves the catalog area list for other destinations without Tokyo comparisons", () => {
    draw({ destination: nagoya });
    const areas = screen.getByText(copy.areasTitle).parentElement as HTMLElement;
    expect(within(areas).getAllByRole("listitem").map((item) => item.textContent)).toEqual(nagoya.areas);
    expect(destinationDecisions("zh-TW", "nagoya")).toBeNull();
    expect(screen.queryByRole("region", { name: destinationDecisions("zh-TW", "tokyo")!.title })).toBeNull();
    expect(screen.queryByRole("link", { name: /GO TOKYO/ })).toBeNull();
  });

  it("renders fetched published titles and descriptions with internal article links", () => {
    draw({ guides: { ...emptyGuides, articles: [article] } });
    expect(screen.getByRole("link", { name: article.title }).getAttribute("href"))
      .toBe(guideHref(article.kind, article.slug));
    expect(screen.getByText(article.description)).toBeTruthy();
    expect(screen.queryByText(copy.emptyGuides)).toBeNull();
    expect(screen.getByRole("link", { name: copy.guidesHowto }).getAttribute("href"))
      .toBe("/guides/howto?destination=tokyo");
  });

  it.each(locales)("distinguishes empty and unavailable articles in %s without a fallback article", (locale) => {
    const localized = destinationsCopy(locale);
    const { rerender } = draw({ locale });
    expect(screen.getByText(localized.emptyGuides)).toBeTruthy();
    rerender(<DestinationGuide locale={locale} destination={tokyo} hotspotsEnabled places={[]} merchants={[]} related={[]}
      guides={{ articles: [article], next_cursor: null, available: false }} />);
    expect(screen.getByText(localized.unavailableGuides)).toBeTruthy();
    expect(screen.queryByText(localized.emptyGuides)).toBeNull();
    expect(screen.queryByRole("link", { name: article.title })).toBeNull();
    expect(screen.getByRole("link", { name: localized.guidesIntel })).toBeTruthy();
  });

  it("includes decision evidence and article cards in server HTML before partner options", () => {
    const decisions = destinationDecisions("en", "tokyo")!;
    const html = renderToStaticMarkup(<DestinationGuide locale="en" destination={tokyo} hotspotsEnabled places={[]} merchants={[]}
      related={[]} guides={{ ...emptyGuides, articles: [article] }} />);
    const partnerAt = html.indexOf('data-testid="affiliate"');
    expect(partnerAt).toBeGreaterThan(-1);
    expect(html.indexOf(decisions.areas[0].suitable)).toBeGreaterThan(-1);
    expect(html.indexOf(decisions.areas[0].suitable)).toBeLessThan(partnerAt);
    expect(html.indexOf(decisions.areas[0].sources[0].url)).toBeLessThan(partnerAt);
    expect(html.indexOf(article.title)).toBeGreaterThan(-1);
    expect(html.indexOf(article.title)).toBeLessThan(partnerAt);
    expect(html.indexOf(article.description)).toBeLessThan(partnerAt);
  });

  it("marks only destinations with sourced stay decisions as indexable", () => {
    expect(isIndexableDestination("tokyo")).toBe(true);
    expect(isIndexableDestination("kamakura")).toBe(true);
    expect(isIndexableDestination("nagoya")).toBe(false);
    expect(isIndexableDestination("hanoi")).toBe(false);
  });
});
