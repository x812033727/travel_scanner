"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import {
  type DramaSettings, LocaleDefaults, MEDIA_PROVIDERS, mediaBody, type MediaOptions, type MediaProvider, mediaChoice, mediaProviderLabels,
  normalizeDrama, Panel, SaveRow, type SectionProps, useSettingsSave,
} from "@/components/admin-video-settings";
import { fieldClass } from "@/components/community/ui";
import { Link } from "@/i18n/navigation";
import { settingsHref } from "@/lib/admin-settings-ownership";

// Paid pictures, clips and music, in the shared part of the settings tab: the switch, the models,
// the clip's shape, the caps, and what approves itself, for every video of the drama format made in
// a conversation and for the brand stories. They are the fields of the API's drama object that
// apps/api/app/video_media and app/video_reviews read, and this card saves those alone; the ones
// only the retired drama line of the host read have no form any more
// (apps/api/app/video_automation/retired.py).

/**
 * The media vendors the chosen models need and the site has no key for, in the catalog's order.
 * The API refuses to turn paid media on while any of them is missing (settings.py drama_problems),
 * so the page says so before the owner presses save.
 */
export function missingMediaKeys(drama: Pick<DramaSettings, "image_provider" | "clip_provider" | "music_provider">, configured: readonly string[]): MediaProvider[] {
  const wanted = new Set<string>([drama.image_provider, drama.clip_provider, drama.music_provider]);
  return MEDIA_PROVIDERS.filter((provider) => wanted.has(provider) && !configured.includes(provider));
}

// The numbers carry the API's bounds; the budgets open wide on purpose (the owner chose to start
// without a cap on 2026-09-26 and to lower them after the pilot).
const numberFields = {
  shape: [["max_clips_per_video", 1, 120], ["max_retakes_per_shot", 0, 5], ["judge_min_score", 0, 10]],
  budget: [["max_usd_per_video", 0, 10_000], ["monthly_images_budget", 0, 100_000], ["monthly_clip_seconds_budget", 0, 100_000], ["monthly_judge_calls_budget", 0, 100_000], ["monthly_music_budget", 0, 100_000]],
} as const;
type NumberField = (typeof numberFields)[keyof typeof numberFields][number][0];
// Each approval's switch and the message key of its label.
const approvals = [
  ["auto_pick_look", "drama_auto_pick_look"], ["drama_auto_approve_audio", "auto_approve_audio"],
  ["auto_approve_storyboard", "drama_auto_approve_storyboard"], ["drama_auto_approve_final", "auto_approve_final"],
] as const;

export function AdminVideoSettingsMedia({ view, canManage, onSaved }: Omit<SectionProps, "prompts">) {
  const t = useTranslations("admin.videoSettings");
  const locale = useLocale();
  const [drama, setDrama] = useState<DramaSettings>(() => normalizeDrama(view.drama));
  const { busy, error, saved, save, touch } = useSettingsSave(onSaved);
  const disabled = !canManage || busy;
  const edit = (change: Partial<DramaSettings>) => { setDrama((current) => ({ ...current, ...change })); touch(); };
  const numberInput = ([key, min, max]: readonly [NumberField, number, number]) => <label key={key} className="block text-sm font-semibold">{t(`fields.drama_${key}`)}
    <input className={fieldClass} type="number" min={min} max={max} value={drama[key]} disabled={disabled} onChange={(event) => edit({ [key]: Number(event.target.value) })} />
  </label>;
  const configured = (provider: MediaProvider) => view.configured_providers.includes(provider);
  const clipModel = mediaChoice(view.media_options, "clips", drama.clip_provider, drama.clip_model);
  const missing = drama.drama_enabled ? missingMediaKeys(drama, view.configured_providers) : [];
  /** One provider select and one model select for a kind of media, the model list following the provider. */
  const mediaPicker = (kind: keyof MediaOptions, providerKey: "image_provider" | "clip_provider" | "music_provider", modelKey: "image_model" | "clip_model" | "music_model") => {
    const models = view.media_options?.[kind]?.[drama[providerKey]] ?? [];
    return <div key={kind} className="grid gap-3 md:grid-cols-2">
      <label className="block text-sm font-semibold">{t(`fields.drama_${providerKey}`)}
        <select className={fieldClass} value={drama[providerKey]} disabled={disabled} onChange={(event) => {
          const provider = event.target.value as MediaProvider;
          const first = view.media_options?.[kind]?.[provider]?.[0];
          edit({ [providerKey]: provider, [modelKey]: first?.value ?? drama[modelKey], ...(kind === "clips" && first ? { clip_resolution: first.resolutions[0] ?? drama.clip_resolution, clip_seconds_default: first.durations.includes(drama.clip_seconds_default) ? drama.clip_seconds_default : (first.durations[0] ?? drama.clip_seconds_default) } : {}) });
        }}>
          {MEDIA_PROVIDERS.map((provider) => <option key={provider} value={provider}>{mediaProviderLabels[provider]}{configured(provider) ? "" : ` (${t("noKey")})`}</option>)}
        </select>
      </label>
      <label className="block text-sm font-semibold">{t(`fields.drama_${modelKey}`)}
        <select className={fieldClass} value={drama[modelKey]} disabled={disabled} onChange={(event) => {
          const chosen = models.find((option) => option.value === event.target.value);
          edit({ [modelKey]: event.target.value, ...(kind === "clips" && chosen ? { clip_resolution: chosen.resolutions.includes(drama.clip_resolution) ? drama.clip_resolution : (chosen.resolutions[0] ?? drama.clip_resolution), clip_seconds_default: chosen.durations.includes(drama.clip_seconds_default) ? drama.clip_seconds_default : (chosen.durations[0] ?? drama.clip_seconds_default) } : {}) });
        }}>
          {!models.some((option) => option.value === drama[modelKey]) && <option value={drama[modelKey]}>{drama[modelKey]}</option>}
          {models.map((option) => <option key={option.value} value={option.value}>{option.label}{option.status === "preview" ? ` (${t("preview")})` : ""}{option.usd_per_second ? ` · US$${option.usd_per_second}/s` : option.usd_per_image ? ` · US$${option.usd_per_image}` : option.usd_per_track ? ` · US$${option.usd_per_track}` : ""}</option>)}
        </select>
      </label>
    </div>;
  };
  const submit = async () => {
    const next = await save(mediaBody(drama));
    if (next) setDrama(normalizeDrama(next.drama));
  };

  return <Panel title={t("mediaTitle")}>
    <p className="text-sm leading-6 text-[var(--muted)]">{t("mediaHelp")}</p>
    <label className="flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={drama.drama_enabled} disabled={disabled} onChange={(event) => edit({ drama_enabled: event.target.checked })} />{t("fields.drama_enabled")}</label>
    {missing.length > 0 && <p role="alert" className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-sm leading-6">
      {t("mediaKeyWarning", { vendors: new Intl.ListFormat(locale, { type: "conjunction" }).format(missing.map((provider) => mediaProviderLabels[provider])) })}{" "}
      <Link href={settingsHref("providers", "ai_vendors")} className="font-semibold text-[var(--teal)] underline">{t("mediaKeyLink")}</Link>
    </p>}

    <h3 className="font-bold">{t("mediaBudgetTitle")}</h3>
    <div className="grid gap-3 md:grid-cols-2">{numberFields.budget.map(numberInput)}</div>
    <p className="text-sm leading-6 text-[var(--muted)]">{t("mediaBudgetHelp")}</p>

    <h3 className="font-bold">{t("mediaModelsTitle")}</h3>
    {mediaPicker("images", "image_provider", "image_model")}
    {mediaPicker("clips", "clip_provider", "clip_model")}
    {mediaPicker("music", "music_provider", "music_model")}
    <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={drama.music_enabled} disabled={disabled} onChange={(event) => edit({ music_enabled: event.target.checked })} />{t("fields.drama_music_enabled")}</label>
    <div className="grid gap-3 md:grid-cols-3">
      <label className="block text-sm font-semibold">{t("fields.drama_clip_resolution")}
        <select className={fieldClass} value={drama.clip_resolution} disabled={disabled} onChange={(event) => edit({ clip_resolution: event.target.value })}>
          {!(clipModel?.resolutions ?? []).includes(drama.clip_resolution) && <option value={drama.clip_resolution}>{drama.clip_resolution}</option>}
          {(clipModel?.resolutions ?? []).map((resolution) => <option key={resolution} value={resolution}>{resolution}</option>)}
        </select>
      </label>
      <label className="block text-sm font-semibold">{t("fields.drama_clip_seconds_default")}
        <select className={fieldClass} value={drama.clip_seconds_default} disabled={disabled} onChange={(event) => edit({ clip_seconds_default: Number(event.target.value) })}>
          {!(clipModel?.durations ?? []).includes(drama.clip_seconds_default) && <option value={drama.clip_seconds_default}>{drama.clip_seconds_default}</option>}
          {(clipModel?.durations ?? []).map((seconds) => <option key={seconds} value={seconds}>{seconds}</option>)}
        </select>
      </label>
      <label className="block text-sm font-semibold">{t("fields.drama_aspect")}
        <select className={fieldClass} value={drama.drama_aspect} disabled={disabled} onChange={(event) => edit({ drama_aspect: event.target.value as DramaSettings["drama_aspect"] })}>
          <option value="16:9">16:9</option><option value="9:16">9:16</option>
        </select>
      </label>
      {numberFields.shape.map(numberInput)}
    </div>

    <h3 className="font-bold">{t("mediaGatesTitle")}</h3>
    {approvals.map(([key, label]) => <label key={key} className="flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={drama[key]} disabled={disabled} onChange={(event) => edit({ [key]: event.target.checked })} />{t(`fields.${label}`)}</label>)}
    <p className="text-sm leading-6 text-[var(--muted)]">{t("mediaGatesHelp")}</p>
    <LocaleDefaults locales={drama.drama_caption_locales} disabled={disabled} onChange={(drama_caption_locales) => edit({ drama_caption_locales })} />

    <SaveRow label={t("saveMedia")} busy={busy} saved={saved} error={error} disabled={disabled} onSave={() => void submit()} />
  </Panel>;
}
