import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { LearnIndex, groupSeriesByTopic } from "@/components/guides/learn-index";
import { SiteHeader } from "@/components/site-header";
import { StructuredData } from "@/components/structured-data";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";
import { loadGuideTopics, loadSeriesIndex } from "@/lib/guides.server";
import { breadcrumbs } from "@/lib/structured-data";

type Params = { locale: Locale };

const lifeSeries = async (locale: Locale) => (await loadSeriesIndex(locale)).filter((item) => item.section === "life");

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { locale } = await params;
  const [t, series] = await Promise.all([getTranslations({ locale, namespace: "metadata" }), lifeSeries(locale)]);
  return {
    title: t("learnTitle"),
    description: t("learnDescription"),
    // A language with no series published yet has nothing to rank; links are still followed.
    ...(series.length ? {} : { robots: { index: false, follow: true } }),
  };
}

/** Every AI and tech tutorial series the site has published in this language, by topic. */
export default async function LearnPage({ params }: { params: Promise<Params> }) {
  const { locale } = await params;
  const [series, topics, t, nav] = await Promise.all([
    lifeSeries(locale),
    loadGuideTopics(locale, "life"),
    getTranslations({ locale, namespace: "common" }),
    getTranslations({ locale, namespace: "navigation" }),
  ]);
  const groups = groupSeriesByTopic(series, new Map(topics.map((topic) => [topic.slug, topic.label])), t("learn.other"));
  return (
    <>
      <SiteHeader />
      <StructuredData data={[breadcrumbs(locale, [
        { name: nav("home"), path: "/" }, { name: nav("ai"), path: "/ai" }, { name: t("learn.title"), path: "/learn" },
      ])]} />
      <main className="mx-auto max-w-6xl px-5 py-10 md:px-8">
        <header className="portal-hero-shell rounded-3xl p-6 md:p-10">
          <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl md:text-5xl">{t("learn.title")}</h1>
          <p className="mt-4 max-w-2xl text-lg leading-8 text-[var(--muted)]">{t("learn.intro")}</p>
          <p className="mt-4">
            <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--teal-dark)] underline-offset-4 hover:underline" href="/ai">{t("learn.toAi")}</Link>
          </p>
        </header>
        <LearnIndex
          groups={groups}
          labels={{
            jump: t("learn.jump"),
            lessons: (count) => t("learn.lessons", { count }),
            moreInTopic: (label) => t("learn.moreInTopic", { topic: label }),
            other: t("learn.other"),
            empty: t("learn.empty"),
          }}
        />
      </main>
    </>
  );
}
