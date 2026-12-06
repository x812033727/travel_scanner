#!/usr/bin/env node
/**
 * Local CLI harness for testing YouTube Studio CDP automation before deploying
 * as an MCP namespace inside `mokaair-flow-gateway`.
 *
 * Commands:
 *   node cli.mjs login [--profile default]
 *   node cli.mjs status [--profile default] [--headless]
 *   node cli.mjs channels [--profile default]
 *   node cli.mjs switch --channel "<name|@handle>" [--profile default]
 *   node cli.mjs inspect [--url <url>] [--label <name>] [--profile default]
 *   node cli.mjs make-test-assets [--out ./test-assets]
 *   node cli.mjs upload-draft --meta <metadata.json> [--profile default] [--keep-open]
 *   node cli.mjs upload-subtitles --video-id <id> --meta <metadata.json> [--profile default]
 *   node cli.mjs plan-publish --video-id <id> --visibility <private|unlisted|public|schedule> [--publish-at <ISO>]
 *   node cli.mjs publish --confirm-token <token> [--profile default]
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadMokaairBundle } from "./bundle-loader.mjs";
import { readTranslationsState, syncEditPage, syncTranslations, uploadBundleFromScratch } from "./bundle-sync.mjs";
import { withChromeCdpSession } from "./cdp-client.mjs";
import { startRemoteStdioBridge } from "../flow-mcp/remote-bridge.mjs";
import { startStdioServer } from "./server.mjs";
import {
  STUDIO_ORIGIN,
  consumePublishPlan,
  createPublishPlan,
  normalizeUploadMetadata,
  resolveChromeBinary,
  resolveChromeProfileDir,
  resolveRuntimeHome,
  sanitizeProfileName,
} from "./config.mjs";
import {
  applyVisibility,
  checkSession,
  inspectPage,
  listChannels,
  switchChannel,
  uploadDraft,
  uploadSubtitles,
} from "./studio-driver.mjs";

function parseArgs(argv) {
  const [command = "help", ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return { command, flags };
}

function makeTestAssets(outDir) {
  const dir = path.resolve(outDir || "./test-assets");
  fs.mkdirSync(dir, { recursive: true });
  const videoPath = path.join(dir, "test-clip-3s.mp4");
  const thumbPath = path.join(dir, "test-thumb.png");
  const srtZhPath = path.join(dir, "zh-TW.srt");
  const srtEnPath = path.join(dir, "en.srt");
  const metaPath = path.join(dir, "test-metadata.json");

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=#1e293b:s=1280x720:d=3:r=30",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=48000:cl=stereo",
      "-t",
      "3",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      videoPath,
    ],
    { stdio: "pipe" },
  );

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=#0f766e:s=1280x720:d=1",
      "-frames:v",
      "1",
      thumbPath,
    ],
    { stdio: "pipe" },
  );

  fs.writeFileSync(
    srtZhPath,
    "1\n00:00:00,200 --> 00:00:02,800\n這是 Mokaair YouTube Studio CDP 測試字幕。\n",
    "utf8",
  );
  fs.writeFileSync(
    srtEnPath,
    "1\n00:00:00,200 --> 00:00:02,800\nThis is a Mokaair YouTube Studio CDP test subtitle.\n",
    "utf8",
  );

  const meta = {
    title: "[CDP TEST] Mokaair Studio 自動上傳測試（可刪除）",
    description: "本影片為 Chrome DevTools (CDP) 自動化測試草稿，確認後可直接刪除。",
    videoPath,
    thumbnailPath: thumbPath,
    madeForKids: false,
    alteredContent: true,
    playlists: [],
    tags: ["mokaair-test", "cdp-upload"],
    draftVisibility: "private",
    subtitles: [
      { language: "中文（台灣）", filePath: srtZhPath, withTiming: true },
      { language: "英文", filePath: srtEnPath, withTiming: true },
    ],
  };
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  return { dir, videoPath, thumbPath, srtZhPath, srtEnPath, metaPath };
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const runtimeHome = resolveRuntimeHome();
  const profile = sanitizeProfileName(flags.profile || "default");
  const headless = Boolean(flags.headless);
  const keepOpen = Boolean(flags["keep-open"]);
  const attachPort = flags["attach-port"] ? Number(flags["attach-port"]) : null;

  if (command === "mcp") {
    startStdioServer();
    return;
  }

  if (command === "remote-mcp") {
    startRemoteStdioBridge({ service: "youtube-studio", site: flags.site || null });
    return;
  }

  if (command === "login") {
    const chromeBin = resolveChromeBinary();
    if (!chromeBin) throw new Error("Chrome binary not found.");
    const userDataDir = resolveChromeProfileDir(runtimeHome, profile);
    fs.mkdirSync(userDataDir, { recursive: true });
    const args = [
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1366,900",
      STUDIO_ORIGIN,
    ];
    const child = spawn(chromeBin, args, { detached: true, stdio: "ignore" });
    child.unref();
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: "login_window_launched",
          profile,
          userDataDir,
          instructions: "Sign into Google / YouTube Studio in the opened Chrome window, then close Chrome before running status/upload commands.",
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "make-test-assets") {
    const assets = makeTestAssets(flags.out);
    console.log(JSON.stringify({ ok: true, ...assets }, null, 2));
    return;
  }

  if (command === "status") {
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      (cdp) => checkSession(cdp),
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === "channels") {
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      (cdp) => listChannels(cdp),
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === "switch") {
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      (cdp) => switchChannel(cdp, { channel: flags.channel || null, channelId: flags["channel-id"] || null }),
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === "inspect") {
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen, navigateUrl: flags.url || STUDIO_ORIGIN },
      (cdp) => inspectPage(cdp, { runtimeHome, label: flags.label || "manual" }),
    );
    console.log(JSON.stringify({ ok: true, screenshotPath: res.screenshotPath, domPath: res.domPath, url: res.dom.url }, null, 2));
    return;
  }

  if (command === "upload-draft") {
    if (!flags.meta) throw new Error("--meta <metadata.json> is required.");
    const raw = JSON.parse(fs.readFileSync(path.resolve(flags.meta), "utf8"));
    const meta = normalizeUploadMetadata(raw);
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      async (cdp) => {
        const draft = await uploadDraft(cdp, meta, { runtimeHome });
        let subResult = null;
        if (draft.videoId && meta.subtitles.length > 0 && !flags["skip-subtitles"]) {
          subResult = await uploadSubtitles(cdp, { videoId: draft.videoId, subtitles: meta.subtitles, runtimeHome });
        }
        return { ...draft, subtitles: subResult };
      },
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === "upload-subtitles") {
    if (!flags["video-id"] || !flags.meta) throw new Error("--video-id and --meta are required.");
    const raw = JSON.parse(fs.readFileSync(path.resolve(flags.meta), "utf8"));
    const meta = normalizeUploadMetadata(raw);
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      (cdp) => uploadSubtitles(cdp, { videoId: flags["video-id"], subtitles: meta.subtitles, runtimeHome }),
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === "inspect-bundle") {
    if (!flags.bundle) throw new Error("--bundle <dir> is required.");
    const bundle = loadMokaairBundle(flags.bundle, {
      draftVisibility: flags.visibility || "private",
      channel: flags.channel || null,
      channelId: flags["channel-id"] || null,
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          slug: bundle.slug,
          title: bundle.title,
          hasVideo: Boolean(bundle.videoPath),
          hasThumbnail: Boolean(bundle.thumbnailPath),
          hasDefaultSubtitle: Boolean(bundle.defaultSubtitlePath),
          defaultLanguage: bundle.defaultLanguage,
          categoryId: bundle.categoryId,
          categoryLabels: bundle.categoryLabels,
          madeForKids: bundle.madeForKids,
          alteredContent: bundle.alteredContent,
          tagsCount: bundle.tags.length,
          languages: bundle.languages.map((l) => ({
            code: l.code,
            labels: l.labels.exact,
            metadata: l.wantMetadata,
            captions: l.wantCaptions,
            dub: l.wantDub,
            localizedThumb: l.wantThumbnail,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "translations-status") {
    if (!flags["video-id"]) throw new Error("--video-id <id> is required.");
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      (cdp) => readTranslationsState(cdp, flags["video-id"], { navigate: true }),
    );
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return;
  }

  if (command === "resume-bundle") {
    if (!flags.bundle || !flags["video-id"]) throw new Error("--bundle <dir> and --video-id <id> are required.");
    const bundle = loadMokaairBundle(flags.bundle, {
      draftVisibility: flags.visibility || "private",
      channel: flags.channel || null,
      channelId: flags["channel-id"] || null,
    });
    const onlyLanguages = flags.langs ? String(flags.langs).split(",").map((s) => s.trim()).filter(Boolean) : null;
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      async (cdp) => {
        const editSync = flags["skip-edit"]
          ? { skipped: true }
          : await syncEditPage(cdp, {
              videoId: flags["video-id"],
              bundle,
              overwriteExisting: Boolean(flags.overwrite),
              runtimeHome,
            });
        const translations = flags["skip-translations"]
          ? { skipped: true }
          : await syncTranslations(cdp, {
              videoId: flags["video-id"],
              bundle,
              onlyLanguages,
              skipDefaultSubtitle: Boolean(flags["skip-default-sub"]),
              skipMetadata: Boolean(flags["skip-metadata"]),
              skipCaptions: Boolean(flags["skip-captions"]),
              skipAudio: Boolean(flags["skip-audio"]),
              skipThumbnails: Boolean(flags["skip-thumbnails"]),
              runtimeHome,
            });
        return { ok: true, slug: bundle.slug, videoId: flags["video-id"], editSync, translations };
      },
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === "upload-bundle") {
    if (!flags.bundle) throw new Error("--bundle <dir> is required.");
    const bundle = loadMokaairBundle(flags.bundle, {
      draftVisibility: flags.visibility || "private",
      channel: flags.channel || null,
      channelId: flags["channel-id"] || null,
    });
    const onlyLanguages = flags.langs ? String(flags.langs).split(",").map((s) => s.trim()).filter(Boolean) : null;
    const res = await withChromeCdpSession(
      { profile, runtimeHome, headless, attachPort, keepOpen },
      (cdp) =>
        uploadBundleFromScratch(cdp, {
          bundle,
          skipTranslations: Boolean(flags["skip-translations"]),
          onlyLanguages,
          runtimeHome,
        }),
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === "plan-publish") {
    const plan = createPublishPlan({
      runtimeHome,
      profile,
      videoId: flags["video-id"],
      visibility: flags.visibility,
      publishAt: flags["publish-at"] || null,
      timezone: flags.timezone || null,
    });
    console.log(JSON.stringify({ ok: true, plan }, null, 2));
    return;
  }

  if (command === "publish") {
    if (!flags["confirm-token"]) throw new Error("--confirm-token is required (run plan-publish first).");
    const plan = consumePublishPlan({
      runtimeHome,
      confirmToken: flags["confirm-token"],
      videoId: flags["video-id"] || null,
    });
    const res = await withChromeCdpSession(
      { profile: plan.profile, runtimeHome, headless, attachPort, keepOpen },
      (cdp) =>
        applyVisibility(cdp, {
          videoId: plan.videoId,
          visibility: plan.visibility,
          publishAt: plan.publishAt,
          runtimeHome,
        }),
    );
    console.log(JSON.stringify({ ok: true, plan: { videoId: plan.videoId, visibility: plan.visibility }, result: res }, null, 2));
    return;
  }

  console.log(`Mokaair YouTube Studio CDP CLI
Usage:
  node cli.mjs login [--profile default]
  node cli.mjs status [--profile default]
  node cli.mjs channels [--profile default]
  node cli.mjs switch --channel "<name|@handle>" [--profile default]
  node cli.mjs inspect [--url <url>] [--label <name>]
  node cli.mjs make-test-assets [--out ./test-assets]
  node cli.mjs upload-draft --meta <metadata.json> [--skip-subtitles] [--keep-open]
  node cli.mjs upload-subtitles --video-id <id> --meta <metadata.json>
  node cli.mjs plan-publish --video-id <id> --visibility <private|unlisted|public|schedule> [--publish-at <ISO>]
  node cli.mjs publish --confirm-token <token>`);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
  process.exit(1);
});
