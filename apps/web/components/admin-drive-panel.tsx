"use client";

import { useLocale } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { AdminErrorState, AdminSkeleton, AdminStatusPill } from "@/components/admin-ui";
import { VideoBackupCard } from "@/components/admin-video-backup";
import { Button, Tabs, panelClass } from "@/components/community/ui";
import { Link } from "@/i18n/navigation";
import { adminDriveCopy, adminDriveText } from "@/lib/admin-drive-copy";
import { useAdminQueryState } from "@/lib/admin-workspace-navigation";
import { api } from "@/lib/api";

type Copy = ReturnType<typeof adminDriveCopy>;
type Section = keyof Copy["sync"]["sections"];
export type DriveTone = keyof Copy["tones"];
export type DriveSync = {
  checked_at: string | null; status: "ok" | "partial" | "failed" | null; error: string | null;
  problems: { section: string; message: string }[]; requested_at: string | null;
};
export type DriveBackup = {
  enabled: boolean; path: string; problem: string | null; uploaded: number; backed_up: number; unfinished: number; overdue: number;
  space: { free_bytes: number | null; total_bytes: number | null; at: string | null };
};
export type DriveDumps = {
  found: boolean; read_at: string | null; runs: number; oldest_at: string | null; stale: boolean;
  newest: { name: string; at: string | null; files: number; bytes: number; folder_url: string | null } | null;
};
export type DriveRules = {
  found: boolean; read_at: string | null; changelog_url: string | null;
  files: { path: string; folder: string; name: string; bytes: number; modified_at: string | null; url: string | null }[];
  changelog: { at: string | null; agent: string | null; target: string | null; sha: string | null; note: string }[];
};
export type DriveSheets = { found: boolean; read_at: string | null; files: { name: string; modified_at: string | null; url: string | null }[] };
export type DriveOverview = {
  sync: DriveSync; backup: DriveBackup; database: DriveDumps | null; rules: DriveRules | null; sheets: DriveSheets | null;
  scripts: { episodes: number; checked_at: string | null };
};
export type DriveSummary = Pick<DriveOverview, "sync" | "backup" | "database">;

const TABS = ["backup", "rules", "sheets"] as const;
const linkClass = "font-semibold text-[var(--teal)] underline-offset-4 hover:underline";
const dangerClass = "break-words text-[var(--danger,#b42318)] [overflow-wrap:anywhere]";
const cardClass = "grid content-start gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4";
const external = { target: "_blank", rel: "noreferrer" } as const;

export function driveSizeText(bytes: number, locale: string) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toLocaleString(locale, { maximumFractionDigits: value >= 10 || unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

/** The cards' lines about the videos' backup, shared with the dashboard. */
export function driveBackupLines(backup: DriveBackup, copy: Copy): { tone: DriveTone; lines: string[] } {
  if (!backup.enabled) return { tone: "warning", lines: [copy.cards.videosOff] };
  const lines = [backup.uploaded === 0 ? copy.cards.videosNone : backup.unfinished === 0
    ? adminDriveText(copy.cards.videosAll, { uploaded: backup.uploaded })
    : adminDriveText(copy.cards.videosSome, { backedUp: backup.backed_up, uploaded: backup.uploaded, unfinished: backup.unfinished })];
  if (backup.overdue > 0) lines.push(adminDriveText(copy.cards.videosOverdue, { overdue: backup.overdue }));
  if (backup.problem) lines.push(adminDriveText(copy.cards.backupProblem, { problem: backup.problem }));
  return { tone: backup.problem || backup.overdue > 0 ? "failed" : backup.unfinished > 0 ? "pending" : "ok", lines };
}

/** The cards' lines about the nightly database copy, shared with the dashboard. */
export function driveDatabaseLines(database: DriveDumps | null, copy: Copy, locale: string): { tone: DriveTone; lines: string[] } {
  if (!database) return { tone: "warning", lines: [copy.cards.databaseUnread] };
  const newest = database.newest;
  if (!newest) return { tone: "failed", lines: [copy.cards.databaseNone] };
  const when = (value: string | null) => (value ? new Date(value).toLocaleString(locale) : copy.never);
  const lines = [adminDriveText(copy.cards.databaseNewest, { time: when(newest.at) }), adminDriveText(copy.cards.databaseSize, { size: driveSizeText(newest.bytes, locale), files: newest.files })];
  if (database.stale) lines.push(copy.cards.databaseStale);
  return { tone: database.stale ? "failed" : "ok", lines };
}

const isOverview = (value: DriveOverview) => Boolean(value.sync && value.backup && value.scripts && Array.isArray(value.sync.problems));

/**
 * When the worker last read Google Drive (apps/api/app/drive_overview/admin_service.py) and what
 * it could not read. The button only asks the worker to read Drive again on its next round.
 */
function DriveSyncLine({ sync, copy, locale, onAsked }: { sync: DriveSync; copy: Copy; locale: string; onAsked: (value: DriveSync) => void }) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = async () => {
    setSending(true);
    setFailed(false);
    try {
      onAsked(await api<DriveSync>("/admin/drive/sync", { method: "POST" }));
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };
  const section = (key: string) => copy.sync.sections[key as Section] ?? key;
  return <div className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm" data-testid="drive-sync">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <AdminStatusPill status={sync.status === "failed" ? "failed" : sync.status === "partial" || !sync.checked_at ? "warning" : "ok"}>Google Drive</AdminStatusPill>
      <span>{sync.checked_at ? adminDriveText(copy.sync.line, { checked: new Date(sync.checked_at).toLocaleString(locale) }) : copy.sync.never}</span>
      <Button secondary onClick={request} disabled={sending || Boolean(sync.requested_at)}>{sending ? copy.sync.sending : copy.sync.button}</Button>
    </div>
    {sync.requested_at && <p className="text-[var(--muted)]">{copy.sync.requested}</p>}
    {sync.status === "failed" && sync.error && <p className={dangerClass}>{adminDriveText(copy.sync.failed, { error: sync.error })}</p>}
    {sync.problems.map((problem) => <p key={problem.section} className={dangerClass}>{adminDriveText(copy.sync.problem, { section: section(problem.section), message: problem.message })}</p>)}
    {failed && <p className="text-[var(--danger,#b42318)]" role="alert">{copy.sync.sendFailed}</p>}
  </div>;
}

function StatCard({ title, tone, toneLabel, lines, children }: { title: string; tone: DriveTone; toneLabel: string; lines: string[]; children?: ReactNode }) {
  return <article className={cardClass} aria-label={title}>
    <div className="flex items-center justify-between gap-2"><h2 className="text-base font-bold">{title}</h2><AdminStatusPill status={tone}>{toneLabel}</AdminStatusPill></div>
    {lines.map((line, index) => <p key={line} className={index === 0 ? "font-semibold" : "text-sm text-[var(--muted)]"}>{line}</p>)}
    {children && <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">{children}</div>}
  </article>;
}

function BackupTab({ data, copy, locale }: { data: DriveOverview; copy: Copy; locale: string }) {
  const when = (value: string | null) => (value ? new Date(value).toLocaleString(locale) : copy.never);
  const videos = driveBackupLines(data.backup, copy);
  const database = driveDatabaseLines(data.database, copy, locale);
  const { space } = data.backup;
  const known = space.free_bytes != null && space.total_bytes != null;
  const spaceLines = known
    ? [adminDriveText(copy.cards.spaceLine, { free: driveSizeText(space.free_bytes ?? 0, locale), total: driveSizeText(space.total_bytes ?? 0, locale) }), adminDriveText(copy.cards.asOf, { time: when(space.at) })]
    : [copy.cards.spaceUnknown];
  const low = known && (space.free_bytes ?? 0) < (space.total_bytes ?? 0) * 0.05;
  const spaceTone: DriveTone = !known ? "warning" : low ? "failed" : "ok";
  const scriptsTone: DriveTone = data.scripts.checked_at ? "ok" : "warning";
  if (data.database?.newest && data.database.runs > 0) database.lines.push(adminDriveText(copy.cards.databaseKept, { runs: data.database.runs, oldest: when(data.database.oldest_at) }));
  return <div className="grid gap-5">
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard title={copy.cards.videos} tone={videos.tone} toneLabel={copy.tones[videos.tone]} lines={videos.lines}><a className={linkClass} href="#video-backup-settings">{copy.cards.details}</a></StatCard>
      <StatCard title={copy.cards.space} tone={spaceTone} toneLabel={copy.tones[spaceTone]} lines={spaceLines} />
      <StatCard title={copy.cards.database} tone={database.tone} toneLabel={copy.tones[database.tone]} lines={database.lines}>
        {data.database?.newest?.folder_url && <a className={linkClass} href={data.database.newest.folder_url} {...external}>{copy.cards.openFolder}</a>}
      </StatCard>
      <StatCard title={copy.cards.scripts} tone={scriptsTone} toneLabel={copy.tones[scriptsTone]} lines={[data.scripts.checked_at ? adminDriveText(copy.cards.scriptsLine, { episodes: data.scripts.episodes }) : copy.cards.scriptsUnread]}>
        <Link className={linkClass} href="/admin/videos?tab=scripts">{copy.cards.openScripts}</Link>
      </StatCard>
    </div>
    {/* The videos' own backup: where it goes, each video's state and the connection test (docs/videos/BACKUP.md). */}
    <VideoBackupCard />
  </div>;
}

function RulesTab({ rules, copy, locale }: { rules: DriveRules | null; copy: Copy; locale: string }) {
  const [filter, setFilter] = useState("");
  if (!rules) return <p className={`${panelClass} text-[var(--muted)]`}>{copy.rules.unread}</p>;
  const when = (value: string | null) => (value ? new Date(value).toLocaleString(locale) : copy.never);
  const day = (value: string | null) => (value ? new Date(value).toLocaleDateString(locale) : copy.never);
  const needle = filter.trim().toLocaleLowerCase();
  const shown = rules.files.filter((file) => !needle || file.path.toLocaleLowerCase().includes(needle));
  const folders = [...new Set(shown.map((file) => file.folder))].sort((a, b) => a.localeCompare(b, locale));
  return <div className="grid gap-5">
    <p className="max-w-4xl text-sm leading-7 text-[var(--muted)]">{copy.rules.intro} {adminDriveText(copy.rules.readAt, { time: when(rules.read_at) })}</p>
    {!rules.found && <p className={`${panelClass} text-[var(--muted)]`}>{copy.rules.none}</p>}
    <section className={`${panelClass} grid gap-3`} aria-labelledby="drive-rules-changelog">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="drive-rules-changelog" className="text-xl font-bold">{copy.rules.changelog}</h2>
        {rules.changelog_url && <a className={linkClass} href={rules.changelog_url} {...external}>{copy.rules.changelogOpen}</a>}
      </div>
      {rules.changelog.length === 0 ? <p className="text-[var(--muted)]">{copy.rules.changelogNone}</p> : <ol className="grid gap-3">{rules.changelog.map((entry, index) => <li key={`${entry.at}|${entry.target}|${entry.sha}|${index}`} className="grid gap-1 border-b border-[var(--line)] pb-3 text-sm last:border-b-0 last:pb-0" data-testid="drive-rule-change">
        {(entry.at || entry.target) && <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--muted)]">
          {entry.at && <time dateTime={entry.at}>{when(entry.at)}</time>}
          {entry.agent && <AdminStatusPill status="inactive">{entry.agent}</AdminStatusPill>}
          {entry.target && <code className="break-all font-mono text-xs text-[var(--ink)]">{entry.target}</code>}
        </p>}
        <p className="break-words leading-7 [overflow-wrap:anywhere]">{entry.note}</p>
      </li>)}</ol>}
    </section>
    {rules.found && <section className={`${panelClass} grid gap-4`} aria-labelledby="drive-rules-files">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="drive-rules-files" className="text-xl font-bold">{copy.rules.files} <span className="text-sm font-normal text-[var(--muted)]">{adminDriveText(copy.rules.count, { files: shown.length })}</span></h2>
        <label className="grid gap-1 text-sm font-semibold">{copy.rules.filter}<input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} className="min-h-11 w-64 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 font-normal" /></label>
      </div>
      {shown.length === 0 && <p className="text-[var(--muted)]">{copy.rules.noMatch}</p>}
      {folders.map((folder) => <div key={folder} className="grid gap-1" data-testid="drive-rule-folder">
        <h3 className="font-bold">{folder || copy.rules.root}</h3>
        <div className="overflow-x-auto"><table className="w-full table-fixed text-left text-sm">
          <thead className="text-xs text-[var(--muted)]"><tr><th scope="col" className="py-1 pr-3 font-semibold">{copy.rules.file}</th><th scope="col" className="hidden w-24 py-1 pr-3 font-semibold sm:table-cell">{copy.rules.size}</th><th scope="col" className="w-28 py-1 font-semibold sm:w-52">{copy.rules.modified}</th></tr></thead>
          <tbody>{shown.filter((file) => file.folder === folder).map((file) => <tr key={file.path} className="border-t border-[var(--line)]">
            <td className="py-2 pr-3 break-all">{file.url ? <a className={linkClass} href={file.url} {...external}>{file.name}</a> : file.name}</td>
            <td className="hidden whitespace-nowrap py-2 pr-3 text-[var(--muted)] sm:table-cell">{driveSizeText(file.bytes, locale)}</td>
            {/* A phone has room for the day; the time of day joins it from the sm breakpoint. */}
            <td className="whitespace-nowrap py-2 text-[var(--muted)]"><span className="sm:hidden">{day(file.modified_at)}</span><span className="hidden sm:inline">{when(file.modified_at)}</span></td>
          </tr>)}</tbody>
        </table></div>
      </div>)}
    </section>}
  </div>;
}

function SheetsTab({ sheets, copy, locale }: { sheets: DriveSheets | null; copy: Copy; locale: string }) {
  if (!sheets) return <p className={`${panelClass} text-[var(--muted)]`}>{copy.sheets.unread}</p>;
  const when = (value: string | null) => (value ? new Date(value).toLocaleString(locale) : copy.never);
  return <div className="grid gap-4">
    <p className="max-w-4xl text-sm leading-7 text-[var(--muted)]">{copy.sheets.intro} {adminDriveText(copy.sheets.readAt, { time: when(sheets.read_at) })}</p>
    {!sheets.found ? <p className={`${panelClass} text-[var(--muted)]`}>{copy.sheets.none}</p> : sheets.files.length === 0 ? <p className={`${panelClass} text-[var(--muted)]`}>{copy.sheets.empty}</p>
      : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{sheets.files.map((sheet) => <li key={sheet.name} className={cardClass} data-testid="drive-sheet">
        {sheet.url ? <a className={`${linkClass} break-words text-base`} href={sheet.url} {...external}>{sheet.name}</a> : <span className="break-words text-base font-semibold">{sheet.name}</span>}
        <span className="text-sm text-[var(--muted)]">{adminDriveText(copy.sheets.modified, { time: when(sheet.modified_at) })}</span>
      </li>)}</ul>}
  </div>;
}

/** /admin/drive: what is on Google Drive beyond one video, as the worker last read it. */
export function AdminDrivePanel() {
  const locale = useLocale();
  const copy = adminDriveCopy(locale);
  const [tab, setTab] = useAdminQueryState("tab", TABS, "backup");
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<{ key: number; data?: DriveOverview; error?: boolean }>();
  const [asked, setAsked] = useState<{ key: number; sync: DriveSync }>();
  useEffect(() => {
    const controller = new AbortController();
    api<DriveOverview>("/admin/drive", { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      if (!value || !isOverview(value)) throw new TypeError("Invalid Drive overview");
      setLoaded({ key: reload, data: value });
    }).catch(() => { if (!controller.signal.aborted) setLoaded({ key: reload, error: true }); });
    return () => controller.abort();
  }, [reload]);
  const current = loaded?.key === reload ? loaded : undefined;
  if (current?.error) return <AdminErrorState title={copy.loadFailed} detail={copy.loadFailedDetail} retry={() => setReload((value) => value + 1)} retryLabel={copy.retry} />;
  const data = current?.data;
  if (!data) return <AdminSkeleton label={copy.loading} />;
  const sync = asked?.key === reload ? asked.sync : data.sync;
  return <div className="mt-7 grid gap-5">
    <DriveSyncLine sync={sync} copy={copy} locale={locale} onAsked={(value) => setAsked({ key: reload, sync: value })} />
    <Tabs value={tab} onChange={(value) => setTab(value as (typeof TABS)[number])} label={copy.tabsLabel} items={TABS.map((value) => ({ value, label: copy.tabs[value] }))}>
      {tab === "backup" && <BackupTab data={data} copy={copy} locale={locale} />}
      {tab === "rules" && <RulesTab rules={data.rules} copy={copy} locale={locale} />}
      {tab === "sheets" && <SheetsTab sheets={data.sheets} copy={copy} locale={locale} />}
    </Tabs>
  </div>;
}
