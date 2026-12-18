import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { DestinationGuide } from "@/components/destination-guide";
import { SiteHeader } from "@/components/site-header";
import { StructuredData } from "@/components/structured-data";
import { PUBLIC_DESTINATIONS } from "@/components/travel-services/options";
import { routing, type Locale } from "@/i18n/routing";
import { ARTICLE_OG_HEIGHT, ARTICLE_OG_WIDTH, destinationOgImagePath } from "@/lib/article-og";
import { destinationsCopy } from "@/lib/destinations-copy";
import { isIndexableDestination } from "@/lib/destination-decisions";
import { getDestination, getDestinations, getGuideMerchants, getGuidePlaces } from "@/lib/destinations.server";
import { guideHref } from "@/lib/guides";
import { getGuideList } from "@/lib/guides.server";
import { DISCOVER_ROBOTS, localeUrl } from "@/lib/seo";
import { breadcrumbs, itemList, touristDestination } from "@/lib/structured-data";
import { featureEnabled } from "@/lib/site-features";
import { getSiteVisibility } from "@/lib/site-visibility.server";

type Params = { locale: Locale; destinationId: string };

/** Expose enough city guides on the hub page so crawlers reach long-tail travel articles directly. */
export const DESTINATION_GUIDES_LIMIT = 12;

const known = (id: string) => (PUBLIC_DESTINATIONS as readonly string[]).includes(id);

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { locale, destinationId } = await params;
  if (!known(destinationId)) return {};
  const destination = await getDestination(locale, destinationId);
  if (!destination) return {};
  const copy = destinationsCopy(locale);
  const title = copy.guideMetaTitle.replace("{city}", destination.city);
  const description = destination.reason || copy.indexIntro;
  const ogImage = {
    url: destinationOgImagePath(locale, destinationId),
    width: ARTICLE_OG_WIDTH,
    height: ARTICLE_OG_HEIGHT,
    alt: title,
  };
  const indexable = isIndexableDestination(destinationId);
  const canonical = localeUrl(locale, `/destinations/${destinationId}`);
  return {
    title,
    description,
    robots: indexable ? DISCOVER_ROBOTS : { index: false, follow: true },
    ...(!indexable ? { alternates: { canonical } } : {}),
    openGraph: {
      type: "website",
      siteName: "Mokaair",
      url: canonical,
      title,
      description,
      locale: locale.replace("-", "_"),
      ...(indexable
        ? {
            alternateLocale: routing.locales
              .filter((value) => value !== locale)
              .map((value) => value.replace("-", "_")),
          }
        : {}),
      images: [ogImage],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImage],
    },
  };
}

export default async function DestinationGuidePage({ params }: { params: Promise<Params> }) {
  const { locale, destinationId } = await params;
  if (!known(destinationId)) notFound();

  const [all, visibility, nav] = await Promise.all([
    getDestinations(locale),
    getSiteVisibility(),
    getTranslations({ locale, namespace: "navigation" }),
  ]);

  // Two different failures, two different answers. A catalog that could not be read at all is an
  // outage: throwing gives a 5xx, which tells a crawler to come back, where a 404 would invite it
  // to drop a real page and an empty 200 would get one indexed as thin content. A catalog that
  // loaded but does not carry this slug is drift between PUBLIC_DESTINATIONS and the API, and
  // then the destination really is absent, so 404 is the honest answer.
  if (all === null) throw new Error(`Destination catalog unavailable for ${destinationId}`);
  const destination = all.find((row) => row.id === destinationId);
  if (!destination) notFound();
  const hotspotsEnabled = featureEnabled(visibility, "hotspots");
  const [places, merchants, guides] = await Promise.all([
    hotspotsEnabled ? getGuidePlaces(locale, destinationId) : Promise.resolve(null),
    getGuideMerchants(locale, destinationId),
    getGuideList(locale, { section: "travel", destination: destinationId }, DESTINATION_GUIDES_LIMIT),
  ]);

  const copy = destinationsCopy(locale);
  const byId = new Map((all ?? []).map((row) => [row.id, row]));
  const related = [destination.parentDestinationId, ...destination.extensionIds]
    .filter((id): id is string => Boolean(id))
    .map((id) => byId.get(id))
    .filter((row) => row !== undefined);

  return (
    <>
      <SiteHeader />
      <StructuredData
        data={[
          breadcrumbs(locale, [
            { name: nav("home"), path: "/" },
            { name: copy.breadcrumb, path: "/destinations" },
            { name: destination.city, path: `/destinations/${destination.id}` },
          ]),
          touristDestination(locale, {
            name: destination.city,
            path: `/destinations/${destination.id}`,
            description: destination.reason,
            country: destination.country,
            alternateName: [destination.localName, destination.englishName].filter((value): value is string => Boolean(value)),
            center: destination.center,
          }),
          guides.available && guides.articles.length
            ? itemList(
                locale,
                guides.articles.map((article) => ({
                  name: article.title,
                  path: guideHref(article.kind, article.slug),
                })),
                copy.guidesTitle,
              )
            : null,
        ]}
      />
      <DestinationGuide
        locale={locale}
        destination={destination}
        places={places}
        hotspotsEnabled={hotspotsEnabled}
        flightSearchEnabled={featureEnabled(visibility, "flight_search")}
        merchants={merchants}
        related={related}
        guides={guides}
      />
    </>
  );
}
