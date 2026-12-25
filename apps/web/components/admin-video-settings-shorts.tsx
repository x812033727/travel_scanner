"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { AdminErrorState } from "@/components/admin-ui";
import { Panel, SaveRow, type Voice, VoiceFields, type VoiceOptions } from "@/components/admin-video-settings";
import { fieldClass } from "@/components/community/ui";
import { api } from "@/lib/api";

// What a Short made in a conversation is held to, in the shared part of the settings tab: its
// length, voice and languages, whether it is made for children, and whether passed checks approve
// it. tools/video/shorts reads them (GET /video/automation/shorts/settings) and the site checks a
// pushed Short against them. The calendar, the budgets, the standing consent and the rest of the
// Shorts settings belonged to the host's own line, which is retired
// (apps/api/app/video_automation/retired.py); a save here leaves them as they are stored.
export const SHORTS_LOCALES = ["en", "ja", "ko"] as const;
type ShortsLocale = (typeof SHORTS_LOCALES)[number];
export type ShortsMaking = { seconds_min: number; seconds_max: number; voice: Voice; locales: ShortsLocale[]; made_for_kids: boolean; auto_approve: boolean };
const KEYS = ["seconds_min", "seconds_max", "voice", "locales", "made_for_kids", "auto_approve"] as const satisfies ReadonlyArray<keyof ShortsMaking>;
const SETTINGS = "/admin/video-shorts/settings";
const message = (problem: unknown) => (problem instanceof Error ? problem.message : "");

/** The fields this card edits, picked out of the whole settings the API answers with. */
export const shortsMaking = (settings: ShortsMaking): ShortsMaking => Object.fromEntries(KEYS.map((key) => [key, settings[key]])) as ShortsMaking;

export function AdminVideoSettingsShorts({ voices, canManage }: { voices: VoiceOptions; canManage: boolean }) {
  const t = useTranslations("admin.videoSettings");
  const [draft, setDraft] = useState<ShortsMaking | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<ShortsMaking>(SETTINGS).then((value) => { setDraft(shortsMaking(value)); setLoadError(""); }).catch((problem: unknown) => setLoadError(message(problem) || t("shortsLoadError")));
  }, [t]);
  useEffect(load, [load]);
  if (loadError) return <AdminErrorState title={t("shortsLoadError")} detail={loadError} retry={load} retryLabel={t("retry")} />;
  if (!draft) return <p className="text-[var(--muted)]">{t("loading")}</p>;
  const disabled = !canManage || busy;
  const edit = (change: Partial<ShortsMaking>) => { setDraft((current) => (current ? { ...current, ...change } : current)); setSaved(false); };
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      setDraft(shortsMaking(await api<ShortsMaking>(SETTINGS, { method: "PUT", body: JSON.stringify(draft) })));
      setSaved(true);
    } catch (problem) {
      setError(message(problem) || t("saveError"));
    } finally {
      setBusy(false);
    }
  };
  const seconds = (key: "seconds_min" | "seconds_max") => <label className="block text-sm font-semibold">{t(`fields.shorts_${key}`)}
    <input className={fieldClass} type="number" min={10} max={180} value={draft[key]} disabled={disabled} onChange={(event) => edit({ [key]: Number(event.target.value) })} />
  </label>;
  return <Panel title={t("shortsTitle")}>
    <p className="text-sm leading-6 text-[var(--muted)]">{t("shortsHelp")}</p>
    <div className="grid gap-3 md:grid-cols-2">{seconds("seconds_min")}{seconds("seconds_max")}</div>
    <VoiceFields voice={draft.voice} options={voices} disabled={disabled} onChange={(change) => edit({ voice: { ...draft.voice, ...change } })} />
    <fieldset className="flex flex-wrap gap-5"><legend className="mb-2 text-sm font-semibold">{t("fields.shorts_locales")}</legend>
      {SHORTS_LOCALES.map((locale) => <label key={locale} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={draft.locales.includes(locale)} disabled={disabled}
        onChange={(event) => edit({ locales: SHORTS_LOCALES.filter((each) => (each === locale ? event.target.checked : draft.locales.includes(each))) })} />{t(`locales.${locale}`)}</label>)}
    </fieldset>
    <p className="text-sm leading-6 text-[var(--muted)]">{t("shortsLocalesHelp")}</p>
    <label className="flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={draft.auto_approve} disabled={disabled} onChange={(event) => edit({ auto_approve: event.target.checked })} />{t("fields.shorts_auto_approve")}</label>
    <label className="flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={draft.made_for_kids} disabled={disabled} onChange={(event) => edit({ made_for_kids: event.target.checked })} />{t("fields.shorts_made_for_kids")}</label>
    <SaveRow label={t("saveShorts")} busy={busy} saved={saved} error={error} disabled={disabled} onSave={() => void submit()} />
  </Panel>;
}
