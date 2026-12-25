"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  type DramaSettings, InstructionFields, normalizeDrama, Panel, PromptsList, SaveRow, type SectionProps, storyBody, useSettingsSave, type Voice, VoiceFields,
} from "@/components/admin-video-settings";
import { fieldClass } from "@/components/community/ui";

// The brand stories (docs/videos/STORY.md), in the shared part of the settings tab: the host still
// writes them, in the drama format, so what steers them is stored in the API's drama object. This
// card saves those fields alone; the paid pictures they are drawn with are
// admin-video-settings-media.tsx's, and their stage models are chosen on the AI settings page.
const numberFields = [
  ["series_max_in_flight", 1, 6, "story_max_in_flight"], ["series_episodes_per_month", 0, 500, "story_episodes_per_month"],
  ["drama_max_verify_rounds", 1, 5, "max_verify_rounds"], ["drama_max_retake_rounds", 0, 5, "max_retake_rounds"],
] as const;

export function AdminVideoSettingsStories({ view, prompts, canManage, onSaved }: SectionProps) {
  const t = useTranslations("admin.videoSettings");
  const [drama, setDrama] = useState<DramaSettings>(() => normalizeDrama(view.drama));
  const { busy, error, saved, save, touch } = useSettingsSave(onSaved);
  const disabled = !canManage || busy;
  const edit = (change: Partial<DramaSettings>) => { setDrama((current) => ({ ...current, ...change })); touch(); };
  const setVoice = (change: Partial<Voice>) => edit({ drama_voice: { ...(drama.drama_voice ?? view.voice), ...change } });
  const submit = async () => {
    const next = await save(storyBody(drama));
    if (next) setDrama(normalizeDrama(next.drama));
  };
  return <Panel title={t("storiesTitle")}>
    <p className="text-sm leading-6 text-[var(--muted)]">{t("storiesHelp")}</p>
    <div className="grid gap-3 md:grid-cols-2">{numberFields.map(([key, min, max, label]) => <label key={key} className="block text-sm font-semibold">{t(`fields.${label}`)}
      <input className={fieldClass} type="number" min={min} max={max} value={drama[key]} disabled={disabled} onChange={(event) => edit({ [key]: Number(event.target.value) })} />
    </label>)}</div>
    <label className="flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={drama.drama_voice === null} disabled={disabled} onChange={(event) => edit({ drama_voice: event.target.checked ? null : { ...view.voice } })} />{t("fields.story_voice_follows")}</label>
    {drama.drama_voice && <VoiceFields voice={drama.drama_voice} options={view.voice_options} disabled={disabled} onChange={setVoice} />}
    <InstructionFields instructions={drama.drama_stage_instructions} disabled={disabled} help={t("storyInstructionsHelp")} onChange={(drama_stage_instructions) => edit({ drama_stage_instructions })} />
    <PromptsList prompts={prompts.filter((prompt) => prompt.variant === "story")} format="drama" />
    <SaveRow label={t("saveStories")} busy={busy} saved={saved} error={error} disabled={disabled} onSave={() => void submit()} />
  </Panel>;
}
