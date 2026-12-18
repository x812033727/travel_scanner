import type { Metadata, ResolvingMetadata } from "next";
import readingStyles from "./news-reading.module.css";
import { headers } from "next/headers";
import { permanentRedirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { SeriesHub } from "./series-hub";
import { LearningHub } from "@/components/codex-learning/hub";
import { HUB_SLUG, learningEntries } from "@/lib/codex-learning";
import { depthCopy } from "@/lib/codex-learning/units";
import { seriesCopy } from "@/lib/guide-series-copy";
import { getGeminiHubReference, getVisibleGeminiSeries, isGeminiSeriesPage, projectGeminiArticle } from "@/lib/gemini-series.server";
import { publishedGeminiSeries } from "@/lib/gemini-series-projection";
import { CONTENTS_MIN_HEADINGS, GuideArticle, type GuideArticleLabels } from "@/components/guides/article";
import { ArticleMobileProgress, ArticleTocRail } from "@/components/guides/article-toc-rail";
import type { GuideCardLabels } from "@/components/guides/card";
import { Breadcrumb } from "@/components/guides/breadcrumb";
import { Backlinks, RELATED_GRID_LIMIT, RelatedGrid } from "@/components/guides/related-grid";
import type { ArticleReference } from "@/lib/guide-series";
import { VideoCard } from "@/components/videos/video-card";
import { getVideos } from "@/lib/videos.server";
import { TravelCrosslinks, type TravelCrosslinksLabels } from "@/components/guides/travel-crosslinks";
import { SiteHeader } from "@/components/site-header";
import { PUBLIC_DESTINATIONS } from "@/components/travel-services/options";
import { StructuredData } from "@/components/structured-data";
import { Link } from "@/i18n/navigation";
import { localeLabels, type Locale } from "@/i18n/routing";
import { citiesForCountry, destinationSeeds, type CatalogTranslator } from "@/lib/destinations";
import { contentBlockLink } from "@/lib/content-blocks";
import { guideAffiliateDestination } from "@/lib/guide-affiliate";
import { splitArticleExtras, guideTopicHref, guideSection,
  guideHeadings, guideHref, guideListHref, isGuideHero, isIndexableGuideLocale, isNewsTopic, isSyntheticNewsArtwork,
  isSyntheticNewsBlock, readingMinutes, visibleGuideHero,
  type GuideArticleState, type GuideKind, type GuideSummary, type PublishedGuide,
} from "@/lib/guides";
import { getAdsenseSlot } from "@/lib/adsense.server";
import * as guidesServer from "@/lib/guides.server";
import { getGuideTopics, getGuideArticle, getGuideList, getGuideSeries } from "@/lib/guides.server";
import { ARTICLE_OG_HEIGHT, ARTICLE_OG_WIDTH, articleOgImagePath } from "@/lib/article-og";
import { DISCOVER_ROBOTS, localeUrl } from "@/lib/seo";
import { bodyVideos, faqPage, definedTerm, breadcrumbs, guideArticle, howTo, videoObject, type Crumb } from "@/lib/structured-data";

/**
 * The one article page, shared by `/guides/[kind]/[slug]` and `/life/[slug]`.
 *
 * Next forbids extra named exports from a `page.tsx`, so the metadata and the screen live
 * here and each route is a thin shell that fixes the kind. Everything section-specific --
 * the breadcrumb trail, the listing to return to, the crosslinks under a lifestyle article --
 * keys off `kind`, never off the URL, and the loader refuses a body whose kind differs from
 * the route's, so one article can only ever render at one address.
 */
export type GuideArticleRoute = { locale: Locale; kind: GuideKind; slug: string };

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** How many related articles end a travel article; past three it stops being a pick. */
export const RELATED_ARTICLE_LIMIT = 3;

const RAIL_TRENDING_LIMIT = 5;

const openGraphLocale: Record<Locale, string> = {
  en: "en_US", ja: "ja_JP", ko: "ko_KR", "zh-TW": "zh_TW", "zh-CN": "zh_CN",
};

/** The listing an article belongs to: the heading readers return to, and its URL. */
function listingOf(kind: GuideKind, t: Translate): Crumb {
  const name = kind === "life"
    ? t("guides.lifeHubTitle")
    : kind === "intel" ? t("guides.intelTitle") : t("guides.howtoTitle");
  return { name, path: guideListHref(kind) };
}

function articleSection(state: GuideArticleState, listingName: string): string {
  if (!state.news_date) return listingName;
  const section = guideSection(state.kind);
  return state.topics.find((topic) => topic.label.trim() && isNewsTopic(section, topic.slug))?.label ?? listingName;
}

const genericImageAlt = /^(?:image|photo|screenshot|illustration|圖片|图片|照片|截圖|截图|示意圖|示意图|画像|写真|スクリーンショット|이미지|사진|스크린샷)$/iu;

function articlePreviewImage(document: PublishedGuide, newsDate: GuideArticleState["news_date"]) {
  const hero = visibleGuideHero(document.hero);
  if (hero || !newsDate) return hero;

  // An authored body image can supply a landscape share card while staying beside its explanation.
  // isGuideHero applies the same local path, raster format and stored-dimension checks as an actual cover.
  for (const block of document.blocks) {
    if (block.type !== "image" || !isGuideHero(block) || isSyntheticNewsArtwork(block)) continue;
    const alt = block.alt.trim();
    if (alt && !genericImageAlt.test(alt) && !block.src.endsWith(`/${alt}`)
      && block.width >= 1200 && block.height >= 630 && block.width > block.height) {
      return block;
    }
  }
  return null;
}

/**
 * A slug is lowercase, and one article has one URL. An inbound link that capitalised it
 * (`/guides/howto/Narita-To-Tokyo`) is sent to the canonical address for good rather than
 * answered with the "temporarily unavailable" notice the loader's identity guard would
 * otherwise produce: the article is live, only the address was wrong. `guideHref` builds
 * the locale-less path; the `Link`-less redirect needs the locale on it. The query string
 * goes along, so a campaign-tagged link that capitalised the slug keeps its tags.
 */
async function canonicalSlugOrRedirect({ locale, kind, slug }: GuideArticleRoute): Promise<void> {
  const canonical = slug.toLowerCase();
  if (canonical === slug) return;
  // proxy.ts writes this header from the request's own URL on every page request.
  const requested = (await headers()).get("x-travel-pathname") || "";
  const query = requested.includes("?") ? requested.slice(requested.indexOf("?")) : "";
  permanentRedirect(`/${locale}${guideHref(kind, canonical)}${query}`);
}

export async function guideArticleMetadata(
  { locale, kind, slug }: GuideArticleRoute, parent?: ResolvingMetadata,
): Promise<Metadata> {
  await canonicalSlugOrRedirect({ locale, kind, slug });
  const [state, t] = await Promise.all([
    getGuideArticle(kind, slug, locale),
    getTranslations({ locale, namespace: "common" }),
  ]);
  const path = guideHref(kind, slug);
  const canonical = localeUrl(locale, path);
  if (state.status !== "published" || !state.document) {
    return {
      title: t("guides.unavailableTitle"),
      description: t(state.status === "unpublished" ? "guides.notTranslated" : "guides.unavailable"),
      robots: { index: false },
      alternates: { canonical },
    };
  }
  // Each locale publishes independently, and lifestyle indexing is restricted to high-value
  // zh-TW content, so advertise hreflang only for locales that are both published and indexable.
  const sourceCount = state.document.sources.length;
  const indexable = isIndexableGuideLocale(kind, locale, state.news_date, slug, sourceCount);
  const indexableLocales = state.published_locales.filter((value) =>
    isIndexableGuideLocale(kind, value, state.news_date, slug, sourceCount),
  );
  const languages = Object.fromEntries(indexableLocales.map((value) => [value, localeUrl(value, path)]));
  const alternateLocale = indexableLocales.filter((value) => value !== locale).map((value) => openGraphLocale[value]);
  const { document } = state;
  const { title, description } = document;
  const image = articlePreviewImage(document, state.news_date);
  // Next replaces the entire social object. Articles without bespoke editorial photography
  // receive a dedicated 1200x630 card carrying their own headline and topic badge for Google
  // Discover and social sharing instead of repeating the site-wide /og.png logo.
  const inherited = (await parent)?.openGraph;
  const images = image
    ? [{ url: image.src, width: image.width, height: image.height, alt: image.alt }]
    : [{ url: articleOgImagePath(locale, kind, slug), width: ARTICLE_OG_WIDTH, height: ARTICLE_OG_HEIGHT, alt: title }];
  const tags = state.topics.map((topic) => topic.label).filter(Boolean);
  return {
    title,
    description,
    robots: indexable ? DISCOVER_ROBOTS : { index: false, follow: true },
    alternates: {
      canonical,
      ...(indexable
        ? {
            languages: {
              ...languages,
              ...(indexableLocales.includes("en") ? { "x-default": localeUrl("en", path) } : {}),
            },
          }
        : {}),
    },
    openGraph: {
      type: "article",
      url: canonical,
      title,
      description,
      siteName: inherited?.siteName ?? "Mokaair",
      locale: openGraphLocale[locale],
      alternateLocale,
      section: articleSection(state, listingOf(kind, t).name),
      ...(tags.length ? { tags } : {}),
      publishedTime: document.published_at,
      modifiedTime: document.modified_at ?? document.published_at,
      images,
    },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

/**
 * The destinations a lifestyle article hands the reader on to: the cities of the country its
 * destination points at. A destination outside the catalogue gives no row rather than one city
 * of every country. The renderer caps the count.
 */
function crosslinkCities(destinationId: string, tc: CatalogTranslator): { id: string; name: string }[] {
  const catalogId = guideAffiliateDestination(destinationId);
  const country = destinationSeeds.find((seed) => seed.id === catalogId)?.country;
  return country ? citiesForCountry(country, tc).map(({ id, name }) => ({ id, name })) : [];
}

/**
 * The handover from a lifestyle article to the travel section, and only from one whose editor
 * named a destination: the travel guides about that destination and its country's cities. An
 * AI, tech or finance article names none, and the site's newest travel guides have nothing to
 * do with it, so it ends with its own related reading instead.
 */
async function travelCrosslinks(
  locale: Locale, destinationId: string | null, labels: TravelCrosslinksLabels,
): Promise<ReactNode> {
  if (!destinationId) return null;
  // The same `search.catalog` translator the home page hands to `citiesForCountry`, so a
  // city is named here exactly as it is on the destination rail.
  const [travel, tc] = await Promise.all([
    getGuideList(locale, { section: "travel", destination: destinationId }, 3),
    getTranslations({ locale, namespace: "search.catalog" }),
  ]);
  return <TravelCrosslinks articles={travel.articles} cities={crosslinkCities(destinationId, tc)} labels={labels} />;
}

/**
 * What ends a travel article: up to three other travel articles about the same destination,
 * topped up from the article's first topic when the city has too few. Never the article
 * itself, never a lifestyle article, and nothing at all when there is nothing to show.
 */
async function relatedTravel(
  locale: Locale, state: GuideArticleState, labels: TravelCrosslinksLabels,
): Promise<ReactNode> {
  const own = `${state.kind}:${state.slug}`;
  const key = (article: GuideSummary) => `${article.kind}:${article.slug}`;
  const picks: GuideSummary[] = [];
  const take = (articles: GuideSummary[]) => {
    for (const article of articles) {
      if (key(article) !== own && !picks.some((pick) => key(pick) === key(article))) picks.push(article);
    }
  };
  if (state.destination_id) {
    take((await getGuideList(locale, { section: "travel", destination: state.destination_id }, RELATED_ARTICLE_LIMIT + 1)).articles);
  }
  if (picks.length < RELATED_ARTICLE_LIMIT && state.topics[0]) {
    take((await getGuideList(locale, { section: "travel", topic: state.topics[0].slug }, RELATED_ARTICLE_LIMIT + 1)).articles);
  }
  const shown = picks.slice(0, RELATED_ARTICLE_LIMIT);
  return shown.length ? <TravelCrosslinks articles={shown} cities={[]} labels={labels} /> : null;
}

/**
 * Fallback related reading for a standalone lifestyle article when the API sent no ranked
 * `related` list: up to three other lifestyle articles from its primary topic, topped up from
 * the lifestyle section. Series pages keep their own chapter navigation untouched.
 */
async function relatedLife(
  locale: Locale,
  state: GuideArticleState,
  excludeSlugs: readonly string[],
): Promise<ArticleReference[]> {
  const own = `${state.kind}:${state.slug}`;
  const excluded = new Set(excludeSlugs);
  const key = (article: GuideSummary) => `${article.kind}:${article.slug}`;
  const picks: GuideSummary[] = [];
  const take = (articles: GuideSummary[]) => {
    for (const article of articles) {
      if (
        article.kind === "life"
        && key(article) !== own
        && !excluded.has(article.slug)
        && !picks.some((pick) => key(pick) === key(article))
      ) {
        picks.push(article);
      }
    }
  };
  if (state.topics[0]) {
    take((await getGuideList(locale, { section: "life", kind: "life", topic: state.topics[0].slug }, RELATED_ARTICLE_LIMIT + 1)).articles);
  }
  if (picks.length < RELATED_ARTICLE_LIMIT) {
    take((await getGuideList(locale, { section: "life", kind: "life" }, RELATED_ARTICLE_LIMIT + 1)).articles);
  }
  return picks.slice(0, RELATED_ARTICLE_LIMIT).map((article) => ({
    kind: article.kind,
    slug: article.slug,
    title: article.title,
    description: article.description,
  }));
}

export async function renderGuideArticle({ locale, kind, slug }: GuideArticleRoute) {
  await canonicalSlugOrRedirect({ locale, kind, slug });
  const [rawState, t, nav, ts] = await Promise.all([
    getGuideArticle(kind, slug, locale),
    getTranslations({ locale, namespace: "common" }),
    getTranslations({ locale, namespace: "navigation" }),
    getTranslations({ locale, namespace: "travelServices" }),
  ]);
  const hubReference = getGeminiHubReference(locale);
  const belongsToGemini = rawState.status === "published" && Boolean(rawState.document) && isGeminiSeriesPage(slug, locale, kind);
  const geminiHub = belongsToGemini && hubReference ? (slug === hubReference.slug ? rawState : await getGuideArticle("life", hubReference.slug, locale)) : null;
  const geminiHubPublished = geminiHub?.status === "published" && Boolean(geminiHub.document);
  const geminiApiSeries = belongsToGemini && geminiHubPublished ? await getGuideSeries("gemini", locale) : null;
  const projectedGemini = belongsToGemini ? getVisibleGeminiSeries({ locale, hubPublished: geminiHubPublished }) : null;
  const geminiSeries = projectedGemini && geminiApiSeries?.hub.slug === projectedGemini.hubSlug
    ? publishedGeminiSeries(projectedGemini, geminiApiSeries.entries)
    : null;
  const state = projectGeminiArticle(rawState, geminiSeries);
  const listing = listingOf(kind, t);

  if (state.status !== "published" || !state.document) {
    const others = state.published_locales.filter((value) => value !== locale);
    return (
      <>
        <SiteHeader />
        <main className="mx-auto max-w-3xl px-5 py-10 md:py-14">
          <div className="rounded-3xl border border-[var(--line)] bg-[var(--surface)] p-6 shadow-[var(--shadow-sm)] md:p-8">
            <h1 className="text-3xl font-bold tracking-tight">{t("guides.unavailableTitle")}</h1>
            <p role={state.status === "unavailable" ? "alert" : "status"} className="mt-4 leading-8 text-[var(--muted)]">
              {t(state.status === "unpublished" ? "guides.notTranslated" : "guides.unavailable")}
            </p>
            {others.length ? (
              <ul className="mt-5 flex flex-wrap gap-2.5">
                {others.map((value) => (
                  <li key={value}>
                    <a className="inline-flex min-h-11 items-center rounded-full border border-[var(--line)] bg-[var(--paper)]/70 px-4 text-sm font-semibold text-[var(--teal)] transition-colors hover:border-[var(--teal)] hover:bg-[var(--teal-soft)]" href={`/${value}${guideHref(kind, slug)}`} hrefLang={value}>
                      {localeLabels[value]}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-6">
              <Link className="inline-flex min-h-11 items-center rounded-full border border-[var(--line)] bg-[var(--paper)]/70 px-5 text-sm font-semibold text-[var(--teal)] transition-colors hover:border-[var(--teal)] hover:bg-[var(--teal-soft)]" href={listing.path}>
                {listing.name}
              </Link>
            </p>
          </div>
        </main>
      </>
    );
  }

  // Read only past the guard above: an unavailable or untranslated article is a "no content"
  // screen, which the programme policies forbid carrying ads, so it never even asks.
  const adsense = await getAdsenseSlot();
  const kindLabels = { intel: t("guides.intel"), howto: t("guides.howto"), life: t("guides.life") };
  // A card is labelled by its section and nothing else, so the kind labels are the whole set.
  const card: GuideCardLabels = kindLabels;
  const isCodexHub = kind === "life" && slug === HUB_SLUG;
  const isHub = isCodexHub || Boolean(state.series && !state.series.current && state.series.hub.slug === slug);
  const isNewsReading = Boolean(state.news_date && !isHub && !state.series && !geminiSeries);
  const section = guideSection(kind);
  const topic = state.topics[0];
  // What to read next comes from the API's ranked list when it has one (the editor's picks,
  // then the nearest neighbours); a lesson's own related lessons are already listed by the
  // series navigation just above and are not repeated. Standalone lifestyle articles without
  // ranked neighbours fall back to same-topic/same-section lifestyle articles. A lifestyle
  // article that names a destination keeps the travel handover after it; a travel article's
  // list replaces the same-city cards it used to end with, which an API without the list still supplies.
  const seriesRelated = (state.series?.related ?? []).map((item) => item.slug);
  const apiRelated = (state.related ?? []).filter((item) => !seriesRelated.includes(item.slug));
  const gridItems = apiRelated.length
    ? apiRelated.slice(0, RELATED_GRID_LIMIT)
    : kind === "life" && !isHub && !state.series && !geminiSeries
      ? await relatedLife(locale, state, seriesRelated)
      : [];
  const grid = gridItems.length
    ? <RelatedGrid layout={isNewsReading ? "news" : undefined} heading={t("guides.relatedSameTopic")} items={gridItems} kindLabels={kindLabels} />
    : null;
  const cited = state.backlinks?.length ? <Backlinks heading={t("guides.citedBy")} items={state.backlinks} /> : null;
  const handover = kind === "life"
    ? await travelCrosslinks(locale, state.destination_id, {
      relatedTravel: t("guides.relatedTravel"),
      relatedDestinations: t("guides.relatedDestinations"),
      card,
    })
    : grid ? null : await relatedTravel(locale, state, {
      relatedTravel: t("guides.related"),
      relatedDestinations: t("guides.relatedDestinations"),
      card,
    });
  // The videos that retell this article, newest first, so a reader who would rather watch
  // finds them where they finished reading. An unreachable video list is no block at all.
  const videos = (await getVideos(locale, { guide: slug }, 2)).videos;
  const date = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" });
  const watch = videos.length ? (
    <section aria-labelledby="article-videos" className="mt-10" data-testid="article-videos">
      <h2 id="article-videos" className="text-2xl font-bold tracking-tight">{t("videos.articleHeading")}</h2>
      <ul className="mt-4 grid gap-5 sm:grid-cols-2">
        {videos.map((video) => (
          <VideoCard
            key={video.slug}
            video={{ ...video, source_guide: null }}
            date={date.format(new Date(video.published_at))}
            labels={{ play: t("videos.play", { title: video.title }), watchOnYoutube: t("videos.watchOnYoutube"), readArticle: t("videos.readArticle") }}
          />
        ))}
      </ul>
    </section>
  ) : null;
  const related = watch || grid || cited || handover ? <>{watch}{grid}{cited}{handover}</> : null;
  // Travel articles sit under the guides hub and then their kind; a lifestyle article sits
  // directly under `/life`, which is both its hub and its only listing. Then the article's
  // first topic: its parent hub and its own hub for a sub-topic, its own hub otherwise. The
  // vocabulary read is what names a parent (the state carries only the parent's slug); when
  // it is unavailable the topic still gets its crumb, its parent does not.
  const trail: Crumb[] = kind === "life"
    ? [{ name: nav("home"), path: "/" }, listing]
    : [{ name: nav("home"), path: "/" }, { name: t("guides.hubTitle"), path: "/guides" }, listing];
  if (topic) {
    const vocabulary = await getGuideTopics(locale, section);
    const parentSlug = topic.parent ?? vocabulary.find((item) => item.slug === topic.slug)?.parent ?? null;
    const parent = parentSlug ? vocabulary.find((item) => item.slug === parentSlug) ?? null : null;
    if (parent) trail.push({ name: parent.label, path: guideTopicHref(section, parent.slug) });
    trail.push({ name: topic.label, path: guideTopicHref(section, topic.slug) });
  }
  const authoredBlocks = state.document.blocks.filter((block) => !isSyntheticNewsBlock(block));
  const extras = splitArticleExtras(authoredBlocks);
  const labels: GuideArticleLabels = {
    ...kindLabels,
    publishedOn: t("guides.publishedOn"),
    updated: t("guides.updated"),
    sources: t("guides.sources"),
    checkedOn: t("guides.checkedOn"),
    sourcesProvenance: t("guides.sourcesProvenance"),
    editorial: {
      byline: t("guides.editorialByline"),
      heading: t("guides.editorialHeading"),
      bio: t("guides.editorialBio"),
      aboutLink: t("guides.editorialAboutLink"),
      contactLink: t("guides.editorialContactLink"),
      youtubeLink: t("guides.editorialYoutubeLink"),
    },
    destination: t("guides.destination"),
    contents: state.series?.current ? seriesCopy(locale).contents : t("guides.contents"),
    adLabel: t("guides.adLabel"),
    disclosure: ts("disclosure"),
    partnerDisclosure: t("guides.partnerDisclosure"),
    partner: { badge: t("guides.partnerBadge"), newTab: ts("newTab") },
    blocks: {
      imageCredit: t("guides.imageCredit"), imageDescription: t("guides.imageDescriptionToggle"),
      viewOriginalImage: state.news_date ? t("guides.viewOriginalImage") : undefined,
      tip: t("guides.calloutTip"), warning: t("guides.calloutWarning"), info: t("guides.calloutInfo"),
      step: t("guides.stepLabel"), pros: t("guides.prosLabel"), cons: t("guides.consLabel"), playVideo: t("guides.playVideo"),
    },
    term: { card: t("guides.termCard"), readMore: t("guides.termReadMore") },
    summary: t("guides.summary"),
    summaryMore: isNewsReading && extras.summary && extras.summary.items.length > 1
      ? t("guides.summaryMore", { count: extras.summary.items.length - 1 }) : undefined,
    faq: t("guides.faq"),
    support: { text: t("guides.supportText"), action: t("guides.supportAction"), newTab: ts("newTab") },
  };
  const image = articlePreviewImage(state.document, state.news_date);
  const copy = seriesCopy(locale);
  labels.blocks.code = copy;
  const useApiDirectory = isHub && !geminiSeries;
  const excludedTrendingKeys = new Set<string>([
    `${kind}:${slug}`,
    ...(state.series?.related ?? []).map((item) => `${item.kind}:${item.slug}`),
    ...(state.series?.previous ? [`${state.series.previous.kind}:${state.series.previous.slug}`] : []),
    ...(state.series?.next ? [`${state.series.next.kind}:${state.series.next.slug}`] : []),
    ...(state.series?.hub ? [`${state.series.hub.kind}:${state.series.hub.slug}`] : []),
    ...gridItems.map((item) => `${item.kind}:${item.slug}`),
  ]);
  const fetchRailTrending = async (): Promise<GuideSummary[]> => {
    if (isHub) return [];
    try {
      if (typeof guidesServer.getTrendingGuides !== "function") return [];
      const picks: GuideSummary[] = [];
      const seen = new Set<string>(excludedTrendingKeys);
      const collect = (articles: unknown) => {
        if (!Array.isArray(articles)) return;
        for (const item of articles as GuideSummary[]) {
          const itemKey = `${item.kind}:${item.slug}`;
          if (guideSection(item.kind) !== section || seen.has(itemKey)) continue;
          seen.add(itemKey);
          picks.push(item);
          if (picks.length >= RAIL_TRENDING_LIMIT) break;
        }
      };
      if (topic) {
        const topical = await guidesServer.getTrendingGuides(locale, { section, topic: topic.slug }, 8);
        collect(topical?.articles);
      }
      if (picks.length < RAIL_TRENDING_LIMIT) {
        const sectional = await guidesServer.getTrendingGuides(locale, { section }, 10);
        collect(sectional?.articles);
      }
      return picks;
    } catch {
      return [];
    }
  };
  const [series, railTrending] = await Promise.all([
    useApiDirectory ? getGuideSeries(isCodexHub ? "codex" : state.series!.slug, locale) : Promise.resolve(null),
    fetchRailTrending(),
  ]);
  if (state.series?.current) trail.push({ name: state.series.hub.title, path: guideHref(state.series.hub.kind, state.series.hub.slug) });
  const headings = guideHeadings(extras.blocks);
  const hasDesktopToc = !isHub && (Boolean(state.series?.current) || headings.length >= CONTENTS_MIN_HEADINGS);
  const hasDesktopRail = !isHub && (hasDesktopToc || railTrending.length > 0);
  const elevateReadingSheet = !isHub;
  const canonicalUrl = localeUrl(locale, guideHref(kind, slug));
  const seriesDirectory = isCodexHub
    ? <LearningHub locale={locale} entries={learningEntries(locale, series?.entries ?? [])} available={Boolean(series)} />
    : useApiDirectory
      ? series
        ? <SeriesHub series={series} />
        : <div role="alert"><p>{copy.unavailable}</p><a href={`/${locale}${guideHref(kind, slug)}`} className="inline-flex min-h-11 items-center underline">{copy.retry}</a></div>
      : null;

  const moveTrendingBelow = isNewsReading && hasDesktopToc;
  const trendingSection = railTrending.length > 0 ? (
    <section
      aria-label={nav("searchTrending")}
      className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 shadow-[var(--shadow-sm)] sm:p-5"
    >
      <h2 className="portal-section-heading text-sm font-extrabold uppercase tracking-wider text-[var(--teal-dark)]">
        {nav("searchTrending")}
      </h2>
      <ol className="mt-3 divide-y divide-[var(--line)] text-sm leading-6">
        {railTrending.map((item, index) => {
          const rankClass = index === 0
            ? "bg-[var(--teal-fill)] text-[var(--primary-text)]"
            : index < 3
              ? "bg-[var(--coral-soft)] text-[var(--coral)]"
              : "border border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]";
          return (
            <li
              key={`${item.kind}:${item.slug}`}
              className="group relative -mx-2 flex items-start gap-2.5 rounded-xl px-2 py-2.5 transition-colors hover:bg-[var(--paper)]/70"
            >
              <span
                aria-hidden
                className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md font-mono text-[length:var(--text-xs)] font-extrabold tabular-nums ${rankClass}`}
              >
                {index + 1}
              </span>
              <div className="min-w-0">
                <Link
                  href={guideHref(item.kind, item.slug)}
                  className="line-clamp-2 font-semibold text-[var(--ink)] underline-offset-4 after:absolute after:inset-0 after:content-[''] group-hover:text-[var(--teal)] group-hover:underline"
                >
                  {item.title}
                </Link>
                {item.topics[0] ? (
                  <span className="mt-0.5 block text-[length:var(--text-xs)] text-[var(--muted)]">
                    {item.topics[0].label}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  ) : null;
  const sideRail = hasDesktopRail ? (
    <aside
      className={railTrending.length > 0 && !moveTrendingBelow
        ? "min-w-0 space-y-5 lg:sticky lg:top-24"
        : "hidden lg:sticky lg:top-24 lg:block lg:space-y-5"}
    >
      {hasDesktopToc ? (
        <ArticleTocRail
          key={canonicalUrl}
          newsReading={isNewsReading}
          headings={headings}
          contentsLabel={labels.contents}
          backToTopLabel={t("guides.backToTop")}
          progressLabel={t("guides.readingProgress")}
          seriesBackHref={state.series?.current ? `/${locale}${guideHref(state.series.hub.kind, state.series.hub.slug)}` : null}
          seriesBackLabel={state.series?.current ? copy.back : null}
        />
      ) : null}
      {moveTrendingBelow ? null : trendingSection}
    </aside>
  ) : null;

  return (
    <>
      <SiteHeader />
      {!isHub ? (
        <ArticleMobileProgress
          key={canonicalUrl}
          newsReading={isNewsReading}
          backToTopLabel={t("guides.backToTop")}
          headings={headings.length >= CONTENTS_MIN_HEADINGS ? headings : undefined}
          contentsLabel={labels.contents}
          closeLabel={t("guides.closeContents")}
        />
      ) : null}
      <StructuredData
        data={[
          breadcrumbs(locale, [...trail, { name: state.document.title, path: guideHref(kind, slug) }]),
          // The editor's questions, and the glossary entry, as their own graphs: each is
          // present exactly when the page shows the thing it describes.
          extras.faq ? faqPage(locale, guideHref(kind, slug), extras.faq.items) : null,
          howTo(locale, {
            path: guideHref(kind, slug), title: state.document.title,
            description: state.document.description, blocks: state.document.blocks,
          }),
          ...bodyVideos(state.document.blocks).map((video) => videoObject(locale, {
            slug: video.youtubeVideoId, title: video.title, youtubeVideoId: video.youtubeVideoId,
            publishedAt: video.publishedAt, description: video.description,
            pagePath: guideHref(kind, slug), articlePath: guideHref(kind, slug),
          })),
          state.term_set
            ? definedTerm(locale, {
              path: guideHref(kind, slug),
              name: state.document.title,
              description: state.document.description,
              aliases: state.aliases,
              set: { name: state.term_set.title, path: guideHref(state.term_set.kind, state.term_set.slug) },
            })
            : null,
          // Honest because this page renders every part of it: the headline, the body, the
          // publication date, the topic chips, the reading time, and the source list with the
          // date each entry was checked. `guideArticle` records what is deliberately left out.
          guideArticle(locale, {
            path: guideHref(kind, slug),
            title: state.document.title,
            description: state.document.description,
            publishedAt: state.document.published_at,
            modifiedAt: state.document.modified_at,
            newsDate: state.news_date,
            hero: image ?? { src: articleOgImagePath(locale, kind, slug), width: ARTICLE_OG_WIDTH, height: ARTICLE_OG_HEIGHT },
            section: articleSection(state, listing.name),
            keywords: state.topics.map((topic) => topic.label),
            // Only an id with a destination page behind it. Every id in the corpus has one
            // today, but the graph may not be the thing that finds out when one stops.
            destination: state.destination_id && state.destination_label
              && (PUBLIC_DESTINATIONS as readonly string[]).includes(state.destination_id)
              ? { name: state.destination_label, path: `/destinations/${state.destination_id}` }
              : null,
            // Through the same sanitizer the source list below is drawn with, so the graph can
            // never name a source the page itself refused to link.
            references: state.document.sources.flatMap((source) => {
              const href = contentBlockLink(source.url);
              return href ? [{ title: source.title, url: href, checkedOn: source.checked_on }] : [];
            }),
            minutes: readingMinutes(state.document),
            abstract: extras.summary?.items ?? null,
            collection: isHub,
            entries: series?.entries.map((item) => ({ name: item.title, path: guideHref(item.kind, item.slug) })),
            partOfSeries: state.series?.current
              ? { name: state.series.hub.title, path: guideHref(state.series.hub.kind, state.series.hub.slug) }
              : null,
          }),
          ...videos.map((video) => videoObject(locale, {
            slug: video.slug,
            title: video.title,
            youtubeVideoId: video.youtube_video_id,
            publishedAt: video.published_at,
            description: state.document!.description,
            articlePath: guideHref(kind, slug),
            pagePath: guideHref(kind, slug),
          })),
        ]}
      />
      <main data-news-rail={isNewsReading && hasDesktopRail || undefined} className={isNewsReading ? readingStyles.reading : `mx-auto px-5 py-6 sm:py-8 md:py-12 ${isHub || state.series || hasDesktopRail ? "max-w-6xl" : "max-w-3xl"}`}>
        <Breadcrumb compact={isNewsReading} trail={trail} current={state.document.title} label={t("guides.breadcrumb")} />
        <div className={!isNewsReading && hasDesktopRail ? "grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_17.5rem] lg:items-start lg:gap-8" : ""}>
          <div
            className={!isNewsReading && elevateReadingSheet
              ? "min-w-0 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-5 shadow-[var(--shadow-sm)] sm:rounded-3xl sm:p-7 md:p-10"
              : "min-w-0"}
          >
            <GuideArticle
              geminiSeries={geminiSeries}
              state={{ ...state, document: state.document }}
              related={related}
              readingTime={t("guides.readingTime", { minutes: state.series?.current?.minutes ?? readingMinutes(state.document) })
                + (state.series?.current?.operation_minutes ? ` · ${depthCopy(locale).practice} ${state.series.current.operation_minutes} ${copy.minutes}` : "")}
              labels={labels}
              adsense={adsense}
              seriesHub={seriesDirectory}
              newsRail={isNewsReading ? sideRail : undefined}
              sidebarToc={hasDesktopToc}
              constrainDiagrams={elevateReadingSheet || hasDesktopRail}
              share={!isHub ? {
                url: canonicalUrl,
                labels: {
                  shareLabel: t("guides.shareLabel"),
                  copyLink: t("guides.copyLink"),
                  linkCopied: t("guides.linkCopied"),
                  shareLine: t("guides.shareLine"),
                  shareThreads: t("guides.shareThreads"),
                  shareFacebook: t("guides.shareFacebook"),
                  shareX: t("guides.shareX"),
                  shareSystem: t("guides.shareSystem"),
                  sharePrompt: t("guides.sharePrompt"),
                },
              } : undefined}
            />
          </div>
          {isNewsReading ? null : sideRail}
        </div>
        {moveTrendingBelow && trendingSection ? (
          <aside className={readingStyles.trending}>{trendingSection}</aside>
        ) : null}
        <p className="mt-8">
          <Link
            className="inline-flex min-h-11 items-center rounded-full border border-[var(--line)] bg-[var(--surface)] px-5 py-2 text-sm font-semibold text-[var(--teal)] shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--teal)] hover:bg-[var(--teal-soft)]"
            href={listing.path}
          >
            {listing.name}
          </Link>
        </p>
      </main>
    </>
  );
}
