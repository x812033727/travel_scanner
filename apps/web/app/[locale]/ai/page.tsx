import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AiHubRails, loadAiHubRails } from "@/components/guides/ai-hub-rails";
import { Link } from "@/i18n/navigation";
import { renderTopicHub, topicHubMetadata } from "@/components/guides/topic-hub-page";
import type { Locale } from "@/i18n/routing";
import { AI_HUB_TOPIC } from "@/lib/guides";

type Params = { locale: Locale };
type Search = { cursor?: string; sort?: string };

/** The AI section's hub: the `ai` topic family with its sub-topics, at its own address.
 *  `guideTopicHref("life", "ai")` names this page, so its canonical, its pagination and every
 *  breadcrumb that climbs to the family already point here. */
export async function generateMetadata(
  { params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> },
): Promise<Metadata> {
  const [{ locale }, search] = await Promise.all([params, searchParams]);
  const [hub, t] = await Promise.all([
    topicHubMetadata({ locale, section: "life", topic: AI_HUB_TOPIC, cursor: search.cursor, sort: search.sort }),
    getTranslations({ locale, namespace: "metadata" }),
  ]);
  // Its own title and description rather than the generic "<topic> articles": this is a
  // section's front page, and the one the header names.
  return { ...hub, title: t("aiHubTitle"), description: t("aiHubDescription") };
}

export default async function AiHubPage(
  { params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> },
) {
  const [{ locale }, search] = await Promise.all([params, searchParams]);
  return renderTopicHub(
    { locale, section: "life", topic: AI_HUB_TOPIC, cursor: search.cursor, sort: search.sort },
    async (topics) => {
      const [{ rails, news }, t] = await Promise.all([
        loadAiHubRails(locale, topics),
        getTranslations({ locale, namespace: "common" }),
      ]);
      return (
        <>
        {/* The one place that lists every tutorial series; a series is otherwise reachable
            only from the hub of the topic it belongs to. */}
        <aside className="portal-card-surface mt-8 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-l-4 border-l-[var(--teal)] p-5" data-testid="learn-entry">
          <p className="max-w-2xl leading-7 text-[var(--muted)]">{t("learn.aiLinkLead")}</p>
          <Link className="inline-flex min-h-11 items-center rounded-full bg-[var(--teal)] px-5 text-sm font-bold text-white hover:bg-[var(--teal-dark)]" href="/learn">{t("learn.aiLink")}</Link>
        </aside>
        <AiHubRails
          rails={rails}
          news={news}
          labels={{
            heading: t("guides.aiHubRails"),
            seeAll: t("guides.seeAll"),
            cards: { intel: t("guides.intel"), howto: t("guides.howto"), life: t("guides.life") },
          }}
        />
        </>
      );
    },
  );
}
