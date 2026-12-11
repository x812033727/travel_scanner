import { Link } from "@/i18n/navigation";
import type { SeriesSummary } from "@/lib/guide-series";
import { guideHref, guideTopicHref } from "@/lib/guides";

export type LearnGroup = { topic: string | null; label: string; series: SeriesSummary[] };

export type LearnIndexLabels = {
  /** The chip row that jumps to a group. */
  jump: string;
  /** "{count} lessons", already formatted for one series. */
  lessons: (count: number) => string;
  /** The link under a group to everything else filed under its topic. */
  moreInTopic: (label: string) => string;
  /** The group for series that belong to no topic. */
  other: string;
  empty: string;
};

/**
 * Series in the order the registry lists them, gathered under the topic each belongs to. A
 * topic keeps the place of its first series, so the page reads in the registry's order and
 * a new series never reshuffles the ones above it.
 */
export function groupSeriesByTopic(
  series: readonly SeriesSummary[], topicLabels: ReadonlyMap<string, string>, other: string,
): LearnGroup[] {
  const groups = new Map<string, LearnGroup>();
  for (const item of series) {
    // A topic the locale has no label for is not a group a reader can recognise.
    const topic = item.topic && topicLabels.has(item.topic) ? item.topic : null;
    const key = topic ?? "";
    const group = groups.get(key) ?? { topic, label: topic ? topicLabels.get(topic)! : other, series: [] };
    group.series.push(item);
    groups.set(key, group);
  }
  // Unfiled series read last, whatever the registry order.
  return [...groups.values()].sort((a, b) => Number(a.topic === null) - Number(b.topic === null));
}

/**
 * Every tutorial series on one page. Series used to be reachable only from the hub of the one
 * topic each belongs to, so a reader could not see what the site teaches without visiting
 * seven topic pages (the owner's "scattered" of 2026-12-11).
 */
export function LearnIndex({ groups, labels }: { groups: readonly LearnGroup[]; labels: LearnIndexLabels }) {
  if (!groups.length) return <p className="mt-8 leading-7 text-[var(--muted)]">{labels.empty}</p>;
  const anchor = (group: LearnGroup) => `learn-${group.topic ?? "other"}`;
  return (
    <>
      {groups.length > 1 ? (
        <nav aria-label={labels.jump} className="mt-6 flex flex-wrap gap-2">
          {groups.map((group) => (
            <a key={anchor(group)} href={`#${anchor(group)}`} className="inline-flex min-h-11 items-center rounded-full border border-[var(--line)] px-4 text-sm font-semibold hover:border-[var(--teal)]">
              {group.label}
            </a>
          ))}
        </nav>
      ) : null}
      {groups.map((group) => (
        <section key={anchor(group)} id={anchor(group)} aria-labelledby={`${anchor(group)}-heading`} className="mt-10 scroll-mt-24">
          <h2 id={`${anchor(group)}-heading`} className="portal-section-heading text-2xl font-extrabold tracking-tight">{group.label}</h2>
          <ul className="mt-4 grid gap-4 sm:grid-cols-2">
            {group.series.map((item) => (
              <li key={item.slug} className="portal-card-surface group relative rounded-2xl border-l-4 border-l-[var(--teal)] p-5">
                <h3 className="text-lg font-bold tracking-tight">
                  <Link
                    className="inline-flex min-h-11 items-center text-[var(--ink)] underline-offset-4 after:absolute after:inset-0 after:content-[''] group-hover:text-[var(--teal)] group-hover:underline"
                    href={guideHref(item.hub.kind, item.hub.slug)}
                  >
                    {item.hub.title}
                  </Link>
                </h3>
                {item.hub.description ? <p className="mt-1 text-sm leading-6 text-[var(--muted)]">{item.hub.description}</p> : null}
                {item.entries ? <p className="mt-2 text-sm font-semibold text-[var(--teal-dark)]">{labels.lessons(item.entries)}</p> : null}
              </li>
            ))}
          </ul>
          {group.topic ? (
            <p className="mt-3">
              <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--teal-dark)] underline-offset-4 hover:underline" href={guideTopicHref("life", group.topic)}>
                {labels.moreInTopic(group.label)}
              </Link>
            </p>
          ) : null}
        </section>
      ))}
    </>
  );
}
