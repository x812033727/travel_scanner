"use client";

import { useLocale } from "next-intl";
import { useEffect, useState } from "react";
import { AdminVideoDramas } from "@/components/admin-video-dramas";
import { AdminEmptyState, AdminErrorState, AdminFilterBar, AdminSkeleton, AdminStatusPill } from "@/components/admin-ui";
import { Button } from "@/components/community/ui";
import { updateAdminQuery, useAdminQueryValue } from "@/lib/admin-workspace-navigation";
import { api } from "@/lib/api";
import { videoScriptsCopy, videoScriptsText } from "@/lib/video-scripts-copy";

type Copy = ReturnType<typeof videoScriptsCopy>;
type PartKey = keyof Copy["parts"];
type SiteState = "published" | "scheduled" | "working" | "dropped";
export type ScriptSync = {
  checked_at: string | null; synced_at: string | null; status: "unchanged" | "updated" | "partial" | "failed" | null; error: string | null;
  requested_at: string | null; listed: { series: string; episodes: number; found: boolean }[]; remaining: number; episodes: number;
};
export type ScriptEpisode = {
  path: string; series: string; category: string; code: string; slug: string; folder_url: string | null; modified_at: string | null; synced_at: string;
  files: number; bytes: number; has: string[]; parts: { name: string; files: number; bytes: number }[]; docs: { name: string; bytes: number; url: string | null }[];
  site: { title: string; stage: string; state: SiteState; youtube_video_id: string | null; youtube_publish_at: string | null } | null;
};
export type ScriptPage = {
  sync: ScriptSync; series: { name: string; count: number }[]; categories: { name: string; count: number }[];
  items: ScriptEpisode[]; total: number; page: number; page_size: number;
};
export type ScriptText = { path: string; name: string; text: string };

const PAGE_SIZE = 25;
const SLUG = /^[a-z0-9-]{1,80}$/;
// The parts of an episode the page names, in the order of the work (the API says which it has).
const PARTS: PartKey[] = ["script", "review", "dubs", "thumbnails", "clips", "stills", "importPackage"];
const SITE_TONES: Record<SiteState, string> = { published: "ok", scheduled: "queued", working: "pending", dropped: "inactive" };
const isName = (value: string) => value.length <= 200;
const isQuery = (value: string) => value.length <= 100;
const isPage = (value: string) => /^[1-9]\d{0,3}$/.test(value);
const selectClass = "min-h-11 min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3";
const textClass = "max-h-[40rem] overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--paper)] p-3 text-sm leading-7 [overflow-wrap:anywhere]";
const linkClass = "font-semibold text-[var(--teal)] underline-offset-4 hover:underline";

function useLoad<T>(path: string | null, valid: (value: T) => boolean) {
  const [reload, setReload] = useState(0);
  const key = path ? `${path}#${reload}` : "";
  const [loaded, setLoaded] = useState<{ key: string; data?: T; error?: boolean }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api<T>(path, { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      if (!value || !valid(value)) throw new TypeError("Invalid script data");
      setLoaded({ key, data: value });
    }).catch(() => { if (!controller.signal.aborted) setLoaded({ key, error: true }); });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `valid` is a stable shape check; the key covers the request.
  }, [key, path]);
  return { data: loaded?.key === key ? loaded.data : undefined, error: loaded?.key === key && Boolean(loaded.error), retry: () => setReload((value) => value + 1) };
}

function sizeText(bytes: number, locale: string) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toLocaleString(locale, { maximumFractionDigits: value >= 10 || unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

/**
 * When the worker last listed Google Drive (apps/api/app/video_scripts/service.py) and what came
 * of it. The button only asks the worker to list Drive again on its next round.
 */
function DriveSync({ sync, copy, locale, onAsked }: { sync: ScriptSync; copy: Copy; locale: string; onAsked: (value: ScriptSync) => void }) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const when = (value: string | null) => (value ? new Date(value).toLocaleString(locale) : copy.sync.neverTime);
  const request = async () => {
    setSending(true);
    setFailed(false);
    try {
      onAsked(await api<ScriptSync>("/admin/video-scripts/drive-sync", { method: "POST" }));
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };
  return <div className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm" data-testid="script-drive-sync">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <AdminStatusPill status={sync.status === "failed" ? "failed" : sync.checked_at ? "ok" : "warning"}>Google Drive</AdminStatusPill>
      <span>{sync.checked_at ? videoScriptsText(copy.sync.line, { checked: when(sync.checked_at), episodes: sync.episodes }) : copy.sync.never}</span>
      <Button secondary onClick={request} disabled={sending || Boolean(sync.requested_at)}>{sending ? copy.sync.sending : copy.sync.button}</Button>
    </div>
    {sync.requested_at && <p className="text-[var(--muted)]">{copy.sync.requested}</p>}
    {sync.status === "partial" && sync.remaining > 0 && <p className="text-[var(--muted)]">{videoScriptsText(copy.sync.partial, { remaining: sync.remaining })}</p>}
    {sync.status === "failed" && sync.error && <p className="break-words text-[var(--danger,#b42318)] [overflow-wrap:anywhere]">{videoScriptsText(copy.sync.failed, { error: sync.error })}</p>}
    {failed && <p className="text-[var(--danger,#b42318)]" role="alert">{copy.sync.sendFailed}</p>}
    {sync.listed.length > 0 && <details className="text-xs text-[var(--muted)]"><summary className="cursor-pointer">{copy.sync.listed}</summary>
      <ul className="mt-1 grid gap-1">{sync.listed.map((item) => <li key={item.series}>{videoScriptsText(item.found ? copy.sync.listedSeries : copy.sync.listedMissing, { series: item.series, episodes: item.episodes })}</li>)}</ul>
    </details>}
  </div>;
}

function EpisodeTexts({ episode, copy }: { episode: ScriptEpisode; copy: Copy }) {
  const [picked, setPicked] = useState(episode.docs[0]?.name ?? "");
  const shown = episode.docs.find((doc) => doc.name === picked) ?? episode.docs[0];
  const query = shown ? new URLSearchParams({ path: episode.path, name: shown.name }).toString() : "";
  const { data, error, retry } = useLoad<ScriptText>(shown ? `/admin/video-scripts/document?${query}` : null, (value) => typeof value.text === "string");
  if (!shown) return <p className="pt-3 text-[var(--muted)]">{copy.noDocs}</p>;
  return <div className="grid min-w-0 gap-3 pt-3">
    <div role="tablist" aria-label={copy.docsLabel} className="flex flex-wrap gap-2">
      {episode.docs.map((doc) => <Button key={doc.name} secondary={doc.name !== shown.name} role="tab" aria-selected={doc.name === shown.name} onClick={() => setPicked(doc.name)}>{doc.name}</Button>)}
    </div>
    {shown.url && <a href={shown.url} target="_blank" rel="noreferrer" className={`${linkClass} text-xs`}>{copy.driveFile}</a>}
    {error ? <AdminErrorState title={copy.error} detail={copy.errorDetail} retry={retry} retryLabel={copy.retry} />
      : data ? <div role="tabpanel" className={textClass}>{data.text}</div> : <AdminSkeleton label={copy.loading} />}
  </div>;
}

function SiteState({ episode, copy, locale, onOpenVideo }: { episode: ScriptEpisode; copy: Copy; locale: string; onOpenVideo?: (slug: string) => void }) {
  const site = episode.site;
  if (!site) return <AdminStatusPill status="inactive">{copy.site.missing}</AdminStatusPill>;
  const time = site.youtube_publish_at ? new Date(site.youtube_publish_at).toLocaleString(locale) : "";
  return <>
    <AdminStatusPill status={SITE_TONES[site.state] ?? "pending"}>{videoScriptsText(copy.site[site.state] ?? copy.site.working, { time })}</AdminStatusPill>
    {site.youtube_video_id && <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(site.youtube_video_id)}`} target="_blank" rel="noreferrer" className={linkClass}>{copy.site.youtube}</a>}
    {onOpenVideo && SLUG.test(episode.slug) && <Button secondary onClick={() => onOpenVideo(episode.slug)}>{copy.site.open}</Button>}
  </>;
}

function Episode({ episode, copy, locale, onOpenVideo }: { episode: ScriptEpisode; copy: Copy; locale: string; onOpenVideo?: (slug: string) => void }) {
  const [open, setOpen] = useState(false);
  const modified = episode.modified_at ? new Date(episode.modified_at).toLocaleString(locale) : copy.sync.neverTime;
  return <article className="min-w-0 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4" data-testid="script-episode">
    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
      <span className="font-semibold">{episode.series}</span><span>{episode.category}</span><span className="font-semibold">{episode.code}</span>
      <span className="break-all font-mono">{episode.slug}</span>
    </div>
    <h3 className="mt-2 break-words font-bold">{episode.site?.title ?? episode.slug}</h3>
    <div className="mt-2 flex flex-wrap gap-2">{PARTS.map((key) => <AdminStatusPill key={key} status={episode.has.includes(key) ? "active" : "inactive"}>{copy.parts[key]}</AdminStatusPill>)}</div>
    <p className="mt-2 text-xs text-[var(--muted)]">{videoScriptsText(copy.filesLine, { files: episode.files, size: sizeText(episode.bytes, locale), modified })}</p>
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      <SiteState episode={episode} copy={copy} locale={locale} onOpenVideo={onOpenVideo} />
      {episode.folder_url && <a href={episode.folder_url} target="_blank" rel="noreferrer" className={linkClass}>{copy.folder}</a>}
    </div>
    <details className="mt-3 text-sm" onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
      <summary className="min-h-11 cursor-pointer content-center font-bold text-[var(--teal)]">{open ? copy.close : copy.read}</summary>
      {open && <EpisodeTexts episode={episode} copy={copy} />}
    </details>
  </article>;
}

/**
 * The episode scripts on Google Drive as the host's worker last listed them: which parts of each
 * episode Drive holds, the same video's state on the site, and the script and review notes to
 * read. Read-only. The scripts packaged with the deploy (old AI dramas) stay below, folded.
 */
export function AdminVideoScripts({ onOpenVideo }: { onOpenVideo?: (slug: string) => void }) {
  const locale = useLocale();
  const copy = videoScriptsCopy(locale);
  const [series] = useAdminQueryValue("drive_series", "", isName);
  const [category] = useAdminQueryValue("drive_category", "", isName);
  const [query] = useAdminQueryValue("drive_q", "", isQuery);
  const [pageValue] = useAdminQueryValue("drive_page", "1", isPage);
  const [text, setText] = useState(query);
  const [asked, setAsked] = useState<ScriptSync>();
  const params = new URLSearchParams({ page: pageValue, page_size: String(PAGE_SIZE) });
  if (series) params.set("series", series);
  if (series && category) params.set("category", category);
  if (query.trim()) params.set("q", query.trim());
  const { data, error, retry } = useLoad<ScriptPage>(`/admin/video-scripts?${params.toString()}`, (value) => Array.isArray(value.items) && Boolean(value.sync));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const page = Number(pageValue);
  return <section aria-label={copy.title} className="grid min-w-0 gap-4">
    <header>
      <h2 className="text-xl font-black">{copy.title}</h2>
      <p className="mt-2 max-w-3xl text-sm leading-7 text-[var(--muted)]">{copy.description}</p>
    </header>
    {error ? <AdminErrorState title={copy.error} detail={copy.errorDetail} retry={retry} retryLabel={copy.retry} /> : !data ? <AdminSkeleton label={copy.loading} /> : <>
      <DriveSync sync={asked ?? data.sync} copy={copy} locale={locale} onAsked={setAsked} />
      <div role="group" aria-label={copy.seriesLabel} className="flex flex-wrap gap-2">
        <Button secondary={Boolean(series)} aria-pressed={!series} onClick={() => updateAdminQuery({ drive_series: "", drive_category: "", drive_page: "" })}>{copy.allSeries} {data.series.reduce((sum, item) => sum + item.count, 0)}</Button>
        {data.series.map((item) => <Button key={item.name} secondary={item.name !== series} aria-pressed={item.name === series} onClick={() => updateAdminQuery({ drive_series: item.name, drive_category: "", drive_page: "" })}>{item.name} {item.count}</Button>)}
      </div>
      <AdminFilterBar>
        {series && data.categories.length > 0 && <label className="grid min-w-0 gap-1 text-sm font-semibold">{copy.categoryLabel}
          <select value={category} onChange={(event) => updateAdminQuery({ drive_category: event.target.value, drive_page: "" })} className={selectClass}>
            <option value="">{copy.allCategories}</option>
            {data.categories.map((item) => <option key={item.name} value={item.name}>{item.name} ({item.count})</option>)}
          </select>
        </label>}
        <form onSubmit={(event) => { event.preventDefault(); updateAdminQuery({ drive_q: text.trim(), drive_page: "" }); }} className="flex min-w-0 flex-1 flex-wrap items-end gap-2">
          <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold">{copy.search}
            <input type="search" maxLength={100} value={text} onChange={(event) => setText(event.target.value)} className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 font-normal" />
          </label>
          <Button secondary type="submit">{copy.searchButton}</Button>
        </form>
      </AdminFilterBar>
      <p role="status" className="text-sm text-[var(--muted)]">{videoScriptsText(copy.results, { count: data.total })}</p>
      {data.items.length ? <div className="grid min-w-0 gap-3">{data.items.map((episode) => <Episode key={episode.path} episode={episode} copy={copy} locale={locale} onOpenVideo={onOpenVideo} />)}</div>
        : <AdminEmptyState title={copy.empty} detail={copy.emptyDetail} />}
      {pages > 1 && <nav aria-label={videoScriptsText(copy.page, { page, pages })} className="flex flex-wrap items-center gap-3 text-sm">
        <Button secondary disabled={page <= 1} onClick={() => updateAdminQuery({ drive_page: page - 1 <= 1 ? "" : String(page - 1) })}>{copy.previous}</Button>
        <span>{videoScriptsText(copy.page, { page, pages })}</span>
        <Button secondary disabled={page >= pages} onClick={() => updateAdminQuery({ drive_page: String(page + 1) })}>{copy.next}</Button>
      </nav>}
    </>}
    <LegacyDramas title={copy.legacyTitle} />
  </section>;
}

function LegacyDramas({ title }: { title: string }) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-2xl border border-[var(--line)] p-4" onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
    <summary className="min-h-11 cursor-pointer content-center font-bold">{title}</summary>
    {open && <div className="pt-4"><AdminVideoDramas /></div>}
  </details>;
}
