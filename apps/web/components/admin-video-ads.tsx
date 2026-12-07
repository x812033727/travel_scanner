"use client";

import { CheckCircle2, Copy, Link2, RefreshCw, ShieldAlert, ShieldCheck, Unlink } from "lucide-react";
import { useLocale } from "next-intl";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useAdminActionGuard } from "@/components/admin-action-guard";
import { AdminStatusPill } from "@/components/admin-ui";
import { Button, fieldClass, panelClass } from "@/components/community/ui";
import { useAdminQueryValue } from "@/lib/admin-workspace-navigation";
import { ApiError, api } from "@/lib/api";
import { videoAdsCopy } from "@/lib/video-ads-copy";

export type VideoAdsConnection = {
  client_id: string | null;
  client_secret_set: boolean;
  developer_token_set: boolean;
  redirect_uri: string;
  scope: string;
  configured: boolean;
  linked: boolean;
  account_email: string | null;
  mcc_customer_id: string | null;
  gcp_project_number: string | null;
  autopilot_enabled: boolean;
  daily_total_hard_cap_twd: number;
  single_campaign_max_daily_twd: number;
  allowed_countries: string[];
  min_video_publish_date: string;
  linked_at: string | null;
  verified_at: string | null;
  problem: string | null;
  adwords_granted: boolean;
  youtube_granted: boolean;
  analytics_granted: boolean;
};

const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const CLIENT_ID_RE = /^[0-9]{6,20}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com$/;

export function AdminVideoAdsCard() {
  const locale = useLocale();
  const copy = videoAdsCopy(locale).card;
  const manage = useAdminActionGuard("settings.manage");
  const [linkedFlag, setLinkedFlag] = useAdminQueryValue("ads", "", (value) => value === "linked");
  const [failure, setFailure] = useAdminQueryValue("ads_error", "", (value) => ERROR_CODE.test(value));
  const [connection, setConnection] = useState<VideoAdsConnection | null>(null);
  const [loadError, setLoadError] = useState("");

  const [clientId, setClientId] = useState<string | null>(null);
  const [clientSecret, setClientSecret] = useState("");
  const [developerToken, setDeveloperToken] = useState("");
  const [mccId, setMccId] = useState<string | null>(null);
  const [gcpProject, setGcpProject] = useState<string | null>(null);
  const [autopilot, setAutopilot] = useState<boolean | null>(null);
  const [dailyCap, setDailyCap] = useState<string | null>(null);
  const [singleCap, setSingleCap] = useState<string | null>(null);
  const [countries, setCountries] = useState<string | null>(null);
  const [minDate, setMinDate] = useState<string | null>(null);

  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<VideoAdsConnection>("/admin/video-ads")
      .then((value) => {
        setConnection(value);
        setLoadError("");
      })
      .catch((problem: unknown) => setLoadError(problem instanceof Error ? problem.message : ""));
  }, []);

  useEffect(load, [load]);

  const errorMessage = (problem: unknown): string => {
    if (problem instanceof ApiError && problem.code) {
      const known = (copy.errors as Record<string, string>)[problem.code];
      if (known) return known;
    }
    return problem instanceof Error && problem.message ? problem.message : copy.errors.generic;
  };

  const run = async (action: () => Promise<VideoAdsConnection>, done: string) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setConnection(await action());
      setMessage(done);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    setLinkedFlag("", true);
    setFailure("", true);
  };

  if (loadError) {
    return (
      <section className={`${panelClass} grid gap-3`} aria-labelledby="video-settings-ads">
        <h2 id="video-settings-ads" className="text-xl font-bold">{copy.title}</h2>
        <p role="alert" className="text-sm text-red-800">{copy.loadError.replace("{message}", loadError)}</p>
      </section>
    );
  }

  if (!connection) {
    return (
      <section className={panelClass} aria-labelledby="video-settings-ads">
        <h2 id="video-settings-ads" className="text-xl font-bold">{copy.title}</h2>
        <p className="mt-2 text-sm text-[var(--muted)]">{copy.loading}</p>
      </section>
    );
  }

  const disabled = !manage.allowed || busy;
  const shownClientId = clientId ?? connection.client_id ?? "";
  const shownMcc = mccId ?? connection.mcc_customer_id ?? "";
  const shownGcp = gcpProject ?? connection.gcp_project_number ?? "";
  const shownAutopilot = autopilot ?? connection.autopilot_enabled;
  const shownDailyCap = dailyCap ?? String(connection.daily_total_hard_cap_twd ?? 1200);
  const shownSingleCap = singleCap ?? String(connection.single_campaign_max_daily_twd ?? 500);
  const shownCountries =
    countries ?? (Array.isArray(connection.allowed_countries) ? connection.allowed_countries.join(", ") : "");
  const shownMinDate = minDate ?? connection.min_video_publish_date ?? "2026-11-26";

  const trimmedClientId = shownClientId.trim();
  const clientIdValid = trimmedClientId === "" || CLIENT_ID_RE.test(trimmedClientId);

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedCountries = shownCountries
      .split(",")
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean);
    const body: Record<string, unknown> = {
      autopilot_enabled: shownAutopilot,
      daily_total_hard_cap_twd: Number(shownDailyCap),
      single_campaign_max_daily_twd: Number(shownSingleCap),
      allowed_countries: parsedCountries,
      min_video_publish_date: shownMinDate,
    };
    if (trimmedClientId) body.client_id = trimmedClientId;
    if (clientSecret.trim()) body.client_secret = clientSecret.trim();
    if (developerToken.trim()) body.developer_token = developerToken.trim();
    if (shownMcc.trim()) body.mcc_customer_id = shownMcc.trim();
    if (shownGcp.trim()) body.gcp_project_number = shownGcp.trim();

    void run(async () => {
      const saved = await api<VideoAdsConnection>("/admin/video-ads", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      setClientId(null);
      setClientSecret("");
      setDeveloperToken("");
      setMccId(null);
      setGcpProject(null);
      setAutopilot(null);
      setDailyCap(null);
      setSingleCap(null);
      setCountries(null);
      setMinDate(null);
      return saved;
    }, copy.saved);
  };

  const verify = () =>
    void run(() => api<VideoAdsConnection>("/admin/video-ads/verify", { method: "POST" }), copy.verified);

  const unlink = () => {
    if (!window.confirm(copy.unlinkConfirm)) return;
    void run(async () => {
      const result = await api<{ revoked: boolean; connection: VideoAdsConnection }>(
        "/admin/video-ads/unlink",
        { method: "POST" },
      );
      if (!result.revoked) setError(copy.unlinkNotRevoked);
      return result.connection;
    }, copy.unlinked);
  };

  const failureText = failure
    ? ((copy.errors as Record<string, string>)[failure] ?? copy.errors.generic)
    : "";

  return (
    <section className={`${panelClass} grid gap-4`} aria-labelledby="video-settings-ads">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="video-settings-ads" className="text-xl font-bold">{copy.title}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <AdminStatusPill
            status={connection.linked ? "ready" : connection.configured ? "pending" : "disabled"}
          >
            {connection.linked
              ? copy.statusLinked
              : connection.configured
                ? copy.statusConfigured
                : copy.statusUnconfigured}
          </AdminStatusPill>
          <AdminStatusPill status={connection.autopilot_enabled ? "pending" : "disabled"}>
            {connection.autopilot_enabled ? (
              <span className="inline-flex items-center gap-1"><ShieldAlert size={14} />{copy.autopilotOn}</span>
            ) : (
              <span className="inline-flex items-center gap-1"><ShieldCheck size={14} />{copy.autopilotOff}</span>
            )}
          </AdminStatusPill>
        </div>
      </div>

      <p className="text-sm leading-6 text-[var(--muted)]">{copy.intro}</p>

      {(linkedFlag || failure) && (
        <div
          role={failure ? "alert" : "status"}
          className={`flex flex-wrap items-center gap-3 rounded-xl p-3 text-sm ${failure ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-800"}`}
        >
          <span>{failure ? failureText : copy.linkedNow}</span>
          <Button secondary className="ml-auto" onClick={dismiss}>{copy.dismiss}</Button>
        </div>
      )}

      {connection.problem && (
        <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          {connection.problem}
        </p>
      )}

      <div className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-sm">
        <p className="text-xs font-semibold text-[var(--muted)]">{copy.redirectLabel}</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 break-all rounded-lg bg-white px-3 py-2 text-xs">
            {connection.redirect_uri}
          </code>
          <Button
            secondary
            onClick={() =>
              void navigator.clipboard
                ?.writeText(connection.redirect_uri)
                .then(() => setCopied(true), () => setCopied(false))
            }
          >
            <Copy aria-hidden size={15} />
            {copied ? copy.copied : copy.copy}
          </Button>
        </div>
        {connection.linked && (
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[var(--muted)]">
            {connection.account_email && (
              <span>{copy.accountEmail}: <strong>{connection.account_email}</strong></span>
            )}
            <span>
              {copy.scopesLabel}:{" "}
              {connection.adwords_granted && <span className="mr-1 rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-900">{copy.scopeAdwords}</span>}
              {connection.youtube_granted && <span className="mr-1 rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-900">{copy.scopeYoutube}</span>}
              {connection.analytics_granted && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-900">{copy.scopeAnalytics}</span>}
            </span>
          </div>
        )}
      </div>

      <form className="grid gap-3 md:grid-cols-2" onSubmit={save}>
        <label className="grid gap-1 text-sm font-semibold md:col-span-2">
          {copy.clientIdLabel}
          <input
            value={shownClientId}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setClientId(event.target.value)}
            placeholder="911391233123-xxxx.apps.googleusercontent.com"
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          <span>
            {copy.clientSecretLabel}
            {connection.client_secret_set && (
              <span className="ml-2 inline-flex items-center gap-1 text-xs font-normal text-emerald-700">
                <CheckCircle2 size={13} />{copy.clientSecretSaved}
              </span>
            )}
          </span>
          <input
            type="password"
            value={clientSecret}
            disabled={disabled}
            autoComplete="new-password"
            onChange={(event) => setClientSecret(event.target.value)}
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          <span>
            {copy.developerTokenLabel}
            {connection.developer_token_set && (
              <span className="ml-2 inline-flex items-center gap-1 text-xs font-normal text-emerald-700">
                <CheckCircle2 size={13} />{copy.developerTokenSaved}
              </span>
            )}
          </span>
          <input
            type="password"
            value={developerToken}
            disabled={disabled}
            autoComplete="new-password"
            onChange={(event) => setDeveloperToken(event.target.value)}
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          {copy.mccLabel}
          <input
            value={shownMcc}
            disabled={disabled}
            onChange={(event) => setMccId(event.target.value)}
            placeholder="588-517-4047"
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          {copy.gcpProjectLabel}
          <input
            value={shownGcp}
            disabled={disabled}
            onChange={(event) => setGcpProject(event.target.value)}
            placeholder="911391233123"
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          {copy.dailyCapLabel}
          <input
            type="number"
            min={0}
            max={100000}
            value={shownDailyCap}
            disabled={disabled}
            onChange={(event) => setDailyCap(event.target.value)}
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          {copy.singleCapLabel}
          <input
            type="number"
            min={0}
            max={50000}
            value={shownSingleCap}
            disabled={disabled}
            onChange={(event) => setSingleCap(event.target.value)}
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          {copy.countriesLabel}
          <input
            value={shownCountries}
            disabled={disabled}
            onChange={(event) => setCountries(event.target.value)}
            placeholder="TW, HK, JP, US, CA, GB, AU, KR"
            className={fieldClass}
          />
        </label>

        <label className="grid gap-1 text-sm font-semibold">
          {copy.minPublishDateLabel}
          <input
            type="date"
            value={shownMinDate}
            disabled={disabled}
            onChange={(event) => setMinDate(event.target.value)}
            className={fieldClass}
          />
        </label>

        <label className="flex items-center gap-2 text-sm font-semibold md:col-span-2">
          <input
            type="checkbox"
            checked={shownAutopilot}
            disabled={disabled}
            onChange={(event) => setAutopilot(event.target.checked)}
            className="h-4 w-4"
          />
          {copy.autopilotLabel}
        </label>

        <div className="flex flex-wrap items-center gap-2 md:col-span-2">
          <Button type="submit" disabled={disabled || !clientIdValid}>
            {busy ? copy.saving : copy.save}
          </Button>
          {manage.allowed && connection.configured && (
            <a
              href={`/api/admin-video-ads/start?locale=${encodeURIComponent(locale)}`}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--teal)] px-4 py-2 text-sm font-semibold text-white"
            >
              <Link2 aria-hidden size={16} />
              {connection.linked ? copy.relink : copy.link}
            </a>
          )}
          {manage.allowed && connection.linked && (
            <>
              <Button secondary disabled={busy} onClick={verify}>
                <RefreshCw aria-hidden size={15} />
                {copy.verify}
              </Button>
              <Button secondary disabled={busy} onClick={unlink}>
                <Unlink aria-hidden size={15} />
                {copy.unlink}
              </Button>
            </>
          )}
        </div>
      </form>

      {message && <p role="status" className="text-sm font-semibold text-emerald-800">{message}</p>}
      {error && <p role="alert" className="text-sm font-semibold text-red-800">{error}</p>}
    </section>
  );
}
