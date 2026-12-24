"use client";

import { ArrowRight, HardDrive } from "lucide-react";
import { useLocale } from "next-intl";
import { useEffect, useState } from "react";
import { driveBackupLines, driveDatabaseLines, driveSizeText, type DriveSummary, type DriveTone } from "@/components/admin-drive-panel";
import { AdminStatusPill } from "@/components/admin-ui";
import { Link } from "@/i18n/navigation";
import { adminDriveCopy, adminDriveText } from "@/lib/admin-drive-copy";
import { api } from "@/lib/api";

/**
 * The dashboard's line on Google Drive: videos not backed up yet, the space left, the nightly
 * database copy and when the host last read it (/admin/drive has the rest). It shows nothing
 * when the numbers cannot be read, so the dashboard stays whole.
 */
export function AdminDriveSummary() {
  const locale = useLocale();
  const copy = adminDriveCopy(locale);
  const [data, setData] = useState<DriveSummary>();
  useEffect(() => {
    const controller = new AbortController();
    api<DriveSummary>("/admin/drive/summary", { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted && value?.sync && value.backup) setData(value);
    }).catch(() => undefined);
    return () => controller.abort();
  }, []);
  if (!data) return null;
  const videos = driveBackupLines(data.backup, copy);
  const database = driveDatabaseLines(data.database, copy, locale);
  const { space } = data.backup;
  const rows: { key: string; title: string; tone: DriveTone; lines: string[] }[] = [
    { key: "videos", title: copy.cards.videos, ...videos },
    ...(space.free_bytes != null && space.total_bytes != null ? [{
      key: "space", title: copy.cards.space, tone: space.free_bytes < space.total_bytes * 0.05 ? "failed" as const : "ok" as const,
      lines: [adminDriveText(copy.cards.spaceLine, { free: driveSizeText(space.free_bytes, locale), total: driveSizeText(space.total_bytes, locale) })],
    }] : []),
    { key: "database", title: copy.cards.database, ...database },
  ];
  const read = data.sync.checked_at ? adminDriveText(copy.dashboard.lastRead, { time: new Date(data.sync.checked_at).toLocaleString(locale) }) : copy.dashboard.neverRead;
  return <section aria-labelledby="admin-drive-summary" className="rounded-[1.6rem] border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] md:p-6" data-testid="admin-drive-summary">
    <div className="flex flex-wrap items-center gap-3">
      <span className="grid size-10 place-items-center rounded-xl bg-[var(--paper)]"><HardDrive aria-hidden size={20} /></span>
      <div className="min-w-0 flex-1"><h2 id="admin-drive-summary" className="text-xl font-bold">{copy.title}</h2><p className="text-sm text-[var(--muted)]">{read}</p></div>
      <Link href="/admin/drive" className="inline-flex min-h-11 items-center gap-1 font-semibold text-[var(--teal)]">{copy.dashboard.open}<ArrowRight aria-hidden size={16} /></Link>
    </div>
    <ul className="mt-4 grid gap-3 md:grid-cols-3">{rows.map((row) => <li key={row.key} className="flex items-start justify-between gap-3 rounded-xl bg-[var(--paper)] p-3">
      <span className="min-w-0"><strong className="block text-sm">{row.title}</strong>{row.lines.map((line) => <span key={line} className="block text-xs leading-5 text-[var(--muted)]">{line}</span>)}</span>
      <AdminStatusPill status={row.tone}>{copy.tones[row.tone]}</AdminStatusPill>
    </li>)}</ul>
  </section>;
}
