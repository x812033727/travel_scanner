"use client";

import { useTranslations } from "next-intl";
import { AdminStatusPill } from "@/components/admin-ui";
import { type ProjectSummary, useWhen } from "@/components/admin-video-review-card";
import { DiscussionThread, docSubject } from "@/components/admin-video-thread";

// What the video page and the brand stories read of a series (GET /admin/video-automation/series/<slug>),
// and the story bible of a one-off drama episode, shown on that episode's page as a record. The
// workspace that planned and queued dramas went when the host stopped making them (the owner,
// 2026-12-25; apps/api/app/video_automation/retired.py), so nothing here decides or edits.
type SeriesStatus = "setting" | "outline" | "active" | "paused" | "finished";
type SeriesKind = "series" | "one-off" | "story";
type EpisodeStatus = "planned" | "ready" | "queued" | "started" | "done" | "skipped";
export type SeriesDoc = {
  id: string; kind: "setting" | "outline" | "chapter" | "bible"; chapter_number: number; version: number; body_md: string; body_json: Record<string, unknown>;
  status: "generating" | "review" | "approved" | "rejected"; note: string | null; created_at: string;
};
type SeriesEpisode = {
  number: number; title: string; logline: string; beats: Record<string, unknown>; status: EpisodeStatus; slug: string | null;
  started_at: string | null; finished_at: string | null; video: ProjectSummary | null;
};
export type Series = {
  slug: string; title: string; premise: string; target_minutes: number; status: SeriesStatus; media_usd: number;
  // Absent from an API older than one-offs.
  kind?: SeriesKind;
  docs: SeriesDoc[]; episodes: SeriesEpisode[];
};

/** A one-off's story bible: its text, the data the episode was made from, and the discussion it had. */
export function DocPanel({ slug, doc }: { slug: string; doc: SeriesDoc }) {
  const t = useTranslations("admin.videoSeries");
  const when = useWhen();
  return <details className="rounded-[1.5rem] border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
    <summary className="flex cursor-pointer flex-wrap items-center gap-3">
      <span className="text-lg font-bold">{t("docKinds.bible")}</span>
      {(doc.status === "approved" || doc.status === "rejected") && <AdminStatusPill status={doc.status === "approved" ? "active" : "failed"}>{t(`docStatuses.${doc.status}`)}</AdminStatusPill>}
      <span className="text-sm text-[var(--muted)]">{t("version", { n: doc.version })} · {when(doc.created_at)}</span>
    </summary>
    <div className="mt-4 grid gap-4">
      {doc.note && <p className="rounded-xl bg-[var(--paper)] p-3 text-sm leading-6"><strong>{doc.status === "rejected" ? t("sentBack") : t("docNote")}</strong> {doc.note}</p>}
      <div className="max-h-[40rem] overflow-y-auto whitespace-pre-wrap text-sm leading-7">{doc.body_md}</div>
      <details className="rounded-2xl border border-[var(--line)] p-4"><summary className="cursor-pointer font-bold">{t("readProductionData")}</summary><pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words text-xs leading-6">{JSON.stringify(doc.body_json, null, 2)}</pre></details>
      <DiscussionThread seriesSlug={slug} subject={docSubject(doc.kind, doc.chapter_number)} canManage={false} readOnly />
    </div>
  </details>;
}
