"use client";

import { Check, Copy, KeyRound, Laptop, LoaderCircle, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { flowMcpCopy } from "@/lib/flow-mcp-copy";
import { runpodCopy } from "@/lib/runpod-copy";
import { videoAdsCopy } from "@/lib/video-ads-copy";

export type VideoToolToken = {
  id: string;
  name: string;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  // May also fetch a Colab account's CLI credentials (/admin/ai-accounts); off for narration-only tokens.
  colab_access?: boolean;
  // May also ask the site to start and stop RunPod GPU pods; the RunPod key itself stays on the server.
  runpod_access?: boolean;
  // May also call the host Google Flow & Flow Music MCP gateway through this site.
  flow_access?: boolean;
  // May read Google Ads automation health, organic YouTube picks, reports, and audit logs.
  ads_read_access?: boolean;
  // May call guardrail-enforced Google Ads automation write endpoints.
  ads_operate_access?: boolean;
};

export type VideoToolPairing = {
  user_code: string;
  client_name: string;
  client_ip: string;
  created_at: string;
  expires_at: string;
  status: "pending" | "approved" | "denied";
  // The tool asked for Colab account credentials as well; the token it collects gets colab_access.
  colab?: boolean;
  // The tool asked to start RunPod GPU pods through the site; the token it collects gets runpod_access.
  runpod?: boolean;
  // The tool asked to call Google Flow & Flow Music MCP through the site; the token gets flow_access.
  flow?: boolean;
};

const ENDPOINT = "/admin/provider-settings/azure_speech/video-tool-tokens";
// The local tool polls every 5 s; by then the collected token is in the list.
const RELOAD_AFTER_APPROVAL_MS = 8000;

/** The code as the owner typed it, cleaned up for the address bar: letters only, upper case. */
function pairingCode(raw: string) {
  return raw.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 8);
}

/**
 * The credentials the local video pipeline (tools/video) uses to have this server narrate.
 *
 * The usual way in is pairing: the tool's `login` shows a code and a link to this card, the owner
 * compares the code and allows it, and the tool collects its token directly, so nobody copies a
 * token anywhere. A token made with the button is shown once, with a copy button, for the cases
 * pairing cannot serve; afterwards only its first characters are listed.
 */
export function VideoToolTokens({ canManage }: { canManage: boolean }) {
  const t = useTranslations("admin.videoTools");
  const locale = useLocale();
  // The RunPod & Flow MCP words live outside admin.json (lib/runpod-copy.ts says why).
  const runpod = runpodCopy(locale).tokens;
  const flowMcp = flowMcpCopy(locale);
  const videoAds = videoAdsCopy(locale).tokens;
  const dateTime = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }), [locale]);
  const [tokens, setTokens] = useState<VideoToolToken[] | null>(null);
  const [name, setName] = useState("");
  const [colabAccess, setColabAccess] = useState(false);
  const [runpodAccess, setRunpodAccess] = useState(false);
  const [flowAccess, setFlowAccess] = useState(false);
  const [adsReadAccess, setAdsReadAccess] = useState(false);
  const [adsOperateAccess, setAdsOperateAccess] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState<VideoToolPairing | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTokens(await api<VideoToolToken[]>(ENDPOINT));
      setError(null);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : t("loadFailed"));
    }
  }, [t]);

  const lookUp = useCallback(async (raw: string) => {
    const wanted = pairingCode(raw);
    if (wanted.length !== 8) { setPairingError(t("pairCodeInvalid")); return; }
    setPairingBusy(true);
    setPairing(null);
    try {
      setPairing(await api<VideoToolPairing>(`${ENDPOINT}/pairings/${wanted}`));
      setPairingError(null);
    } catch (problem) {
      setPairingError(problem instanceof ApiError ? problem.message : t("pairFailed"));
    } finally {
      setPairingBusy(false);
    }
  }, [t]);

  useEffect(() => {
    // Loaded after mount: the list is private and not part of the settings snapshot.
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    // The link `login` prints carries the code, so the owner only has to compare and allow.
    if (!canManage) return;
    const linked = new URLSearchParams(window.location.search).get("video_pairing");
    if (!linked) return;
    const timer = window.setTimeout(() => {
      setCode(pairingCode(linked));
      void lookUp(linked);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [canManage, lookUp]);

  async function decide(approve: boolean) {
    if (!pairing) return;
    setPairingBusy(true);
    try {
      const decided = await api<VideoToolPairing>(`${ENDPOINT}/pairings/${pairingCode(pairing.user_code)}/${approve ? "approve" : "deny"}`, { method: "POST" });
      setPairing(decided);
      setPairingError(null);
      if (approve) window.setTimeout(() => void load(), RELOAD_AFTER_APPROVAL_MS);
    } catch (problem) {
      setPairingError(problem instanceof ApiError ? problem.message : t("pairFailed"));
    } finally {
      setPairingBusy(false);
    }
  }

  async function create() {
    setBusy(true);
    try {
      const result = await api<VideoToolToken & { token: string }>(ENDPOINT, {
        method: "POST",
        body: JSON.stringify({
          name: name.trim() || t("namePlaceholder"),
          colab_access: colabAccess,
          runpod_access: runpodAccess,
          flow_access: flowAccess,
          ads_read_access: adsReadAccess || adsOperateAccess,
          ads_operate_access: adsOperateAccess,
        }),
      });
      setCreated(result.token);
      setCopied(false);
      setName("");
      setColabAccess(false);
      setRunpodAccess(false);
      setFlowAccess(false);
      setAdsReadAccess(false);
      setAdsOperateAccess(false);
      await load();
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : t("loadFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    try {
      await api<VideoToolToken>(`${ENDPOINT}/${id}`, { method: "DELETE" });
      setConfirming(null);
      await load();
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : t("loadFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created);
      setCopied(true);
    } catch {
      // Clipboard access can be refused; the token stays selectable on screen.
    }
  }

  return <section className="mt-6 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-5" aria-labelledby="video-tool-tokens-title">
    <h3 id="video-tool-tokens-title" className="flex items-center gap-2 text-base font-bold"><KeyRound size={17} />{t("title")}</h3>
    <p className="mt-2 text-sm leading-6 text-[var(--muted)]">{t("intro")}</p>

    {canManage && <div role="group" className="mt-4 rounded-xl border border-[var(--line)] bg-white p-4" aria-labelledby="video-tool-pairing-title">
      <h4 id="video-tool-pairing-title" className="flex items-center gap-2 text-sm font-bold"><Laptop size={16} />{t("pairTitle")}</h4>
      <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{t("pairIntro")}</p>
      <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); void lookUp(code); }}>
        <label className="grid gap-1 text-sm font-semibold">{t("pairCodeLabel")}
          <input value={code} maxLength={9} autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX" onChange={(event) => setCode(event.target.value.toUpperCase())} className="min-h-11 w-44 rounded-xl border border-[var(--line)] bg-white px-3 font-mono font-normal tracking-wider" />
        </label>
        <button type="submit" disabled={pairingBusy} className="flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">{pairingBusy && !pairing && <LoaderCircle size={15} className="animate-spin" />}{t("pairLookup")}</button>
      </form>

      {pairing && <div className="mt-3 rounded-xl border border-[var(--line)] p-3 text-sm" data-testid="video-tool-pairing">
        <p className="font-semibold">{t("pairCode")} <code className="font-mono tracking-wider">{pairing.user_code}</code></p>
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{t("pairClient")} {pairing.client_name} · {t("pairAddress")} {pairing.client_ip} · {t("pairRequested")} {dateTime.format(new Date(pairing.created_at))} · {t("pairExpires")} {dateTime.format(new Date(pairing.expires_at))}</p>
        {pairing.colab && <p className="mt-2 rounded-lg bg-sky-50 px-3 py-2 text-xs font-semibold leading-5 text-sky-900" data-testid="video-tool-pairing-colab">{t("pairColab")}</p>}
        {pairing.runpod && <p className="mt-2 rounded-lg bg-violet-50 px-3 py-2 text-xs font-semibold leading-5 text-violet-900" data-testid="video-tool-pairing-runpod">{runpod.pairRunpod}</p>}
        {pairing.flow && <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold leading-5 text-emerald-900" data-testid="video-tool-pairing-flow">{flowMcp.pairFlow}</p>}
        {pairing.status === "pending" && <>
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold leading-5 text-amber-900">{t("pairWarning")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={pairingBusy} onClick={() => void decide(true)} className="flex min-h-11 items-center gap-2 rounded-xl bg-[var(--teal)] px-4 text-sm font-semibold text-white disabled:opacity-50"><Check size={15} />{t("pairApprove")}</button>
            <button type="button" disabled={pairingBusy} onClick={() => void decide(false)} className="min-h-11 rounded-xl border border-red-200 px-4 text-sm font-semibold text-red-700 disabled:opacity-50">{t("pairDeny")}</button>
          </div>
        </>}
        {pairing.status === "approved" && <p role="status" className="mt-2 font-semibold text-[var(--teal)]">{t("pairApproved")}</p>}
        {pairing.status === "denied" && <p role="status" className="mt-2 font-semibold text-red-700">{t("pairDenied")}</p>}
      </div>}
      {pairingError && <p role="alert" className="mt-3 text-sm font-semibold text-red-700">{pairingError}</p>}
    </div>}

    {created &&<div role="status" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
      <p className="text-sm font-bold text-amber-900">{t("createdTitle")}</p>
      <p className="mt-1 text-xs leading-5 text-amber-900">{t("createdHelp")}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code data-testid="new-video-tool-token" className="min-w-0 flex-1 break-all rounded-lg bg-white px-3 py-2 text-sm">{created}</code>
        <button type="button" onClick={copy} className="flex min-h-11 items-center gap-2 rounded-xl border border-amber-300 bg-white px-3 text-sm font-semibold">{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? t("copied") : t("copy")}</button>
        <button type="button" onClick={() => setCreated(null)} className="min-h-11 rounded-xl px-3 text-sm font-semibold text-amber-900 underline">{t("dismiss")}</button>
      </div>
    </div>}

    {canManage && <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); void create(); }}>
      <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold">{t("nameLabel")}
        <input value={name} maxLength={80} placeholder={t("namePlaceholder")} onChange={(event) => setName(event.target.value)} className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3 font-normal" />
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={colabAccess} onChange={(event) => setColabAccess(event.target.checked)} className="h-4 w-4" />{t("colabAccessLabel")}</label>
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={runpodAccess} onChange={(event) => setRunpodAccess(event.target.checked)} className="h-4 w-4" />{runpod.runpodAccessLabel}</label>
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={flowAccess} onChange={(event) => setFlowAccess(event.target.checked)} className="h-4 w-4" />{flowMcp.flowAccessLabel}</label>
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={adsReadAccess || adsOperateAccess} onChange={(event) => setAdsReadAccess(event.target.checked)} className="h-4 w-4" />{videoAds.adsReadLabel}</label>
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={adsOperateAccess} onChange={(event) => { setAdsOperateAccess(event.target.checked); if (event.target.checked) setAdsReadAccess(true); }} className="h-4 w-4" />{videoAds.adsOperateLabel}</label>
      <button type="submit" disabled={busy} className="flex min-h-11 items-center gap-2 rounded-xl bg-[var(--teal)] px-4 text-sm font-semibold text-white disabled:opacity-50">{busy && <LoaderCircle size={15} className="animate-spin" />}{busy ? t("creating") : t("create")}</button>
      <p className="basis-full text-xs leading-5 text-[var(--muted)]">{t("colabAccessHelp")}</p>
      <p className="basis-full text-xs leading-5 text-[var(--muted)]">{runpod.runpodAccessHelp}</p>
      <p className="basis-full text-xs leading-5 text-[var(--muted)]">{flowMcp.flowAccessHelp}</p>
      <p className="basis-full text-xs leading-5 text-[var(--muted)]">{videoAds.adsReadHelp}</p>
      <p className="basis-full text-xs leading-5 text-[var(--muted)]">{videoAds.adsOperateHelp}</p>
    </form>}

    {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700">{error}</p>}

    {tokens && tokens.length === 0 && <p className="mt-4 text-sm text-[var(--muted)]">{t("empty")}</p>}
    {tokens && tokens.length > 0 && <ul className="mt-4 divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-white">
      {tokens.map((token) => <li key={token.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
        <div className="min-w-0">
          <p className="font-semibold">{token.name}{token.colab_access && <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-900">{t("colabBadge")}</span>}{token.runpod_access && <span className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-900">{runpod.runpodBadge}</span>}{token.flow_access && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-900">{flowMcp.flowBadge}</span>}{token.ads_read_access && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">{videoAds.adsReadBadge}</span>}{token.ads_operate_access && <span className="ml-2 rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">{videoAds.adsOperateBadge}</span>}{token.revoked_at && <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-[var(--muted)]">{t("revoked")}</span>}</p>
          <p className="mt-0.5 text-xs text-[var(--muted)]">{t("prefix")} <code>{token.token_prefix}…</code> · {t("createdAt")} {dateTime.format(new Date(token.created_at))} · {t("lastUsed")} {token.last_used_at ? dateTime.format(new Date(token.last_used_at)) : t("never")}</p>
        </div>
        {canManage && !token.revoked_at && (confirming === token.id
          ? <div className="flex gap-2"><button type="button" disabled={busy} onClick={() => void revoke(token.id)} className="min-h-11 rounded-xl bg-red-700 px-3 text-sm font-semibold text-white disabled:opacity-50">{t("confirmRevoke")}</button><button type="button" onClick={() => setConfirming(null)} className="min-h-11 rounded-xl px-3 text-sm font-semibold">{t("cancel")}</button></div>
          : <button type="button" onClick={() => setConfirming(token.id)} className="flex min-h-11 items-center gap-2 rounded-xl border border-red-200 px-3 text-sm font-semibold text-red-700"><Trash2 size={15} />{t("revoke")}</button>)}
      </li>)}
    </ul>}
  </section>;
}
