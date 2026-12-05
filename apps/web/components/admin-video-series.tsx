"use client";

import { ArrowLeft, BookOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAdminActionGuard } from "@/components/admin-action-guard";
import { AdminEmptyState, AdminErrorState, AdminStatusPill } from "@/components/admin-ui";
import { AdminVideoDramaSettings } from "@/components/admin-video-drama-settings";
import { CompilationDownload, control, list, type ProjectSummary, record, text, useRefresh, useWhen } from "@/components/admin-video-review-card";
import { imageModelOptions, mediaProviderLabels, type MediaOptions, type VideoSettingsView } from "@/components/admin-video-settings";
import { AdminVideoStorySeries, StorySeriesPage } from "@/components/admin-video-stories";
import { DiscussionThread, docSubject, type ThreadMessage } from "@/components/admin-video-thread";
import { Button } from "@/components/community/ui";
import { Link } from "@/i18n/navigation";
import { useAdminQueryValue } from "@/lib/admin-workspace-navigation";
import { api } from "@/lib/api";
import { isExplainerPreset, PRESET_IMAGE_MODEL } from "@/lib/video-presets";

// The drama tab of /admin/videos (docs/videos/SERIES.md): a long series is planned document by
// document (the setting book, the whole-series outline, each chapter's detailed outline), each
// approved here, and made episode by episode; every episode is a video of its own with the usual
// review cards, reached from the episode table. A one-off episode (docs/videos/DRAMA-FLOW.md,
// section 2) is a series of one episode whose only document is its story bible; the form files one
// and the list shows them apart. Every document carries a discussion thread (section 3). A brand-story
// series (docs/videos/STORY.md) has no documents: its list and its page are admin-video-stories.tsx.
type SeriesStatus = "setting" | "outline" | "active" | "paused" | "finished";
type SeriesKind = "series" | "one-off" | "story";
type DocKind = "setting" | "outline" | "chapter" | "bible";
type DocStatus = "generating" | "review" | "approved" | "rejected";
type EpisodeStatus = "planned" | "ready" | "queued" | "started" | "done" | "skipped";
export type SeriesDoc = {
  needs_reconciliation?: boolean;
  id: string; kind: DocKind; chapter_number: number; version: number; body_md: string; body_json: Record<string, unknown>; status: DocStatus; note: string | null;
  decided_at: string | null; created_at: string;
  // The owner's lines on this document's thread the model has not answered; absent from an older API.
  unanswered?: number;
};
type SeriesEpisode = {
  number: number; chapter_number: number; title: string; logline: string; beats: Record<string, unknown>; status: EpisodeStatus; slug: string | null;
  recap: string | null; started_at: string | null; finished_at: string | null; video: ProjectSummary | null;
};
// A binge series (docs/videos/BINGE.md): a genre preset the planner writes from, who leads, and
// how much of the picture is paid clips; hands_off lets the checker approve the documents, and
// compilation joins the finished episodes into one cut the owner downloads from the series page.
type SeriesGenre = "xianxia-bonds" | "rebirth-revenge" | "system-game" | "urban-return" | "empress-rise" | "custom";
type SeriesLead = "female" | "male" | "dual-male" | "ensemble";
type VisualTier = "clips" | "hybrid" | "stills" | "manga";
type RuntimeSpec = { body_target_seconds: number; op_ed_budget_seconds: number; broadcast_slot_seconds: number; slot_reserve_seconds: number };
type SeriesSummary = {
  id: string; slug: string; title: string; premise: string; aspects: string[]; tone: string; style_preset: string; target_minutes: number;
  planned_episodes: number; episodes_per_chapter: number; chapters: number; open_ended: boolean; status: SeriesStatus; note: string | null;
  requested_chapter: number | null; force_next: boolean; episodes_done: number; episodes_started: number; episodes_ready: number; docs_pending: number;
  media_usd: number; clip_seconds: number; created_at: string; updated_at: string;
  // Both absent from an API older than one-offs and threads: a series then, with nothing waiting.
  kind?: SeriesKind; messages_pending?: number;
  // Imported long-form plans are readable here while production support is being prepared.
  planning_only?: boolean; category?: string | null; planning_spec?: Record<string, unknown> | null;
  production_policy?: string | null; runtime_spec?: RuntimeSpec | null;
  // The binge columns; absent from an API older than this page, which reads as the classic series.
  genre?: SeriesGenre; lead?: SeriesLead; hands_off?: boolean; compilation?: boolean; visual_tier?: VisualTier; total_minutes?: number | null;
  // The image model the work names for itself; none follows the drama settings' model.
  image_model?: string | null;
  compilation_slug?: string | null; compilation_started_at?: string | null; compilation_finished_at?: string | null;
};
// What one binge series would take, from GET series/binge-quote: the shape the server derives from
// the minutes, the media at the settings' prices, and each monthly budget it has to fit in.
type BudgetLine = { needed: number; monthly: number; ok: boolean };
type BingeQuote = { episodes: number; chapters: number; episodes_per_chapter: number; clip_seconds: number; images: number; judge_calls: number; usd: number; budgets: Record<string, BudgetLine>; ok: boolean };
export type Series = SeriesSummary & { docs: SeriesDoc[]; episodes: SeriesEpisode[] };
type RequestStatus = "queued" | "started" | "done" | "cancelled";
type DramaRequest = {
  id: string; premise: string; title: string | null; source_guide: string | null; style_preset: string; target_minutes: number;
  note: string | null; status: RequestStatus; slug: string | null; created_at: string; started_at: string | null; finished_at: string | null; cancelled_at: string | null;
  // The one-off series the request became; a request from before one-offs were series has none.
  series_slug?: string | null; episode_number?: number | null;
};

export const SERIES_SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
// The drama's settings, where the route is switched on: the panel at the top of this tab
// (admin-video-drama-settings.tsx; docs/videos/DRAMA-FLOW.md, section 1).
const DRAMA_SETTINGS = "/admin/videos?tab=drama";
const ASPECTS = ["world", "bonds", "structure", "mood"] as const;
const TONES = ["dual-male-leads-subtext", "dual-male-leads-explicit", "hetero-leads", "no-romance"] as const;
const PRESETS = ["cinematic-3d", "anime-2d", "ink-wash", "custom"] as const;
// A one-off episode may also be an illustrated explainer (narrator only, all stills); a series
// runs the story prompts, which need a cast, so its forms keep the story presets. Each explainer
// preset is planned, written and checked from its own series' prompts
// (tools/video/automation/explainer-series.mjs EXPLAINER_VARIANTS). 奇聞檔案局 (cute-mystery) and
// 原來如此事務所 (cute-cartoon) left the worker in 2026-12: they are made locally, pushed with
// `npm run vdrive -- push-episode` and imported, and the API refuses a new request for them
// (apps/api/app/video_automation/series.py WORKER_RETIRED_PRESETS). Old requests and series in
// those presets keep their labels (presets.* in the messages).
const REQUEST_PRESETS = ["cinematic-3d", "anime-2d", "ink-wash", "flat-explainer", "custom"] as const;
const DRAMA_MINUTES = { min: 1, max: 8, default: 3 } as const;
const EXPLAINER_MINUTES = { min: 8, max: 20, default: 10 } as const;
/** The length a one-off request may ask for: every explainer preset runs 8 to 20 minutes. */
export const requestMinutes = (preset: string) => (isExplainerPreset(preset) ? EXPLAINER_MINUTES : DRAMA_MINUTES);
/**
 * The image-model field of a one-off request. Only an explainer may name its model (a cast drama
 * needs reference sheets), and only while the catalogue has models to show. `choice` is the
 * owner's own pick, null until they make one; `models` are the catalogue's, retired ones left
 * out. A preset with a model of its own (PRESET_IMAGE_MODEL, the cute looks) starts on it and
 * has no entry that follows the drama settings: the server stores that model for a request that
 * names none, whatever the settings say, so such an entry would promise what does not happen.
 * `listed` is false when the catalogue does not carry that model, and the form then lists it by
 * its id. "" (flat-explainer's start) follows the drama settings.
 */
export function requestImageModel(preset: string, choice: string | null, models: readonly { value: string }[]): { offered: boolean; presetDefault: string; listed: boolean; value: string } {
  const presetDefault = PRESET_IMAGE_MODEL[preset] ?? "";
  const listed = !presetDefault || models.some((option) => option.value === presetDefault);
  return { offered: isExplainerPreset(preset) && models.length > 0, presetDefault, listed, value: choice ?? presetDefault };
}
const LONG_ANIME_RUNTIME: RuntimeSpec = { body_target_seconds: 1320, op_ed_budget_seconds: 180, broadcast_slot_seconds: 1800, slot_reserve_seconds: 300 };
const isLongAnime = (series: SeriesSummary) => !series.planning_only && series.production_policy === "long-anime-v1";
const GUIDE_SLUG = /^[a-z0-9][a-z0-9-]{0,118}[a-z0-9]$/;
const GENRES: readonly SeriesGenre[] = ["xianxia-bonds", "rebirth-revenge", "system-game", "urban-return", "empress-rise", "custom"];
const LEADS: readonly SeriesLead[] = ["female", "male", "dual-male"];
const TIERS: readonly VisualTier[] = ["clips", "hybrid", "stills", "manga"];
const BUDGETS = ["clip_seconds", "images", "judge_calls", "episodes_per_month"] as const;
// The API's bounds on a binge run (SeriesIn.total_minutes); the episode length is narrower than the
// classic form's 1–8 because the compilation's rhythm is written for two-to-four-minute episodes.
const BINGE_MINUTES = { min: 30, max: 480 } as const;
const EPISODE_MINUTES = { min: 2, max: 4 } as const;
// How long the form waits after a change before asking for a new quote, so a number being typed
// digit by digit costs one request, not one per digit.
const QUOTE_DEBOUNCE_MS = 300;
const seriesTone: Record<SeriesStatus, string> = { setting: "pending", outline: "pending", active: "active", paused: "inactive", finished: "inactive" };
const docTone: Record<DocStatus, string> = { generating: "running", review: "pending", approved: "active", rejected: "failed" };
const episodeTone: Record<EpisodeStatus, string> = { planned: "inactive", ready: "queued", queued: "queued", started: "active", done: "ok", skipped: "inactive" };
const requestTone: Record<RequestStatus, string> = { queued: "pending", started: "active", done: "inactive", cancelled: "inactive" };
const message = (problem: unknown) => (problem instanceof Error ? problem.message : "");
// A drama no episode of which the worker has started may be withdrawn (the server has the last word):
// on its page every episode is still planned or ready; on a list card, a one-off still at its bible or
// with its one episode ready.
const withdrawable = (series: Series) => series.episodes.every((episode) => episode.status === "planned" || episode.status === "ready");
const oneOffWithdrawable = (series: SeriesSummary) => series.status === "setting" || (series.status === "active" && series.episodes_ready === 1 && series.episodes_started === 0 && series.episodes_done === 0);
const withdraw = (series: SeriesSummary) => api(`/admin/video-automation/series/${series.slug}`, { method: "DELETE" });
// The status pill's key: a one-off waiting on its first document (the server starts it at "setting",
// apps/api/app/video_automation/series.py create_one_off) waits for a story bible, not a setting book.
const statusKey = (series: SeriesSummary) => (series.planning_only ? "planning" : series.kind === "one-off" && series.status === "setting" ? "bible" : series.status);
// Where a series' compilation stands, from the summary's compilation columns: not asked for, waiting
// for the episodes, waiting for the worker to pick it up, being cut, or cleared for upload.
type CompilationState = "none" | "waiting" | "queued" | "making" | "done";
function compilationState(series: SeriesSummary): CompilationState {
  if (series.compilation_finished_at) return "done";
  if (series.compilation_slug) return "making";
  if (!series.compilation) return "none";
  return series.status === "finished" ? "queued" : "waiting";
}
const compilationTone: Record<CompilationState, string> = { none: "inactive", waiting: "pending", queued: "queued", making: "running", done: "ok" };
const docPath = (slug: string, doc: SeriesDoc) => `/admin/video-automation/series/${slug}/docs/${doc.kind}${doc.kind === "chapter" ? `/${doc.chapter_number}` : ""}`;

/** The server's quote for the binge form: the shape, the media, the money, and every budget line, the overrun ones red. */
function BingeQuoteView({ quote, error, pending }: { quote: BingeQuote | null; error: string; pending: boolean }) {
  const t = useTranslations("admin.videoSeries");
  return <section aria-label={t("binge.quoteTitle")} className="grid gap-2 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 text-sm leading-6">
    <p className="font-bold">{t("binge.quoteTitle")}</p>
    {pending && <p className="text-[var(--muted)]">{t("binge.quoteLoading")}</p>}
    {error && <p className="text-red-800">{t("binge.quoteError", { message: error })}</p>}
    {quote && <>
      <p>{t("binge.quote", { episodes: quote.episodes, chapters: quote.chapters, perChapter: quote.episodes_per_chapter, seconds: quote.clip_seconds, images: quote.images, usd: Number(quote.usd ?? 0).toFixed(2) })}</p>
      <ul className="grid gap-1">{BUDGETS.map((key) => {
        const line = quote.budgets?.[key];
        if (!line) return null;
        return <li key={key} className={line.ok ? "text-[var(--muted)]" : "font-semibold text-red-800"}>{t(`binge.${line.ok ? "budgets" : "budgetsOver"}.${key}`, { needed: line.needed, monthly: line.monthly })}</li>;
      })}</ul>
      {!quote.ok && <p className="text-[var(--muted)]">{t("binge.overBudget")}</p>}
    </>}
  </section>;
}

/**
 * The one-button binge form (docs/videos/BINGE.md): a genre, a lead, the total minutes and the
 * visual tier; the server derives the episode count and the chapter size, names the series after
 * the genre until the setting book names it, and the checker approves the documents. The quote is
 * read from the server as the numbers change; a budget it would overrun is a warning, not a stop,
 * since the worker stalls at a spent budget and continues once it is raised on the settings tab.
 */
function NewBingeForm({ onCreated }: { onCreated: (slug: string) => void }) {
  const t = useTranslations("admin.videoSeries");
  const [genre, setGenre] = useState<SeriesGenre>("xianxia-bonds");
  const [lead, setLead] = useState<SeriesLead>("dual-male");
  const [premise, setPremise] = useState("");
  const [totalMinutes, setTotalMinutes] = useState(120);
  const [episodeMinutes, setEpisodeMinutes] = useState(3);
  const [tier, setTier] = useState<VisualTier>("hybrid");
  const [preset, setPreset] = useState<(typeof PRESETS)[number]>("cinematic-3d");
  const [note, setNote] = useState("");
  // The last quote read, with the request it answers: only the answer to the numbers on the form
  // is shown, so a change never displays the previous shape while the new one is on its way.
  const [answer, setAnswer] = useState<{ url: string; quote: BingeQuote | null; error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const minutesOk = Number.isInteger(totalMinutes) && totalMinutes >= BINGE_MINUTES.min && totalMinutes <= BINGE_MINUTES.max;
  const episodeOk = Number.isInteger(episodeMinutes) && episodeMinutes >= EPISODE_MINUTES.min && episodeMinutes <= EPISODE_MINUTES.max;
  const premiseOk = genre !== "custom" || Boolean(premise.trim());
  const quoteUrl = minutesOk && episodeOk ? `/admin/video-automation/series/binge-quote?total_minutes=${totalMinutes}&episode_minutes=${episodeMinutes}&visual_tier=${tier}` : "";
  useEffect(() => {
    if (!quoteUrl) return;
    let current = true;
    const timer = setTimeout(() => {
      api<BingeQuote>(quoteUrl)
        .then((value) => { if (current) setAnswer({ url: quoteUrl, quote: value, error: "" }); })
        .catch((problem: unknown) => { if (current) setAnswer({ url: quoteUrl, quote: null, error: message(problem) }); });
    }, QUOTE_DEBOUNCE_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [quoteUrl]);
  const shown = answer && answer.url === quoteUrl ? answer : null;
  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const created = await api<Series>("/admin/video-automation/series", {
        method: "POST",
        body: JSON.stringify({
          genre, lead, premise: premise.trim() || undefined, total_minutes: totalMinutes, target_minutes: episodeMinutes, visual_tier: tier, style_preset: preset,
          hands_off: true, compilation: true, open_ended: false, note: note.trim() || undefined,
        }),
      });
      onCreated(created.slug);
    } catch (problem) {
      setError(t("binge.error", { message: message(problem) }));
    } finally {
      setBusy(false);
    }
  };
  const card = "flex cursor-pointer items-start gap-3 rounded-2xl border border-[var(--line)] p-3 has-[:checked]:border-[var(--teal)] has-[:checked]:bg-[var(--paper)]";
  return <details open className="rounded-[1.5rem] border border-[var(--teal)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
    <summary className="cursor-pointer text-lg font-bold">{t("binge.title")}</summary>
    <form className="mt-4 grid gap-4" onSubmit={(event) => { event.preventDefault(); void create(); }} aria-label={t("binge.title")}>
      <p className="text-sm leading-6 text-[var(--muted)]">{t("binge.help")}</p>
      <fieldset className="grid gap-2"><legend className="text-sm font-semibold">{t("binge.genre")}</legend>
        <div className="grid gap-2 md:grid-cols-2">{GENRES.map((each) => <label key={each} className={card}>
          <input type="radio" name="binge-genre" className="mt-1" value={each} checked={genre === each} disabled={busy} onChange={() => setGenre(each)} />
          <span className="grid gap-1 text-sm"><span className="font-semibold">{t(`genres.${each}.name`)}</span><span className="text-[var(--muted)]">{t(`genres.${each}.detail`)}</span></span>
        </label>)}</div>
      </fieldset>
      <fieldset className="grid gap-2"><legend className="text-sm font-semibold">{t("binge.lead")}</legend>
        <div className="flex flex-wrap gap-5">{LEADS.map((each) => <label key={each} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="binge-lead" value={each} checked={lead === each} disabled={busy} onChange={() => setLead(each)} />{t(`leads.${each}`)}</label>)}</div>
      </fieldset>
      <label className="grid gap-2 text-sm font-semibold">{genre === "custom" ? t("binge.premiseRequired") : t("binge.premise")}
        <textarea className={control} rows={3} value={premise} disabled={busy} maxLength={4000} placeholder={t("binge.premisePlaceholder")} aria-invalid={!premiseOk} onChange={(event) => setPremise(event.target.value)} />
      </label>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="grid gap-1">
          <label className="grid gap-2 text-sm font-semibold">{t("binge.totalMinutes")}<input className={control} type="number" min={BINGE_MINUTES.min} max={BINGE_MINUTES.max} value={totalMinutes} disabled={busy} aria-invalid={!minutesOk} onChange={(event) => setTotalMinutes(Number(event.target.value))} /></label>
          <span className="text-xs text-[var(--muted)]">{t("binge.totalMinutesHint")}</span>
        </div>
        <label className="grid gap-2 self-start text-sm font-semibold">{t("binge.episodeMinutes")}<input className={control} type="number" min={EPISODE_MINUTES.min} max={EPISODE_MINUTES.max} value={episodeMinutes} disabled={busy} aria-invalid={!episodeOk} onChange={(event) => setEpisodeMinutes(Number(event.target.value))} /></label>
        <label className="grid gap-2 self-start text-sm font-semibold">{t("fields.stylePreset")}
          <select className={control} value={preset} disabled={busy} onChange={(event) => setPreset(event.target.value as (typeof PRESETS)[number])}>{PRESETS.map((each) => <option key={each} value={each}>{t(`presets.${each}`)}</option>)}</select>
        </label>
      </div>
      <fieldset className="grid gap-2"><legend className="text-sm font-semibold">{t("binge.tier")}</legend>
        <div className="grid gap-2 md:grid-cols-3">{TIERS.map((each) => <label key={each} className={card}>
          <input type="radio" name="binge-tier" className="mt-1" value={each} checked={tier === each} disabled={busy} onChange={() => setTier(each)} />
          <span className="grid gap-1 text-sm"><span className="font-semibold">{t(`tiers.${each}.name`)}</span><span className="text-[var(--muted)]">{t(`tiers.${each}.detail`)}</span></span>
        </label>)}</div>
      </fieldset>
      <label className="grid gap-2 text-sm font-semibold">{t("fields.note")}<textarea className={control} rows={2} value={note} disabled={busy} maxLength={2000} placeholder={t("binge.notePlaceholder")} onChange={(event) => setNote(event.target.value)} /></label>
      <BingeQuoteView quote={shown?.quote ?? null} error={shown?.error ?? ""} pending={Boolean(quoteUrl) && !shown} />
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div><Button type="submit" disabled={busy || !minutesOk || !episodeOk || !premiseOk}>{busy ? t("binge.starting") : t("binge.start")}</Button></div>
    </form>
  </details>;
}

/** The binge pills a series card and its page share: the genre, the tier, hands-off, and where the compilation stands. */
function BingePills({ series }: { series: SeriesSummary }) {
  const t = useTranslations("admin.videoSeries");
  const state = compilationState(series);
  if (series.planning_only) return <>
    {series.category === "anime" && <AdminStatusPill status="inactive">{t("planning.anime")}</AdminStatusPill>}
    {series.lead && <AdminStatusPill status="inactive">{t(`leads.${series.lead}`)}</AdminStatusPill>}
  </>;
  if (isLongAnime(series)) return <>
    <AdminStatusPill status="inactive">{t("planning.anime")}</AdminStatusPill>
    <AdminStatusPill status="inactive">{t("longAnime.badge")}</AdminStatusPill>
    <AdminStatusPill status="inactive">{t("leads.ensemble")}</AdminStatusPill>
  </>;
  return <>
    {series.category === "anime" && <AdminStatusPill status="inactive">{t("planning.anime")}</AdminStatusPill>}
    <AdminStatusPill status="inactive">{t(`genres.${series.genre ?? "xianxia-bonds"}.name`)}</AdminStatusPill>
    <AdminStatusPill status="inactive">{t(`tiers.${series.visual_tier ?? "clips"}.name`)}</AdminStatusPill>
    {series.hands_off && <AdminStatusPill status="active">{t("handsOff")}</AdminStatusPill>}
    {state !== "none" && <AdminStatusPill status={compilationTone[state]}>{t(`compilationStatuses.${state}`)}</AdminStatusPill>}
  </>;
}

function PlanningRuntime({ series }: { series: SeriesSummary }) {
  const t = useTranslations("admin.videoSeries");
  const runtime = record(series.planning_spec?.runtime);
  const story = typeof runtime.story_minutes === "number" && runtime.story_minutes > 0 ? runtime.story_minutes : series.target_minutes;
  const slot = runtime.broadcast_slot_minutes;
  return <span>{typeof slot === "number" && slot > 0 ? t("planning.runtime", { story, slot }) : t("planning.storyMinutes", { story })}</span>;
}

function LongAnimeRuntime({ runtime }: { runtime: RuntimeSpec }) {
  const t = useTranslations("admin.videoSeries");
  return <div className="grid gap-1 text-sm leading-6" aria-label={t("longAnime.badge")}>
    <p>{t("longAnime.body", { minutes: runtime.body_target_seconds / 60, min: (runtime.body_target_seconds - 60) / 60, max: (runtime.body_target_seconds + 60) / 60 })}</p>
    <p>{t("longAnime.budgets", { oped: runtime.op_ed_budget_seconds / 60, slot: runtime.broadcast_slot_seconds / 60, reserve: runtime.slot_reserve_seconds / 60 })}</p>
    <p className="text-[var(--muted)]">{t("longAnime.budgetHelp")}</p>
  </div>;
}

/** Start a series: the premise and the shape; the worker plans the setting book from it. */
function NewSeriesForm({ onCreated }: { onCreated: (slug: string) => void }) {
  const t = useTranslations("admin.videoSeries");
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [premise, setPremise] = useState("");
  const [aspects, setAspects] = useState<string[]>([...ASPECTS]);
  const [tone, setTone] = useState<(typeof TONES)[number]>("dual-male-leads-subtext");
  const [preset, setPreset] = useState<(typeof PRESETS)[number]>("cinematic-3d");
  const [minutes, setMinutes] = useState(3);
  const [planned, setPlanned] = useState(100);
  const [perChapter, setPerChapter] = useState(10);
  const [openEnded, setOpenEnded] = useState(true);
  const [note, setNote] = useState("");
  const [longAnime, setLongAnime] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const slugOk = SERIES_SLUG.test(slug.trim());
  const minutesOk = longAnime || (Number.isInteger(minutes) && minutes >= DRAMA_MINUTES.min && minutes <= DRAMA_MINUTES.max);
  const shapeOk = Number.isInteger(planned) && planned >= 1 && planned <= 500 && Number.isInteger(perChapter) && perChapter >= 4 && perChapter <= 20;
  const valid = Boolean(title.trim() && premise.trim() && slugOk && aspects.length > 0 && minutesOk && shapeOk);
  const create = async () => {
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    try {
      const created = await api<Series>("/admin/video-automation/series", {
        method: "POST",
        body: JSON.stringify({ slug: slug.trim(), title: title.trim(), premise: premise.trim(), aspects, tone, style_preset: longAnime ? "anime-2d" : preset, target_minutes: longAnime ? 22 : minutes, planned_episodes: planned, episodes_per_chapter: perChapter, open_ended: openEnded, note: note.trim() || undefined,
          ...(longAnime ? { kind: "series", category: "anime", genre: "custom", lead: "ensemble", production_policy: "long-anime-v1", runtime_spec: LONG_ANIME_RUNTIME, hands_off: false, compilation: false } : {}),
        }),
      });
      onCreated(created.slug);
    } catch (problem) {
      setError(t("createError", { message: message(problem) }));
    } finally {
      setBusy(false);
    }
  };
  return <details className="rounded-[1.5rem] border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
    <summary className="cursor-pointer text-lg font-bold">{t("newSeries")}</summary>
    <form className="mt-4 grid gap-3" onSubmit={(event) => { event.preventDefault(); void create(); }} aria-label={t("newSeries")}>
      <p className="text-sm leading-6 text-[var(--muted)]">{longAnime ? t("longAnime.help") : t("newSeriesHelp")} <Link href={DRAMA_SETTINGS} className="font-semibold text-[var(--teal)] underline">{t("openDramaSettings")}</Link></p>
      <label className="grid gap-2 text-sm font-semibold">{t("longAnime.profile")}<select className={control} value={longAnime ? "long-anime" : "ordinary"} disabled={busy} onChange={(event) => setLongAnime(event.target.value === "long-anime")}>
        <option value="ordinary">{t("longAnime.ordinary")}</option><option value="long-anime">{t("longAnime.option")}</option>
      </select></label>
      {longAnime && <section className="grid gap-2 rounded-xl bg-[var(--paper)] p-3"><LongAnimeRuntime runtime={LONG_ANIME_RUNTIME} /><p className="text-sm text-[var(--muted)]">{t("leads.ensemble")} · {t("longAnime.manual")}</p></section>}
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-2 text-sm font-semibold">{t("fields.title")}<input className={control} value={title} disabled={busy} maxLength={200} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="grid gap-2 text-sm font-semibold">{t("fields.slug")}<input className={control} value={slug} disabled={busy} placeholder={t("slugPlaceholder")} aria-invalid={Boolean(slug) && !slugOk} onChange={(event) => setSlug(event.target.value)} /></label>
      </div>
      <label className="grid gap-2 text-sm font-semibold">{t("fields.premise")}
        <textarea className={control} rows={4} value={premise} disabled={busy} maxLength={4000} placeholder={t("premisePlaceholder")} onChange={(event) => setPremise(event.target.value)} />
      </label>
      <fieldset className="grid gap-2"><legend className="text-sm font-semibold">{t("fields.aspects")}</legend>
        <div className="grid gap-2 md:grid-cols-2">{ASPECTS.map((aspect) => <label key={aspect} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={aspects.includes(aspect)} disabled={busy} onChange={(event) => setAspects(event.target.checked ? [...aspects, aspect] : aspects.filter((each) => each !== aspect))} />{t(`aspects.${aspect}`)}</label>)}</div>
      </fieldset>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-2 text-sm font-semibold">{t("fields.tone")}
          <select className={control} value={tone} disabled={busy} onChange={(event) => setTone(event.target.value as (typeof TONES)[number])}>{TONES.map((each) => <option key={each} value={each}>{t(`tones.${each}`)}</option>)}</select>
        </label>
        <label className="grid gap-2 text-sm font-semibold">{t("fields.stylePreset")}
          <select className={control} value={longAnime ? "anime-2d" : preset} disabled={busy || longAnime} onChange={(event) => setPreset(event.target.value as (typeof PRESETS)[number])}>{PRESETS.map((each) => <option key={each} value={each}>{t(`presets.${each}`)}</option>)}</select>
        </label>
        {!longAnime && <label className="grid gap-2 text-sm font-semibold">{t("fields.targetMinutes")}<input className={control} type="number" min={1} max={8} value={minutes} disabled={busy} aria-invalid={!minutesOk} onChange={(event) => setMinutes(Number(event.target.value))} /></label>}
        <label className="grid gap-2 text-sm font-semibold">{t("fields.plannedEpisodes")}<input className={control} type="number" min={1} max={500} value={planned} disabled={busy} onChange={(event) => setPlanned(Number(event.target.value))} /></label>
        <label className="grid gap-2 text-sm font-semibold">{t("fields.episodesPerChapter")}<input className={control} type="number" min={4} max={20} value={perChapter} disabled={busy} onChange={(event) => setPerChapter(Number(event.target.value))} /></label>
        <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={openEnded} disabled={busy} onChange={(event) => setOpenEnded(event.target.checked)} />{t("fields.openEnded")}</label>
      </div>
      <label className="grid gap-2 text-sm font-semibold">{t("fields.note")}<textarea className={control} rows={2} value={note} disabled={busy} maxLength={2000} placeholder={t("notePlaceholder")} onChange={(event) => setNote(event.target.value)} /></label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div><Button type="submit" disabled={busy || !valid}>{busy ? t("saving") : longAnime ? t("longAnime.create") : t("create")}</Button></div>
    </form>
  </details>;
}

/**
 * A one-off episode: a premise (or an article to adapt), a style and a length. The server files it
 * as a series of one episode and answers with that series' slug, which the caller opens; an older
 * server answers without one and the request stays in the queue below.
 */
function NewDramaForm({ onFiled, media, configured, noKey }: { onFiled: (seriesSlug: string | null) => void; media?: MediaOptions; configured?: readonly string[]; noKey?: string }) {
  const t = useTranslations("admin.videoReviews");
  // The tier's names live with the series forms (admin.videoSeries), which this form shares them with.
  const tiers = useTranslations("admin.videoSeries");
  const [premise, setPremise] = useState("");
  const [title, setTitle] = useState("");
  const [guide, setGuide] = useState("");
  const [preset, setPreset] = useState<(typeof REQUEST_PRESETS)[number]>("cinematic-3d");
  const [minutes, setMinutes] = useState(3);
  // The owner's own pick of an image model; null until they make one (derived each render, so a
  // settings answer that arrives after the preset was picked changes nothing they chose).
  const [imageChoice, setImageChoice] = useState<string | null>(null);
  // The one binge field a one-off takes (docs/videos/BINGE.md §畫面等級): "clips" as every
  // one-off was so far, or the narrated motion comic of stills.
  const [tier, setTier] = useState<VisualTier>("clips");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const guideOk = !guide.trim() || GUIDE_SLUG.test(guide.trim());
  const duration = requestMinutes(preset);
  const imageModels = imageModelOptions(media).filter((option) => option.status !== "retired");
  const image = requestImageModel(preset, imageChoice, imageModels);
  const changePreset = (next: (typeof REQUEST_PRESETS)[number]) => {
    if (isExplainerPreset(next) !== isExplainerPreset(preset)) setMinutes(requestMinutes(next).default);
    // A pick survives a move between presets that share a default; it is dropped when the default
    // changes or the explainer family is left.
    if (!isExplainerPreset(next) || PRESET_IMAGE_MODEL[next] !== PRESET_IMAGE_MODEL[preset]) setImageChoice(null);
    setPreset(next);
  };
  const file = async () => {
    setBusy(true);
    setError("");
    try {
      const filed = await api<DramaRequest>("/admin/video-automation/drama-requests", {
        method: "POST",
        body: JSON.stringify({ premise: premise.trim(), title: title.trim() || undefined, source_guide: guide.trim() || undefined, style_preset: preset, target_minutes: minutes, note: note.trim() || undefined, image_model: image.offered && image.value ? image.value : undefined, ...(tier === "clips" ? {} : { visual_tier: tier }) }),
      });
      setPremise(""); setTitle(""); setGuide(""); setNote("");
      onFiled(filed?.series_slug ?? null);
    } catch (problem) {
      setError(t("newDramaError", { message: message(problem) }));
    } finally {
      setBusy(false);
    }
  };
  return <details className="rounded-[1.5rem] border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
    <summary className="cursor-pointer text-lg font-bold">{t("newDrama")}</summary>
    <form className="mt-4 grid gap-3" onSubmit={(event) => { event.preventDefault(); void file(); }} aria-label={t("newDrama")}>
      <p className="text-sm leading-6 text-[var(--muted)]">{t("newDramaHelp")} <Link href={DRAMA_SETTINGS} className="font-semibold text-[var(--teal)] underline">{t("openDramaSettings")}</Link></p>
      <label className="grid gap-2 text-sm font-semibold">{t("premise")}
        <textarea className={control} rows={4} value={premise} disabled={busy} maxLength={4000} placeholder={t("premisePlaceholder")} onChange={(event) => setPremise(event.target.value)} />
      </label>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-2 text-sm font-semibold">{t("workingTitle")}<input className={control} value={title} disabled={busy} maxLength={200} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="grid gap-2 text-sm font-semibold">{t("sourceGuide")}<input className={control} value={guide} disabled={busy} placeholder={t("sourceGuidePlaceholder")} aria-invalid={!guideOk} onChange={(event) => setGuide(event.target.value)} /></label>
        <label className="grid gap-2 text-sm font-semibold">{t("stylePreset")}
          <select className={control} value={preset} disabled={busy} onChange={(event) => changePreset(event.target.value as (typeof REQUEST_PRESETS)[number])}>
            {REQUEST_PRESETS.map((each) => <option key={each} value={each}>{t(`presets.${each}`)}</option>)}
          </select>
        </label>
        <label className="grid gap-2 text-sm font-semibold">{isExplainerPreset(preset) ? t("minutes", { minutes: `${duration.min}–${duration.max}` }) : t("targetMinutes")}<input className={control} type="number" min={duration.min} max={duration.max} value={minutes} disabled={busy} onChange={(event) => setMinutes(Number(event.target.value))} /></label>
        {image.offered && <label className="grid gap-2 text-sm font-semibold">{t("imageModel")}
          <select className={control} value={image.value} disabled={busy} onChange={(event) => setImageChoice(event.target.value)}>
            {!image.presetDefault && <option value="">{t("imageModelFollows")}</option>}
            {!image.listed && <option value={image.presetDefault}>{image.presetDefault}</option>}
            {imageModels.map((option) => <option key={`${option.provider}:${option.value}`} value={option.value}>{option.label} · {mediaProviderLabels[option.provider]}{configured && !configured.includes(option.provider) ? ` (${noKey})` : ""}{option.usd_per_image ? ` · US$${option.usd_per_image}` : ""}</option>)}
          </select>
        </label>}
      </div>
      {!isExplainerPreset(preset) && <fieldset className="grid gap-2"><legend className="text-sm font-semibold">{tiers("binge.tier")}</legend>
        {(["clips", "manga"] as const).map((each) => <label key={each} className="flex items-start gap-2">
          <input type="radio" name="request-tier" className="mt-1" value={each} checked={tier === each} disabled={busy} onChange={() => setTier(each)} />
          <span className="grid gap-1 text-sm"><span className="font-semibold">{tiers(`tiers.${each}.name`)}</span><span className="text-[var(--muted)]">{tiers(`tiers.${each}.detail`)}</span></span>
        </label>)}
      </fieldset>}
      <label className="grid gap-2 text-sm font-semibold">{t("requestNote")}<textarea className={control} rows={2} value={note} disabled={busy} maxLength={2000} placeholder={t("requestNotePlaceholder")} onChange={(event) => setNote(event.target.value)} /></label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div><Button type="submit" disabled={busy || !premise.trim() || !guideOk || !Number.isInteger(minutes) || minutes < duration.min || minutes > duration.max}>{busy ? t("saving") : t("fileRequest")}</Button></div>
    </form>
  </details>;
}

/** What the owner asked for as one-off episodes and where each stands; a queued one can be withdrawn. */
function DramaQueue({ requests, canManage, onChanged, onOpen }: { requests: DramaRequest[]; canManage: boolean; onChanged: () => void; onOpen: (slug: string) => void }) {
  const t = useTranslations("admin.videoReviews");
  const when = useWhen();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const cancel = async (request: DramaRequest) => {
    if (!window.confirm(t("cancelConfirm"))) return;
    setBusy(request.id);
    setError("");
    try {
      await api(`/admin/video-automation/drama-requests/${request.id}`, { method: "DELETE" });
      onChanged();
    } catch (problem) {
      setError(t("cancelError", { message: message(problem) }));
    } finally {
      setBusy("");
    }
  };
  if (!requests.length) return null;
  return <section className="grid gap-3" aria-label={t("queue")}>
    <h3 className="text-lg font-bold">{t("queue")}</h3>
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    <ul className="grid gap-3">{requests.map((request) => <li key={request.id} className="grid gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <span className="flex flex-wrap items-center gap-3">
        <AdminStatusPill status={requestTone[request.status]}>{t(`requestStatuses.${request.status}`)}</AdminStatusPill>
        <span className="font-bold">{request.title || request.premise.slice(0, 40)}</span>
        <span className="text-sm text-[var(--muted)]">{t(`presets.${request.style_preset}`)} · {t("minutes", { minutes: request.target_minutes })} · {t("filedAt", { time: when(request.created_at) })}</span>
      </span>
      <span className="whitespace-pre-wrap text-sm leading-6">{request.premise}</span>
      {request.source_guide && <span className="text-sm text-[var(--muted)]">{t("adaptsArticle", { slug: request.source_guide })}</span>}
      {request.note && <span className="text-sm text-[var(--muted)]">{t("requestNote")}: {request.note}</span>}
      <span className="flex flex-wrap gap-3">
        {request.slug && <Button secondary onClick={() => onOpen(request.slug as string)}>{t("openVideo", { slug: request.slug })}</Button>}
        {canManage && request.status === "queued" && <Button secondary disabled={busy === request.id} onClick={() => void cancel(request)}>{busy === request.id ? t("saving") : t("cancelRequest")}</Button>}
      </span>
    </li>)}</ul>
  </section>;
}

/** What waits on a series card: documents for the owner, lines for the model. */
function WaitingPills({ series }: { series: SeriesSummary }) {
  const t = useTranslations("admin.videoSeries");
  if (series.planning_only) return series.docs_pending > 0 ? <AdminStatusPill status="inactive">{t("planning.documents", { count: series.docs_pending })}</AdminStatusPill> : null;
  return <>
    {series.docs_pending > 0 && <AdminStatusPill status="pending">{t("docsPending", { count: series.docs_pending })}</AdminStatusPill>}
    {(series.messages_pending ?? 0) > 0 && <AdminStatusPill status="running">{t("messagesPending", { count: series.messages_pending ?? 0 })}</AdminStatusPill>}
  </>;
}

/** The series the owner started, and the one-off episodes; opening a series shows its page. */
function SeriesList({ onOpenSeries, onOpenVideo }: { onOpenSeries: (slug: string) => void; onOpenVideo: (slug: string) => void }) {
  const t = useTranslations("admin.videoSeries");
  const ts = useTranslations("admin.videoSettings");
  const manage = useAdminActionGuard("content.manage");
  const [series, setSeries] = useState<SeriesSummary[] | null>(null);
  const [oneOffs, setOneOffs] = useState<SeriesSummary[]>([]);
  const [requests, setRequests] = useState<DramaRequest[]>([]);
  const [settings, setSettings] = useState<VideoSettingsView | null>(null);
  const [error, setError] = useState("");
  const [withdrawing, setWithdrawing] = useState("");
  const [withdrawError, setWithdrawError] = useState("");
  const load = useCallback(() => {
    api<{ series: SeriesSummary[] }>("/admin/video-automation/series?kind=series").then((value) => { setSeries((value.series ?? []).filter((each) => each.kind !== "one-off")); setError(""); }).catch((problem: unknown) => setError(message(problem)));
    // One-off episodes are series of one episode; an older site ignores the filter and is filtered here.
    api<{ series: SeriesSummary[] }>("/admin/video-automation/series?kind=one-off").then((value) => setOneOffs((value.series ?? []).filter((each) => each.kind === "one-off"))).catch(() => setOneOffs([]));
    // Requests from before a one-off was a series still show here until they finish; the others
    // are their series' cards. Finished and withdrawn ones drop off after a week.
    api<{ requests: DramaRequest[] }>("/admin/video-automation/drama-requests").then((value) => {
      const recent = Date.now() - 7 * 24 * 3600_000;
      setRequests((value.requests ?? []).filter((request) => !request.series_slug && (request.status === "queued" || request.status === "started" || Date.parse(request.created_at) > recent)));
    }).catch(() => setRequests([]));
  }, []);
  useRefresh(load);
  const takeBack = async (each: SeriesSummary) => {
    if (!window.confirm(t("withdrawConfirm", { title: each.title }))) return;
    setWithdrawing(each.slug);
    setWithdrawError("");
    try {
      await withdraw(each);
      load();
    } catch (problem) {
      setWithdrawError(t("actionError", { message: message(problem) }));
    } finally {
      setWithdrawing("");
    }
  };
  // The settings are read once, not with the minute-by-minute refresh above: the drama settings are
  // a form, and a re-read would throw away what the owner is typing. A site without the route, or an
  // answer without a drama block, shows neither the banner nor the form.
  useEffect(() => {
    let current = true;
    api<VideoSettingsView>("/admin/video-automation/settings")
      .then((value) => { if (current && value && typeof value === "object" && !Array.isArray(value) && value.drama) setSettings(value); })
      .catch(() => undefined);
    return () => { current = false; };
  }, []);
  if (error) return <AdminErrorState title={t("loadError")} detail={error} retry={load} retryLabel={t("retry")} />;
  // What waits for the owner comes first, as on the tutorials list; the sort keeps the rest in order.
  const listedOneOffs = [...oneOffs].sort((a, b) => Number(b.docs_pending > 0) - Number(a.docs_pending > 0));
  return <div className="grid gap-4">
    {settings && (settings.drama.drama_enabled
      ? <p role="note" className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-4 text-sm leading-6">{t("dramaOn")}</p>
      : <aside role="note" className="grid gap-1 rounded-xl border border-[var(--teal)] bg-[var(--surface)] p-4 text-sm leading-6">
        <p className="font-bold">{t("dramaOff")}</p>
        <p>{t("dramaOffHow", { settings: ts("dramaSettingsTitle"), enable: ts("fields.drama_enabled") })}</p>
      </aside>)}
    {settings && <AdminVideoDramaSettings view={settings} onSaved={setSettings} />}
    {manage.allowed && <NewBingeForm onCreated={(slug) => { load(); onOpenSeries(slug); }} />}
    {manage.allowed && <NewSeriesForm onCreated={(slug) => { load(); onOpenSeries(slug); }} />}
    {series && series.length === 0 && <AdminEmptyState title={t("empty")} detail={t("emptyDetail")} />}
    {series && series.length > 0 && <ul className="grid gap-4" aria-label={t("listTitle")}>{series.map((each) => <li key={each.slug}>
      <button type="button" onClick={() => onOpenSeries(each.slug)} className="grid w-full gap-2 rounded-[1.5rem] border border-[var(--line)] bg-[var(--surface)] p-5 text-left shadow-[var(--shadow-sm)] hover:border-[var(--teal)]">
        <span className="flex flex-wrap items-center gap-3"><BookOpen aria-hidden size={20} className="text-[var(--teal)]" /><span className="text-lg font-bold">{each.title}</span>
          <AdminStatusPill status={seriesTone[each.status]}>{t(`statuses.${statusKey(each)}`)}</AdminStatusPill>
          <WaitingPills series={each} />
          <BingePills series={each} />
        </span>
        <span className="text-sm text-[var(--muted)]">{each.planning_only ? <>{t("planning.progress", { done: each.episodes_done, total: each.planned_episodes, seasons: each.chapters })} · <PlanningRuntime series={each} /></> : <>{t("progress", { done: each.episodes_done, total: each.planned_episodes, chapters: each.chapters })}{each.total_minutes ? ` · ${t("totalMinutesLabel", { minutes: each.total_minutes })}` : ""} · {t("spend", { usd: Number(each.media_usd ?? 0).toFixed(2), seconds: each.clip_seconds ?? 0 })}</>}</span>
        {isLongAnime(each) && each.runtime_spec && <LongAnimeRuntime runtime={each.runtime_spec} />}
        <span className="line-clamp-2 text-sm leading-6">{each.premise}</span>
      </button>
    </li>)}</ul>}
    <AdminVideoStorySeries onOpenSeries={onOpenSeries} />
    {manage.allowed && <NewDramaForm onFiled={(seriesSlug) => { load(); if (seriesSlug) onOpenSeries(seriesSlug); }} media={settings?.media_options} configured={settings?.configured_providers} noKey={ts("noKey")} />}
    <DramaQueue requests={requests} canManage={manage.allowed} onChanged={load} onOpen={onOpenVideo} />
    {oneOffs.length > 0 && <section className="grid gap-3" aria-label={t("oneOffTitle")}>
      <h3 className="text-lg font-bold">{t("oneOffTitle")}</h3>
      {withdrawError && <p role="alert" className="text-sm text-red-800">{withdrawError}</p>}
      <ul className="grid gap-4">{listedOneOffs.map((each) => <li key={each.slug} className="grid gap-2">
        <button type="button" onClick={() => onOpenSeries(each.slug)} className="grid w-full gap-2 rounded-[1.5rem] border border-[var(--line)] bg-[var(--surface)] p-5 text-left shadow-[var(--shadow-sm)] hover:border-[var(--teal)]">
          <span className="flex flex-wrap items-center gap-3"><span className="text-lg font-bold">{each.title}</span>
            <AdminStatusPill status="active">{t("oneOff")}</AdminStatusPill>
            <AdminStatusPill status={seriesTone[each.status]}>{t(`statuses.${statusKey(each)}`)}</AdminStatusPill>
            <WaitingPills series={each} />
          </span>
          <span className="text-sm text-[var(--muted)]">{t("spend", { usd: Number(each.media_usd ?? 0).toFixed(2), seconds: each.clip_seconds ?? 0 })} · {t(`presets.${each.style_preset}`)} · {t("minutesEach", { minutes: each.target_minutes })}{each.image_model ? ` · ${t("imageModel", { model: each.image_model })}` : ""}</span>
          <span className="line-clamp-2 text-sm leading-6">{each.premise}</span>
        </button>
        {manage.allowed && oneOffWithdrawable(each) && <div><Button secondary disabled={withdrawing === each.slug} onClick={() => void takeBack(each)}>{withdrawing === each.slug ? t("saving") : t("withdraw")}</Button></div>}
      </li>)}</ul>
    </section>}
  </div>;
}

const beatText = (beats: Record<string, unknown>, key: string) => {
  const value = beats[key];
  if (value && typeof value === "object" && !Array.isArray(value)) return text((value as Record<string, unknown>).text) || "";
  return text(value);
};
const cliffType = (beats: Record<string, unknown>) => {
  const value = beats.cliffhanger;
  return value && typeof value === "object" && !Array.isArray(value) ? text((value as Record<string, unknown>).type) : "";
};
const threads = (beats: Record<string, unknown>) => `${list(beats.setups).map(text).join("、") || "—"} / ${list(beats.payoffs).map(text).join("、") || "—"}`;
const tension = (beats: Record<string, unknown>) => list(beats.tension).map(text).join("-");

/** A chapter outline as a table: every episode's hook, conflict, turn, cliffhanger, threads and tension. */
function BeatsTable({ episodes }: { episodes: Record<string, unknown>[] }) {
  const t = useTranslations("admin.videoSeries");
  return <div className="overflow-x-auto"><table className="min-w-full text-sm">
    <thead><tr className="text-left text-xs text-[var(--muted)]">{(["episode", "title", "hook", "conflict", "turn", "cliffhanger", "threads", "tension"] as const).map((key) => <th key={key} className="px-2 py-1 font-semibold">{t(`beats.${key}`)}</th>)}</tr></thead>
    <tbody>{episodes.map((episode) => <tr key={text(episode.number)} className="border-t border-[var(--line)] align-top">
      <td className="px-2 py-2 font-mono">{text(episode.number)}</td>
      <td className="px-2 py-2 font-semibold">{text(episode.title)}</td>
      <td className="px-2 py-2">{beatText(episode, "hook")}</td>
      <td className="px-2 py-2">{beatText(episode, "conflict")}</td>
      <td className="px-2 py-2">{beatText(episode, "turn")}</td>
      <td className="px-2 py-2">{beatText(episode, "cliffhanger")}{cliffType(episode) && <span className="block text-xs text-[var(--muted)]">{cliffType(episode)}</span>}</td>
      <td className="px-2 py-2 font-mono text-xs">{threads(episode)}</td>
      <td className="px-2 py-2 font-mono">{tension(episode)}</td>
    </tr>)}</tbody>
  </table></div>;
}

/**
 * One document of a series: read it, discuss it with the model, approve it or send it back with a
 * note, or rewrite it yourself. The video page of a one-off shows its story bible through this too.
 */
export function DocPanel({ slug, doc, canManage, onChanged, approvalBlocked = false, planningOnly = false }: { slug: string; doc: SeriesDoc; canManage: boolean; onChanged: () => void | Promise<void>; approvalBlocked?: boolean; planningOnly?: boolean }) {
  const t = useTranslations("admin.videoSeries");
  const when = useWhen();
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reconciliationRequested, setReconciliationRequested] = useState<{ revision: string; messageId: string } | null>(null);
  const revision = `${doc.id}:${doc.version}`;
  // A failed or stale refresh cannot cancel an accepted request. The exact message's answer
  // releases this lock even when the model asks a question without producing a new version.
  if (reconciliationRequested !== null && reconciliationRequested.revision !== revision) {
    setReconciliationRequested(null);
  }
  const reconciliationPending = reconciliationRequested?.revision === revision;
  const pendingMessageId = reconciliationRequested?.messageId;
  const onMessagesLoaded = useCallback((messages: ThreadMessage[]) => {
    if (pendingMessageId && messages.some((line) => line.id === pendingMessageId && line.answered_at)) {
      setReconciliationRequested((current) => current?.messageId === pendingMessageId ? null : current);
    }
  }, [pendingMessageId]);
  const canEdit = canManage && !planningOnly;
  const title = doc.kind === "chapter" ? t(planningOnly ? "planning.seasonN" : "chapterN", { n: doc.chapter_number }) : t(`docKinds.${doc.kind}`);
  const decide = async (decision: "approve" | "reject") => {
    setBusy(true);
    setError("");
    try {
      await api(`${docPath(slug, doc)}/decision`, { method: "POST", body: JSON.stringify({ decision, note: note.trim() || undefined, expected_version: doc.version }) });
      setNote("");
      onChanged();
    } catch (problem) {
      setError(t("decideError", { message: message(problem) }));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (draft === null || !draft.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api(docPath(slug, doc), { method: "PUT", body: JSON.stringify({ body_md: draft, approve: false }) });
      setDraft(null);
      onChanged();
    } catch (problem) {
      setError(t("editError", { message: message(problem) }));
    } finally {
      setBusy(false);
    }
  };
  const reconcile = async () => {
    if (busy || reconciliationPending || (doc.unanswered ?? 0) > 0) return;
    setBusy(true);
    setError("");
    try {
      const posted = await api<ThreadMessage>(`/admin/video-automation/series/${slug}/messages`, { method: "POST", body: JSON.stringify({ subject: docSubject(doc.kind, doc.chapter_number), body: t("reconcileRequest") }) });
      setReconciliationRequested({ revision, messageId: posted.id });
      await onChanged();
    } catch (problem) {
      setError(t("editError", { message: message(problem) }));
    } finally {
      setBusy(false);
    }
  };
  const episodes = doc.kind === "chapter" ? list(doc.body_json.episodes).map(record) : [];
  return <details open={doc.status === "review"} className="rounded-[1.5rem] border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
    <summary className="flex cursor-pointer flex-wrap items-center gap-3">
      <span className="text-lg font-bold">{title}</span>
      <AdminStatusPill status={planningOnly ? "inactive" : docTone[doc.status]}>{planningOnly ? t("planning.docStatus") : t(`docStatuses.${doc.status}`)}</AdminStatusPill>
      {(doc.unanswered ?? 0) > 0 && <AdminStatusPill status="running">{t("thread.waiting")}</AdminStatusPill>}
      <span className="text-sm text-[var(--muted)]">{t("version", { n: doc.version })} · {when(doc.created_at)}</span>
    </summary>
    <div className="mt-4 grid gap-4">
      {doc.note && <p className="rounded-xl bg-[var(--paper)] p-3 text-sm leading-6"><strong>{doc.status === "rejected" ? t("sentBack") : t("docNote")}</strong> {doc.note}</p>}
      {!planningOnly && doc.needs_reconciliation && <div className="grid gap-3 rounded-xl bg-[var(--paper)] p-3 text-sm leading-6">
        <p>{t("reconcileHelp")}</p>
        {canEdit && <Button secondary disabled={busy || reconciliationPending || (doc.unanswered ?? 0) > 0} onClick={() => void reconcile()}>{t("reconcileAction")}</Button>}
      </div>}
      {episodes.length > 0 && <BeatsTable episodes={episodes} />}
      <details className="rounded-2xl border border-[var(--line)] p-4"><summary className="cursor-pointer font-bold">{t("readDoc")}</summary><div className="mt-3 max-h-[40rem] overflow-y-auto whitespace-pre-wrap text-sm leading-7">{doc.body_md}</div></details>
      <details className="rounded-2xl border border-[var(--line)] p-4"><summary className="cursor-pointer font-bold">{t(planningOnly ? "planning.readData" : "readProductionData")}</summary><p className="mt-3 text-sm leading-6 text-[var(--muted)]">{t(planningOnly ? "planning.dataHelp" : "productionDataHelp")}</p><pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words text-xs leading-6">{JSON.stringify(doc.body_json, null, 2)}</pre></details>
      {/* An approved document keeps its thread as a record; a new version the model writes from the discussion arrives through onChanged. */}
      {!planningOnly && <DiscussionThread seriesSlug={slug} subject={docSubject(doc.kind, doc.chapter_number)} canManage={canEdit} readOnly={doc.status === "approved"} waiting={(doc.unanswered ?? 0) > 0} onPosted={onChanged} onMessagesLoaded={onMessagesLoaded} />}
      {canEdit && doc.status === "review" && <div className="grid gap-3 border-t border-[var(--line)] pt-4">
        {approvalBlocked && <p className="text-sm text-[var(--muted)]">{t("approvalOrder")}</p>}
        <label className="grid gap-2 text-sm font-semibold">{t("note")}<textarea className={control} rows={3} value={note} disabled={busy} placeholder={t("notePlaceholder")} onChange={(event) => setNote(event.target.value)} /></label>
        <div className="flex flex-wrap gap-3">
          <Button disabled={busy || approvalBlocked || doc.needs_reconciliation} onClick={() => void decide("approve")}>{busy ? t("saving") : t("approve")}</Button>
          <Button secondary disabled={busy || !note.trim()} onClick={() => void decide("reject")}>{t("reject")}</Button>
        </div>
      </div>}
      {canEdit && <details className="rounded-2xl border border-[var(--line)] p-4" onToggle={(event) => { if ((event.target as HTMLDetailsElement).open && draft === null) setDraft(doc.body_md); }}>
        <summary className="cursor-pointer font-bold">{t("editDoc")}</summary>
        <div className="mt-3 grid gap-3">
          <p className="text-sm leading-6 text-[var(--muted)]">{t("editHelp")}</p>
          <textarea className={`${control} font-mono text-xs`} rows={16} value={draft ?? doc.body_md} disabled={busy} aria-label={t("editDoc")} onChange={(event) => setDraft(event.target.value)} />
          <div className="flex flex-wrap gap-3">
            <Button disabled={busy || draft === null || !draft.trim()} onClick={() => void save()}>{t("saveReview")}</Button>
          </div>
        </div>
      </details>}
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    </div>
  </details>;
}

/** One series: its documents to approve, its controls, and the episode table. */
function SeriesPage({ slug, onBack, onOpenVideo }: { slug: string; onBack: () => void; onOpenVideo: (slug: string) => void }) {
  const t = useTranslations("admin.videoSeries");
  const tv = useTranslations("admin.videoReviews");
  const manage = useAdminActionGuard("content.manage");
  const [series, setSeries] = useState<Series | null>(null);
  const [compilations, setCompilations] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState("");
  // A brand-story series is never compiled: once the page knows this one is, it skips that read,
  // and reads each story's beats as the list's few fields only (?beats=summary), since a hundred
  // whole plans are over a megabyte a minute; the story page reads the one plan the owner opens.
  // The first read cannot know the kind, so it is whole; a drama's beats are its chapter outlines
  // the page shows, so a drama series is always read whole.
  const storySlug = useRef("");
  const load = useCallback(() => {
    const beats = storySlug.current === slug ? "?beats=summary" : "";
    const refreshed = api<Series>(`/admin/video-automation/series/${slug}${beats}`).then((value) => { storySlug.current = value.kind === "story" ? slug : ""; setSeries(value); setError(""); }).catch((problem: unknown) => setError(message(problem)));
    if (storySlug.current === slug) return refreshed;
    // The compilation is the series' one video without an episode number (docs/videos/BINGE.md);
    // the episodes come with the series itself. An older site ignores the filter and is filtered here.
    api<ProjectSummary[]>(`/admin/videos?series=${slug}&shorts=exclude`)
      .then((value) => setCompilations((Array.isArray(value) ? value : []).filter((video) => video.series_slug === slug && video.episode_number == null)))
      .catch(() => setCompilations([]));
    return refreshed;
  }, [slug]);
  useRefresh(load);
  const act = async (what: string, request: () => Promise<unknown>) => {
    setBusy(what);
    setActionError("");
    try {
      await request();
      load();
    } catch (problem) {
      setActionError(t("actionError", { message: message(problem) }));
    } finally {
      setBusy("");
    }
  };
  const patch = (body: Record<string, unknown>) => api(`/admin/video-automation/series/${slug}`, { method: "PATCH", body: JSON.stringify(body) });
  // Withdrawn, the series is gone: back to the list rather than a page that can no longer load.
  const takeBack = async (current: Series) => {
    if (!window.confirm(t("withdrawConfirm", { title: current.title }))) return;
    setBusy("withdraw");
    setActionError("");
    try {
      await withdraw(current);
      onBack();
    } catch (problem) {
      setActionError(t("actionError", { message: message(problem) }));
      setBusy("");
    }
  };
  const skip = (number: number) => {
    if (!window.confirm(t("skipConfirm", { n: number }))) return;
    void act(`skip-${number}`, () => api(`/admin/video-automation/series/${slug}/episodes/${number}/skip`, { method: "POST" }));
  };
  // An episode made again under the current rules (redo_episode in the API's series.py): the server
  // drops its video, the episode is ready again under <planned>-redo<n>, and the worker remakes it
  // from the chapter outline. Offered for a video in the making or cleared, and for one already dropped.
  const redo = (number: number) => {
    if (!window.confirm(t("redoConfirm", { n: number }))) return;
    void act(`redo-${number}`, () => api(`/admin/video-automation/series/${slug}/episodes/${number}/redo`, { method: "POST" }));
  };
  const redoable = (episode: SeriesEpisode) => Boolean(episode.slug) && (episode.status === "started" || episode.status === "done" || (episode.status === "skipped" && episode.started_at !== null));
  const order = (doc: SeriesDoc) => (doc.kind === "setting" || doc.kind === "bible" ? 0 : doc.kind === "outline" ? 1 : 1 + doc.chapter_number);
  // A one-off is one episode planned from its bible: no chapters to plan, no episode count worth showing.
  const oneOff = series?.kind === "one-off";
  const planningOnly = Boolean(series?.planning_only);
  const longAnime = Boolean(series && isLongAnime(series));
  const needsPlanning = longAnime && series?.docs.length === 0;
  const coreApproved = Boolean(series && ["setting", "outline"].every((kind) => series.docs.some((doc) => doc.kind === kind && doc.status === "approved" && !doc.needs_reconciliation)));
  const canProduce = manage.allowed && !planningOnly;
  const state = series && !oneOff && !planningOnly ? compilationState(series) : "none";
  // The current compilation first; an earlier one (the owner asked for another) only when nothing newer exists.
  const compilation = series ? (compilations.find((video) => video.slug === series.compilation_slug) ?? compilations[0] ?? null) : null;
  // One compilation per series: the worker names it <series>-full, so a second cannot start. A one-off has none.
  const canCompile = !oneOff && !planningOnly && !longAnime && series?.status === "finished" && state === "none";
  if (series?.kind === "story") return <StorySeriesPage series={series} error={error} onBack={onBack} onOpenVideo={onOpenVideo} onChanged={load} />;
  return <section className="mt-6 grid gap-5">
    <div><Button secondary onClick={onBack}><ArrowLeft aria-hidden size={18} />{t("back")}</Button></div>
    {error && <AdminErrorState title={t("loadError")} detail={error} retry={load} retryLabel={t("retry")} />}
    {series && <>
      <header className="grid gap-2">
        <h2 className="flex flex-wrap items-center gap-3 text-2xl font-bold">{series.title}{oneOff && <AdminStatusPill status="active">{t("oneOff")}</AdminStatusPill>}<AdminStatusPill status={seriesTone[series.status]}>{t(`statuses.${statusKey(series)}`)}</AdminStatusPill><WaitingPills series={series} /><BingePills series={series} /></h2>
        <p className="text-sm text-[var(--muted)]">{planningOnly ? <>{t("planning.progress", { done: series.episodes_done, total: series.planned_episodes, seasons: series.chapters })} · <PlanningRuntime series={series} /> · {t(`presets.${series.style_preset}`)}</> : <>{oneOff ? "" : `${t("progress", { done: series.episodes_done, total: series.planned_episodes, chapters: series.chapters })}${series.total_minutes ? ` · ${t("totalMinutesLabel", { minutes: series.total_minutes })}` : ""} · `}{t("spend", { usd: Number(series.media_usd ?? 0).toFixed(2), seconds: series.clip_seconds ?? 0 })} · {oneOff ? "" : `${t(`leads.${series.lead ?? "dual-male"}`)} · `}{t(`tones.${series.tone}`)} · {t(`presets.${series.style_preset}`)} · {t("minutesEach", { minutes: series.target_minutes })}{series.image_model ? ` · ${t("imageModel", { model: series.image_model })}` : ""}</>}</p>
        {planningOnly && <p role="status" className="rounded-xl bg-[var(--paper)] p-3 text-sm leading-6">{t("planning.help")}</p>}
        {longAnime && series.runtime_spec && <section className="grid gap-2 rounded-xl bg-[var(--paper)] p-3"><LongAnimeRuntime runtime={series.runtime_spec} /><p className="text-sm text-[var(--muted)]">{t("longAnime.manual")}</p>{series.status === "paused" && !coreApproved && <p role="status" className="text-sm">{t(needsPlanning ? "longAnime.planningHelp" : "longAnime.reviewRequired")}</p>}</section>}
        {planningOnly && typeof series.planning_spec?.tone === "string" && <p className="text-sm text-[var(--muted)]">{series.planning_spec.tone}</p>}
        <p className="whitespace-pre-wrap text-sm leading-6">{series.premise}</p>
        {series.note && <p className="text-sm text-[var(--muted)]">{t("fields.note")}: {series.note}</p>}
        {manage.allowed && <div className="flex flex-wrap gap-3">
          {canProduce && series.status === "active" && <Button secondary disabled={busy === "pause"} onClick={() => void act("pause", () => patch({ status: "paused" }))}>{t("pause")}</Button>}
          {canProduce && series.status === "paused" && <Button secondary disabled={busy === "resume" || (longAnime && !needsPlanning && !coreApproved)} onClick={() => void act("resume", () => patch({ status: "active" }))}>{t(needsPlanning ? "longAnime.startPlanning" : "resume")}</Button>}
          {canProduce && series.status === "active" && !oneOff && <Button secondary disabled={busy === "plan"} onClick={() => void act("plan", () => api(`/admin/video-automation/series/${slug}/actions/plan-next-chapter`, { method: "POST" }))}>{t("planNextChapter")}</Button>}
          {canProduce && series.status === "active" && <Button secondary disabled={busy === "start"} onClick={() => void act("start", () => api(`/admin/video-automation/series/${slug}/actions/start-next`, { method: "POST" }))}>{t("startNext")}</Button>}
          {withdrawable(series) && <Button secondary disabled={busy === "withdraw"} onClick={() => void takeBack(series)}>{busy === "withdraw" ? t("saving") : t("withdraw")}</Button>}
          {canCompile && <Button secondary disabled={busy === "compile"} onClick={() => void act("compile", () => api(`/admin/video-automation/series/${slug}/actions/compile`, { method: "POST" }))}>{t("compile")}</Button>}
        </div>}
        {canProduce && !oneOff && !longAnime && <div className="grid gap-1">
          <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={Boolean(series.hands_off)} disabled={busy === "hands-off"} onChange={(event) => void act("hands-off", () => patch({ hands_off: event.target.checked }))} />{t("handsOff")}</label>
          <p className="text-sm leading-6 text-[var(--muted)]">{t("handsOffHelp")}</p>
        </div>}
        {!planningOnly && (series.requested_chapter || series.force_next) && <p className="text-sm text-[var(--muted)]">{series.requested_chapter ? t("chapterRequested", { n: series.requested_chapter }) : ""}{series.force_next ? ` ${t("nextForced")}` : ""}</p>}
        {actionError && <p role="alert" className="text-sm text-red-800">{actionError}</p>}
      </header>
      {!oneOff && !planningOnly && !longAnime && (state !== "none" || series.status === "finished" || compilation) && <section className="grid gap-3 rounded-[1.5rem] border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]" aria-label={t("compilation")}>
        <h3 className="flex flex-wrap items-center gap-3 text-lg font-bold">{t("compilation")}{state !== "none" && <AdminStatusPill status={compilationTone[state]}>{t(`compilationStatuses.${state}`)}</AdminStatusPill>}</h3>
        {state === "none" && !compilation && <p className="text-sm leading-6 text-[var(--muted)]">{t("compilationNone")}</p>}
        {state === "waiting" && <p className="text-sm leading-6 text-[var(--muted)]">{t("compilationWaiting")}</p>}
        {state === "queued" && <p className="text-sm leading-6 text-[var(--muted)]">{t("compilationQueued")}</p>}
        {state === "making" && !compilation && <p className="text-sm leading-6 text-[var(--muted)]">{t("compilationStarting")}</p>}
        {compilation && <div className="grid gap-2">
          <p className="flex flex-wrap items-center gap-3">
            <span className="font-semibold">{compilation.title}</span>
            {compilation.stage && !compilation.dropped_at && <span className="text-sm text-[var(--muted)]">{tv("currentStep", { step: compilation.checklist.find((item) => !item.done)?.label ?? compilation.stage })}</span>}
            {compilation.pending > 0 && <AdminStatusPill status="pending">{t("pendingCount", { count: compilation.pending })}</AdminStatusPill>}
            <Button secondary onClick={() => onOpenVideo(compilation.slug)}>{t("openVideo")}</Button>
          </p>
          <CompilationDownload project={{ ...compilation, compilation: true }} canManage={manage.allowed} />
        </div>}
      </section>}
      <section className="grid gap-4" aria-label={t("docsTitle")}>
        <h3 className="text-lg font-bold">{t("docsTitle")}</h3>
        {series.docs.length === 0 && <p className="text-sm text-[var(--muted)]">{oneOff ? t("bibleEmpty") : t("docsEmpty")}</p>}
        {[...series.docs].sort((a, b) => order(a) - order(b)).map((doc) => <DocPanel key={doc.id} slug={slug} doc={doc} canManage={canProduce} planningOnly={planningOnly} onChanged={load} approvalBlocked={!oneOff && doc.kind !== "setting" && (
          !series.docs.some((parent) => parent.kind === "setting" && parent.status === "approved" && !parent.needs_reconciliation)
          || (doc.kind === "chapter" && !series.docs.some((parent) => parent.kind === "outline" && parent.status === "approved" && !parent.needs_reconciliation))
          || (doc.kind === "chapter" && doc.chapter_number > 1 && !series.docs.some((parent) => parent.kind === "chapter" && parent.chapter_number === doc.chapter_number - 1 && parent.status === "approved" && !parent.needs_reconciliation))
        )} />)}
      </section>
      <section className="grid gap-3" aria-label={t("episodesTitle")}>
        <h3 className="text-lg font-bold">{t("episodesTitle")}</h3>
        {series.episodes.length === 0 ? <p className="text-sm text-[var(--muted)]">{t("episodesEmpty")}</p> : <div className="overflow-x-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)]"><table className="min-w-full text-sm">
          <thead><tr className="text-left text-xs text-[var(--muted)]">{(["number", "chapter", "title", "status", "step", "pending", "spend", "actions"] as const).map((key) => <th key={key} className="px-3 py-2 font-semibold">{t(planningOnly && key === "chapter" ? "planning.season" : `episodeColumns.${key}`)}</th>)}</tr></thead>
          <tbody>{series.episodes.map((episode) => {
            const video = episode.video;
            const step = video ? (video.checklist.find((item) => !item.done)?.label ?? video.stage) : "";
            return <tr key={episode.number} className="border-t border-[var(--line)] align-top">
              <td className="px-3 py-2 font-mono">{episode.number}</td>
              <td className="px-3 py-2">{episode.chapter_number}</td>
              <td className="px-3 py-2"><span className="font-semibold">{episode.title}</span>{episode.logline && <span className="block text-xs text-[var(--muted)]">{episode.logline}</span>}</td>
              <td className="px-3 py-2"><AdminStatusPill status={episodeTone[episode.status]}>{t(`episodeStatuses.${episode.status}`)}</AdminStatusPill></td>
              <td className="px-3 py-2">{step}</td>
              <td className="px-3 py-2">{video?.pending ? t("pendingCount", { count: video.pending }) : ""}</td>
              <td className="px-3 py-2">{video && typeof video.media_usd === "number" ? `US$${video.media_usd.toFixed(2)}` : ""}</td>
              <td className="px-3 py-2"><span className="flex flex-wrap gap-2">
                {!planningOnly && episode.slug && <Button secondary onClick={() => onOpenVideo(episode.slug as string)}>{t("openVideo")}</Button>}
                {canProduce && (episode.status === "planned" || episode.status === "ready") && <Button secondary disabled={busy === `skip-${episode.number}`} onClick={() => skip(episode.number)}>{t("skip")}</Button>}
                {canProduce && !oneOff && !longAnime && redoable(episode) && <Button secondary disabled={busy === `redo-${episode.number}`} onClick={() => redo(episode.number)}>{t("redo")}</Button>}
              </span></td>
            </tr>;
          })}</tbody>
        </table></div>}
      </section>
    </>}
  </section>;
}

/** The drama tab: the series list, or one series when the query names it. */
export function AdminVideoSeries({ onOpenVideo }: { onOpenVideo: (slug: string) => void }) {
  const [slug, setSlug] = useAdminQueryValue("series", "", (value) => SERIES_SLUG.test(value));
  if (slug) return <SeriesPage slug={slug} onBack={() => setSlug("")} onOpenVideo={onOpenVideo} />;
  return <SeriesList onOpenSeries={setSlug} onOpenVideo={onOpenVideo} />;
}
