/**
 * Stateful orchestrator for `mokaair-youtube-studio` MCP server.
 *
 * Mirrors `FlowOrchestrator` / `FlowMusicOrchestrator` so long-running YouTube
 * Studio uploads (800+ MB video + 8 multi-language audio dubs + 9 subtitles +
 * 8 localized thumbnails) run asynchronously inside the persistent gateway
 * process and are polled via `yt_wait` (avoiding 60s HTTP proxy timeouts).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { linkProjectToYouTube, normalizeProjectSlug } from "./backend-link.mjs";
import { loadMokaairBundle } from "./bundle-loader.mjs";
import { readTranslationsState, syncEditPage, syncTranslations, uploadBundleFromScratch } from "./bundle-sync.mjs";
import { withChromeCdpSession } from "./cdp-client.mjs";
import {
  atomicWriteJson,
  consumePublishPlan,
  createPublishPlan,
  readJsonSafe,
  resolveChromeBinary,
  resolveChromeProfileDir,
  resolveChromeProfilesRoot,
  resolveJobsDir,
  resolveRuntimeHome,
  sanitizeProfileName,
} from "./config.mjs";
import { checkRcloneAvailable, listDriveBundles, pullDriveBundle } from "./drive-pull.mjs";
import { applyVisibility, checkSession, listChannels, switchChannel } from "./studio-driver.mjs";

export class YouTubeStudioOrchestrator {
  constructor({
    runtimeHome = resolveRuntimeHome(),
    defaultProfile = process.env.MOKAAIR_YT_STUDIO_PROFILE || "default",
    attachPort = process.env.MOKAAIR_YT_ATTACH_PORT ? Number(process.env.MOKAAIR_YT_ATTACH_PORT) : null,
    headless = String(process.env.MOKAAIR_YT_HEADLESS || "").toLowerCase() === "true",
    env = process.env,
    sessionRunner = withChromeCdpSession,
  } = {}) {
    this.runtimeHome = runtimeHome;
    this.defaultProfile = sanitizeProfileName(defaultProfile);
    this.attachPort = attachPort;
    this.headless = headless;
    this.env = env;
    this.sessionRunner = sessionRunner;
    this.jobs = new Map();
    this.activeProfiles = new Set();
    fs.mkdirSync(resolveJobsDir(this.runtimeHome), { recursive: true });
  }

  _persistJob(job) {
    const snapshot = {
      jobId: job.jobId,
      kind: job.kind,
      profile: job.profile,
      status: job.status,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      finishedAt: job.finishedAt,
      progress: job.progress.slice(-30),
      result: job.result,
      error: job.error,
    };
    try {
      atomicWriteJson(path.join(resolveJobsDir(this.runtimeHome), `${job.jobId}.json`), snapshot);
    } catch {
      // non-fatal
    }
    return snapshot;
  }

  _loadJobSnapshot(jobId) {
    const cleanId = String(jobId || "").trim();
    if (!/^[a-z0-9_-]{6,64}$/i.test(cleanId)) return null;
    if (this.jobs.has(cleanId)) return this.jobs.get(cleanId);
    const disk = readJsonSafe(path.join(resolveJobsDir(this.runtimeHome), `${cleanId}.json`), null);
    return disk;
  }

  async _withProfileLock(profile, fn) {
    const key = sanitizeProfileName(profile || this.defaultProfile);
    if (this.activeProfiles.has(key)) {
      throw new Error(`Profile "${key}" is currently busy with another YouTube Studio operation. Wait or cancel the active job first.`);
    }
    this.activeProfiles.add(key);
    try {
      return await fn(key);
    } finally {
      this.activeProfiles.delete(key);
    }
  }

  async _runCdp(profile, { navigateUrl = "https://studio.youtube.com", signal = null } = {}, fn) {
    const key = sanitizeProfileName(profile || this.defaultProfile);
    return this.sessionRunner(
      {
        profile: key,
        runtimeHome: this.runtimeHome,
        headless: this.headless,
        attachPort: this.attachPort,
        navigateUrl,
        signal,
      },
      fn,
    );
  }

  async _enqueueJob({ kind, profile, waitMs = 1500, runner }) {
    const jobId = `yt_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const controller = new AbortController();
    const job = {
      jobId,
      kind,
      profile: sanitizeProfileName(profile || this.defaultProfile),
      status: "running",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      finishedAt: null,
      progress: [],
      result: null,
      error: null,
      controller,
      waiters: new Set(),
    };
    this.jobs.set(jobId, job);

    const addProgress = (message) => {
      job.progress.push({ at: new Date().toISOString(), message: String(message) });
      if (job.progress.length > 60) job.progress.shift();
      job.updatedAt = new Date().toISOString();
      this._persistJob(job);
    };

    const finish = (status, { result = null, error = null } = {}) => {
      job.status = status;
      job.result = result;
      job.error = error;
      job.updatedAt = new Date().toISOString();
      job.finishedAt = job.updatedAt;
      this._persistJob(job);
      for (const resolve of job.waiters) resolve();
      job.waiters.clear();
    };

    this._persistJob(job);

    Promise.resolve()
      .then(() =>
        this._withProfileLock(job.profile, () =>
          runner({ signal: controller.signal, onProgress: addProgress }),
        ),
      )
      .then((res) => finish("completed", { result: res }))
      .catch((err) => {
        if (controller.signal.aborted) {
          finish("cancelled", { error: "Cancelled by caller." });
        } else {
          finish("failed", { error: err?.message || String(err) });
        }
      });

    const clampWait = Math.max(0, Math.min(55_000, Number(waitMs) || 0));
    if (clampWait > 0) {
      return this.wait({ jobId, waitMs: clampWait });
    }
    return this._formatJob(job);
  }

  _formatJob(job) {
    return {
      ok: job.status !== "failed",
      jobId: job.jobId,
      kind: job.kind,
      profile: job.profile,
      status: job.status,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      finishedAt: job.finishedAt,
      progress: (job.progress || []).slice(-12),
      result: job.result,
      error: job.error,
    };
  }

  async wait({ jobId, waitMs = 25_000 } = {}) {
    const job = this._loadJobSnapshot(jobId);
    if (!job) {
      throw new Error(`Unknown YouTube Studio job "${jobId}".`);
    }
    const clampWait = Math.max(0, Math.min(55_000, Number(waitMs) || 25_000));
    if (job.status === "running" && job.waiters && clampWait > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          job.waiters.delete(onDone);
          resolve();
        }, clampWait);
        const onDone = () => {
          clearTimeout(timer);
          resolve();
        };
        job.waiters.add(onDone);
      });
    }
    return this._formatJob(job);
  }

  async cancel({ jobId } = {}) {
    const job = this.jobs.get(String(jobId || "").trim());
    if (!job) {
      throw new Error(`Active job "${jobId}" not found.`);
    }
    if (job.status !== "running") {
      return { ok: true, alreadyFinished: true, ...this._formatJob(job) };
    }
    job.controller.abort();
    return { ok: true, cancelling: true, ...this._formatJob(job) };
  }

  async status({ profile = null, probeRemote = true } = {}) {
    const target = sanitizeProfileName(profile || this.defaultProfile);
    const chromeBin = resolveChromeBinary({ env: this.env });
    const profileDir = resolveChromeProfileDir(this.runtimeHome, target);
    const rclone = await checkRcloneAvailable({ env: this.env });

    let session = null;
    if (probeRemote && (chromeBin || this.attachPort)) {
      session = await this._withProfileLock(target, () =>
        this._runCdp(target, {}, (cdp) => checkSession(cdp)),
      );
    }

    return {
      ok: true,
      profile: target,
      runtimeHome: this.runtimeHome,
      profileDir,
      profileExists: fs.existsSync(profileDir),
      busy: this.activeProfiles.has(target),
      chromeBin,
      attachPort: this.attachPort,
      rclone,
      session,
    };
  }

  async profiles() {
    const root = resolveChromeProfilesRoot(this.runtimeHome);
    const entries = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
    const list = entries
      .filter((e) => e.isDirectory() && e.name.startsWith("profile_"))
      .map((e) => {
        const name = e.name.slice("profile_".length);
        const dir = path.join(root, e.name);
        return {
          profile: name,
          dir,
          busy: this.activeProfiles.has(name),
          isDefault: name === this.defaultProfile,
        };
      });
    return { ok: true, runtimeHome: this.runtimeHome, defaultProfile: this.defaultProfile, profiles: list };
  }

  async channels({ profile = null } = {}) {
    const target = sanitizeProfileName(profile || this.defaultProfile);
    return this._withProfileLock(target, () => this._runCdp(target, {}, (cdp) => listChannels(cdp)));
  }

  async switchChannel({ profile = null, channel = null, channelId = null } = {}) {
    if (!channel && !channelId) {
      throw new Error("Provide either `channel` (name or @handle) or `channelId` (UC...).");
    }
    const target = sanitizeProfileName(profile || this.defaultProfile);
    return this._withProfileLock(target, () =>
      this._runCdp(target, {}, (cdp) => switchChannel(cdp, { channel, channelId })),
    );
  }

  async listDriveBundles({ remotePath = "", query = "", maxResults = 30, maxDepth = null } = {}) {
    return listDriveBundles({ remotePath, query, maxResults, maxDepth, env: this.env });
  }

  async pullDriveBundle({ drivePath, waitMs = 5000 } = {}) {
    if (!drivePath) throw new Error("`drivePath` is required.");
    return this._enqueueJob({
      kind: "pull_drive_bundle",
      profile: "drive",
      waitMs,
      runner: ({ signal, onProgress }) =>
        pullDriveBundle({
          drivePath,
          runtimeHome: this.runtimeHome,
          env: this.env,
          signal,
          onProgress,
        }),
    });
  }

  async translationsStatus({ profile = null, videoId } = {}) {
    if (!videoId) throw new Error("`videoId` is required.");
    const target = sanitizeProfileName(profile || this.defaultProfile);
    return this._withProfileLock(target, () =>
      this._runCdp(
        target,
        { navigateUrl: `https://studio.youtube.com/video/${encodeURIComponent(videoId)}/translations` },
        (cdp) => readTranslationsState(cdp, videoId, { navigate: false }),
      ),
    );
  }

  async uploadBundle({
    profile = null,
    bundlePath = null,
    drivePath = null,
    projectSlug = null,
    autoLinkProject = true,
    channel = null,
    channelId = null,
    draftVisibility = "private",
    monetization = "on",
    playlists = null,
    endScreenSourceVideo = null,
    skipTranslations = false,
    onlyLanguages = null,
    waitMs = 3000,
  } = {}) {
    if (!bundlePath && !drivePath) {
      throw new Error("Provide either `bundlePath` (local directory) or `drivePath` (Google Drive zip/folder).");
    }
    const target = sanitizeProfileName(profile || this.defaultProfile);

    return this._enqueueJob({
      kind: "upload_bundle",
      profile: target,
      waitMs,
      runner: async ({ signal, onProgress }) => {
        let resolvedDir = bundlePath ? path.resolve(bundlePath) : null;
        if (!resolvedDir && drivePath) {
          onProgress(`Pulling bundle from Google Drive: ${drivePath}`);
          const pulled = await pullDriveBundle({
            drivePath,
            runtimeHome: this.runtimeHome,
            env: this.env,
            signal,
            onProgress,
          });
          resolvedDir = pulled.bundleDir;
          onProgress(`Extracted bundle "${pulled.slug}" (${pulled.languagesCount} languages).`);
        }

        const resolvedEndScreen =
          endScreenSourceVideo !== null && endScreenSourceVideo !== undefined
            ? endScreenSourceVideo
            : this.env.MOKAAIR_YT_ENDSCREEN_SOURCE_VIDEO || null;
        const bundle = loadMokaairBundle(resolvedDir, {
          draftVisibility,
          channel,
          channelId,
          projectSlug,
          playlists,
          endScreenSourceVideo: resolvedEndScreen,
        });
        bundle.monetization = monetization === "off" ? "off" : "on";
        onProgress(`Starting YouTube Studio upload for "${bundle.title}" (visibility=${bundle.draftVisibility})...`);

        const uploaded = await this._runCdp(target, { signal }, (cdp) =>
          uploadBundleFromScratch(cdp, {
            bundle,
            skipTranslations: Boolean(skipTranslations),
            onlyLanguages: Array.isArray(onlyLanguages) ? onlyLanguages : null,
            runtimeHome: this.runtimeHome,
            signal,
          }),
        );

        let backendLink = null;
        if (autoLinkProject !== false && bundle.projectSlug && uploaded?.videoId) {
          onProgress(`Linking YouTube ID ${uploaded.videoId} to backend project ${bundle.projectSlug}...`);
          backendLink = await linkProjectToYouTube({
            projectSlug: bundle.projectSlug,
            videoId: uploaded.videoId,
            env: this.env,
          });
        }

        return {
          ...uploaded,
          projectSlug: bundle.projectSlug,
          autoLinkProject: autoLinkProject !== false,
          backendLink,
        };
      },
    });
  }

  async resumeBundle({
    profile = null,
    videoId,
    bundlePath = null,
    drivePath = null,
    projectSlug = null,
    autoLinkProject = true,
    channel = null,
    channelId = null,
    playlists = null,
    endScreenSourceVideo = null,
    overwriteEdit = false,
    overwriteTitle = false,
    overwriteMetadata = false,
    overwriteThumbnails = false,
    skipEdit = false,
    skipTranslations = false,
    skipDefaultSubtitle = false,
    skipMetadata = false,
    skipCaptions = false,
    skipAudio = false,
    skipThumbnails = false,
    onlyLanguages = null,
    waitMs = 3000,
  } = {}) {
    if (!videoId) throw new Error("`videoId` is required.");
    if (!bundlePath && !drivePath) {
      throw new Error("Provide either `bundlePath` (local directory) or `drivePath` (Google Drive zip/folder).");
    }
    const target = sanitizeProfileName(profile || this.defaultProfile);

    return this._enqueueJob({
      kind: "resume_bundle",
      profile: target,
      waitMs,
      runner: async ({ signal, onProgress }) => {
        let resolvedDir = bundlePath ? path.resolve(bundlePath) : null;
        if (!resolvedDir && drivePath) {
          onProgress(`Pulling bundle from Google Drive: ${drivePath}`);
          const pulled = await pullDriveBundle({
            drivePath,
            runtimeHome: this.runtimeHome,
            env: this.env,
            excludeVideo: true,
            excludeDubs: Boolean(skipAudio),
            signal,
            onProgress,
          });
          resolvedDir = pulled.bundleDir;
          onProgress(`Extracted bundle "${pulled.slug}".`);
        }

        const bundle = loadMokaairBundle(resolvedDir, {
          channel,
          channelId,
          projectSlug,
          playlists,
          endScreenSourceVideo,
        });
        onProgress(`Resuming video ${videoId} (${bundle.slug})...`);

        const synced = await this._runCdp(target, { signal }, async (cdp) => {
          if (channel || channelId) {
            await switchChannel(cdp, { channel, channelId, signal });
          }
          const editSync = skipEdit
            ? { skipped: true }
            : await syncEditPage(cdp, {
                videoId,
                bundle,
                overwriteExisting: Boolean(overwriteEdit),
                overwriteTitle: Boolean(overwriteTitle || overwriteEdit),
                overwriteThumbnail: Boolean(overwriteThumbnails || overwriteEdit),
                runtimeHome: this.runtimeHome,
                signal,
              });
          const translations = skipTranslations
            ? { skipped: true }
            : await syncTranslations(cdp, {
                videoId,
                bundle,
                onlyLanguages: Array.isArray(onlyLanguages) ? onlyLanguages : null,
                skipDefaultSubtitle: Boolean(skipDefaultSubtitle),
                skipMetadata: Boolean(skipMetadata),
                skipCaptions: Boolean(skipCaptions),
                skipAudio: Boolean(skipAudio),
                skipThumbnails: Boolean(skipThumbnails),
                overwriteMetadata: Boolean(overwriteMetadata || overwriteTitle),
                overwriteThumbnails: Boolean(overwriteThumbnails),
                runtimeHome: this.runtimeHome,
                signal,
              });
          return { ok: true, slug: bundle.slug, projectSlug: bundle.projectSlug, videoId, editSync, translations };
        });

        let backendLink = null;
        if (autoLinkProject !== false && bundle.projectSlug && videoId) {
          backendLink = await linkProjectToYouTube({
            projectSlug: bundle.projectSlug,
            videoId,
            env: this.env,
          });
        }

        return {
          ...synced,
          autoLinkProject: autoLinkProject !== false,
          backendLink,
        };
      },
    });
  }

  async linkProject({ projectSlug, videoId, publishAt = null } = {}) {
    const slug = normalizeProjectSlug(projectSlug);
    if (!slug) throw new Error("Valid `projectSlug` is required (e.g. 'curio-w04-doraemon-after-fujiko').");
    if (!videoId) throw new Error("`videoId` (11-char YouTube ID) is required.");
    const backendLink = await linkProjectToYouTube({
      projectSlug: slug,
      videoId,
      publishAt,
      env: this.env,
    });
    return {
      ok: true,
      projectSlug: slug,
      videoId,
      publishAt: publishAt || null,
      autoLinkProject: true,
      backendLink,
    };
  }

  async planPublish({
    profile = null,
    videoId,
    visibility,
    publishAt = null,
    timezone = null,
    projectSlug = null,
  } = {}) {
    const target = sanitizeProfileName(profile || this.defaultProfile);
    const plan = createPublishPlan({
      runtimeHome: this.runtimeHome,
      profile: target,
      videoId,
      visibility,
      publishAt,
      timezone,
    });
    const normalizedSlug = normalizeProjectSlug(projectSlug);
    return {
      ok: true,
      requiresConfirmation: true,
      projectSlug: normalizedSlug,
      message: `Publish plan created for video "${videoId}" -> visibility="${plan.visibility}"${plan.publishAt ? ` at ${plan.publishAt}` : ""}. Confirm with the owner before calling yt_publish with confirmToken="${plan.confirmToken}".`,
      plan,
    };
  }

  async publish({ confirmToken, videoId = null, projectSlug = null, autoLinkProject = true } = {}) {
    const plan = consumePublishPlan({
      runtimeHome: this.runtimeHome,
      confirmToken,
      videoId,
    });
    const applied = await this._withProfileLock(plan.profile, () =>
      this._runCdp(plan.profile, {}, (cdp) =>
        applyVisibility(cdp, {
          videoId: plan.videoId,
          visibility: plan.visibility,
          publishAt: plan.publishAt,
          runtimeHome: this.runtimeHome,
        }),
      ),
    );
    const normalizedSlug = normalizeProjectSlug(projectSlug);
    let backendLink = null;
    if (autoLinkProject !== false && normalizedSlug && plan.videoId) {
      backendLink = await linkProjectToYouTube({
        projectSlug: normalizedSlug,
        videoId: plan.videoId,
        publishAt: plan.publishAt || null,
        env: this.env,
      });
    }
    return {
      ...applied,
      projectSlug: normalizedSlug,
      publishAt: plan.publishAt || null,
      autoLinkProject: autoLinkProject !== false,
      backendLink,
    };
  }
}
