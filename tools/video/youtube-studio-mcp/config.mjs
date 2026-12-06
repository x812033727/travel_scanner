/**
 * Cross-platform configuration, profile paths, and safety helpers for
 * Mokaair YouTube Studio CDP / MCP automation (`mokaair-youtube-studio`).
 *
 * Follows the same isolation model as `tools/video/flow-music-mcp/config.mjs`:
 *   - Dedicated isolated `--user-data-dir` per profile (never touches daily Chrome).
 *   - Works identically on Windows (local test) and Ubuntu VPS (`xvfb-run`).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MCP_SERVER_NAME = "mokaair-youtube-studio";
export const MCP_SERVER_VERSION = "0.1.0";
export const STUDIO_ORIGIN = "https://studio.youtube.com";

export const VALID_VISIBILITIES = Object.freeze(["private", "unlisted", "public", "schedule"]);
export const VALID_DRAFT_VISIBILITIES = Object.freeze(["private", "unlisted"]);

export function sanitizeProfileName(name = "default") {
  const clean = String(name || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "");
  return clean || "default";
}

export function resolveRuntimeHome({ env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  if (env.MOKAAIR_YT_STUDIO_HOME && env.MOKAAIR_YT_STUDIO_HOME.trim()) {
    return env.MOKAAIR_YT_STUDIO_HOME.trim();
  }
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.win32.join(env.USERPROFILE || homedir, "AppData", "Local");
    return path.win32.join(localAppData, "mokaair-youtube-studio");
  }
  return path.join(homedir, ".mokaair-youtube-studio");
}

export function resolveChromeProfilesRoot(runtimeHome = resolveRuntimeHome()) {
  return path.join(runtimeHome, "chrome-profiles");
}

export function resolveChromeProfileDir(runtimeHome = resolveRuntimeHome(), profile = "default") {
  return path.join(resolveChromeProfilesRoot(runtimeHome), `profile_${sanitizeProfileName(profile)}`);
}

export function resolvePlansDir(runtimeHome = resolveRuntimeHome()) {
  return path.join(runtimeHome, "publish-plans");
}

export function resolveDiagnosticsDir(runtimeHome = resolveRuntimeHome()) {
  return path.join(runtimeHome, "diagnostics");
}

export function resolveStagingDir(runtimeHome = resolveRuntimeHome()) {
  return path.join(runtimeHome, "staging");
}

export function resolveJobsDir(runtimeHome = resolveRuntimeHome()) {
  return path.join(runtimeHome, "jobs");
}

export function resolveLocksDir(runtimeHome = resolveRuntimeHome()) {
  return path.join(runtimeHome, "locks");
}

export function resolveRcloneConfig({ env = process.env, homedir = os.homedir() } = {}) {
  const candidates = [
    env.MOKAAIR_YT_RCLONE_CONFIG,
    env.RCLONE_CONFIG,
    path.join(homedir, ".config", "rclone", "rclone.conf"),
    "/etc/travel-scanner/rclone-videos/rclone.conf",
    path.join(homedir, "rclone-videos.conf"),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      try {
        fs.accessSync(candidate, fs.constants.R_OK);
        return candidate;
      } catch {
        // unreadable by current user, try next
      }
    }
  }
  return null;
}

export function resolveDriveRemote({ env = process.env } = {}) {
  const raw = String(env.MOKAAIR_YT_DRIVE_REMOTE || "videobackup:").trim();
  return raw.endsWith(":") ? raw : `${raw}:`;
}

export function resolveChromeBinary({ env = process.env, platform = process.platform } = {}) {
  if (env.MOKAAIR_CHROME_BIN && fs.existsSync(env.MOKAAIR_CHROME_BIN)) {
    return env.MOKAAIR_CHROME_BIN;
  }
  const candidates =
    platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          path.win32.join(env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
        ]
      : platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * Validates and normalizes metadata for a YouTube Studio upload.
 */
export function normalizeUploadMetadata(raw = {}) {
  const title = String(raw.title || "").trim();
  if (!title) throw new Error("Upload metadata requires a non-empty `title`.");
  if (title.length > 100) throw new Error(`Title exceeds YouTube 100-char limit (${title.length} chars).`);

  const description = String(raw.description || "").trim();
  if (description.length > 5000) {
    throw new Error(`Description exceeds YouTube 5000-char limit (${description.length} chars).`);
  }

  const madeForKids = Boolean(raw.madeForKids ?? false);
  const alteredContent =
    raw.alteredContent === undefined || raw.alteredContent === null ? null : Boolean(raw.alteredContent);

  const playlists = Array.isArray(raw.playlists)
    ? raw.playlists.map((p) => String(p || "").trim()).filter(Boolean)
    : raw.playlist
      ? [String(raw.playlist).trim()].filter(Boolean)
      : [];

  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => String(t || "").trim()).filter(Boolean)
    : typeof raw.tags === "string"
      ? raw.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

  const tagsTotalLength = tags.join(",").length;
  if (tagsTotalLength > 500) {
    throw new Error(`Tags exceed YouTube 500-char limit (${tagsTotalLength} chars).`);
  }

  const draftVisibility = String(raw.draftVisibility || "unlisted").trim().toLowerCase();
  if (!VALID_DRAFT_VISIBILITIES.includes(draftVisibility)) {
    throw new Error(
      `Invalid draftVisibility "${draftVisibility}". Draft uploads only allow: ${VALID_DRAFT_VISIBILITIES.join(", ")}.`,
    );
  }

  const subtitles = Array.isArray(raw.subtitles)
    ? raw.subtitles.map((sub, idx) => {
        const language = String(sub?.language || "").trim();
        const filePath = String(sub?.filePath || "").trim();
        if (!language || !filePath) {
          throw new Error(`Subtitle entry #${idx} requires both \`language\` and \`filePath\`.`);
        }
        return {
          language,
          filePath: path.resolve(filePath),
          withTiming: sub?.withTiming !== false,
        };
      })
    : [];

  return {
    title,
    description,
    videoPath: raw.videoPath ? path.resolve(String(raw.videoPath)) : null,
    thumbnailPath: raw.thumbnailPath ? path.resolve(String(raw.thumbnailPath)) : null,
    madeForKids,
    alteredContent,
    playlists,
    tags,
    videoLanguage: raw.videoLanguage ? String(raw.videoLanguage).trim() : null,
    draftVisibility,
    subtitles,
    channel: raw.channel ? String(raw.channel).trim() : null,
    channelId: raw.channelId ? String(raw.channelId).trim() : null,
  };
}

/**
 * Generates a single-use publish confirmation plan & token (mirrors flow-mcp's
 * confirm_token guardrail so public/schedule publishing always requires explicit sign-off).
 */
export function createPublishPlan({
  runtimeHome = resolveRuntimeHome(),
  profile = "default",
  videoId,
  channelId = null,
  visibility,
  publishAt = null,
  timezone = null,
  summary = {},
  ttlMinutes = 30,
}) {
  const vis = String(visibility || "").trim().toLowerCase();
  if (!VALID_VISIBILITIES.includes(vis)) {
    throw new Error(`Invalid visibility "${visibility}". Expected one of: ${VALID_VISIBILITIES.join(", ")}.`);
  }
  if (vis === "schedule" && !publishAt) {
    throw new Error('visibility="schedule" requires `publishAt` (e.g. "2026-12-05T20:00:00+08:00").');
  }
  if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(String(videoId))) {
    throw new Error(`Invalid videoId "${videoId}".`);
  }

  const nonce = crypto.randomBytes(16).toString("hex");
  const token = crypto
    .createHash("sha256")
    .update(`${profile}:${videoId}:${vis}:${publishAt || ""}:${nonce}`)
    .digest("hex")
    .slice(0, 32);

  const now = Date.now();
  const plan = {
    confirmToken: token,
    profile: sanitizeProfileName(profile),
    videoId: String(videoId),
    channelId,
    visibility: vis,
    publishAt: publishAt ? String(publishAt) : null,
    timezone: timezone ? String(timezone) : null,
    summary,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMinutes * 60_000).toISOString(),
    consumedAt: null,
  };

  const planPath = path.join(resolvePlansDir(runtimeHome), `${token}.json`);
  atomicWriteJson(planPath, plan);
  return plan;
}

export function consumePublishPlan({ runtimeHome = resolveRuntimeHome(), confirmToken, videoId = null }) {
  const token = String(confirmToken || "").trim();
  if (!/^[a-f0-9]{32}$/.test(token)) {
    throw new Error("Invalid confirm_token format.");
  }
  const planPath = path.join(resolvePlansDir(runtimeHome), `${token}.json`);
  const plan = readJsonSafe(planPath, null);
  if (!plan) {
    throw new Error("confirm_token not found. Run plan-publish first.");
  }
  if (plan.consumedAt) {
    throw new Error(`confirm_token was already consumed at ${plan.consumedAt}.`);
  }
  if (Date.now() > Date.parse(plan.expiresAt)) {
    throw new Error(`confirm_token expired at ${plan.expiresAt}. Run plan-publish again.`);
  }
  if (videoId && plan.videoId !== videoId) {
    throw new Error(`confirm_token is bound to video "${plan.videoId}", not "${videoId}".`);
  }
  plan.consumedAt = new Date().toISOString();
  atomicWriteJson(planPath, plan);
  return plan;
}
