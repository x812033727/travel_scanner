import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { linkProjectToYouTube, normalizeProjectSlug } from "./backend-link.mjs";
import { inferDefaultPlaylists, loadMokaairBundle } from "./bundle-loader.mjs";
import { consumePublishPlan, createPublishPlan, normalizeUploadMetadata, sanitizeProfileName } from "./config.mjs";
import { buildRcloneArgs, sanitizeDrivePath } from "./drive-pull.mjs";
import { YouTubeStudioOrchestrator } from "./orchestrator.mjs";
import { MCP_TOOLS, createToolDispatcher, handleJsonRpcMessage } from "./server.mjs";
import { parseScheduleDateParts } from "./studio-driver.mjs";

test("sanitizeProfileName and sanitizeDrivePath reject unsafe paths", () => {
  assert.equal(sanitizeProfileName("Mokaair / Main"), "mokaair_main");
  assert.equal(sanitizeProfileName(""), "default");
  assert.equal(sanitizeDrivePath("AI劇/奇聞檔案局/w04.zip"), "videobackup:AI劇/奇聞檔案局/w04.zip");
  assert.equal(sanitizeDrivePath("videobackup:AI劇/w04.zip"), "videobackup:AI劇/w04.zip");
  assert.throws(() => sanitizeDrivePath("../secret.zip"), /Unsafe drivePath/);
  assert.deepEqual(buildRcloneArgs(["listremotes"], { rcloneConfig: "/tmp/rc.conf" }), [
    "--config",
    "/tmp/rc.conf",
    "listremotes",
  ]);
});

test("normalizeUploadMetadata enforces draft-only visibility and character limits", () => {
  const meta = normalizeUploadMetadata({
    title: "Test Episode",
    description: "Description text",
    tags: ["tag1", "tag2"],
    alteredContent: true,
    draftVisibility: "private",
  });
  assert.equal(meta.draftVisibility, "private");
  assert.throws(() => normalizeUploadMetadata({ title: "Bad", draftVisibility: "public" }), /Draft uploads only allow/);
  assert.throws(() => normalizeUploadMetadata({ title: "x".repeat(101) }), /100-char limit/);
});

test("loadMokaairBundle parses multi-language bundle directory", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-bundle-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "metadata.json"),
      JSON.stringify({
        title: "測試影片",
        description: "中文說明",
        tags: ["a", "b"],
        category_id: "27",
        made_for_kids: false,
        contains_synthetic_media: true,
        default_language: "zh-TW",
        localizations: {
          en: { title: "Test Video", description: "English desc" },
          ja: { title: "テスト動画", description: "日本語説明" },
        },
        language_choice: {
          en: { metadata: true, captions: true, dub: true },
          ja: { metadata: true, captions: true, dub: true },
        },
      }),
    );
    fs.writeFileSync(path.join(tmpDir, "final.mp4"), "fake-mp4");
    fs.writeFileSync(path.join(tmpDir, "thumbnail.png"), "fake-png");
    fs.writeFileSync(path.join(tmpDir, "thumbnail.en.jpg"), "fake-jpg");
    fs.writeFileSync(path.join(tmpDir, "zh-TW.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHi\n");
    fs.writeFileSync(path.join(tmpDir, "en.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHi\n");
    fs.writeFileSync(path.join(tmpDir, "dub.en.m4a"), "fake-m4a");

    const bundle = loadMokaairBundle(tmpDir);
    assert.ok(bundle.videoPath?.endsWith("final.mp4"));
    assert.ok(bundle.thumbnailPath?.endsWith("thumbnail.png"));
    assert.equal(bundle.categoryId, "27");
    assert.deepEqual(bundle.categoryLabels, ["教育", "Education"]);
    assert.equal(bundle.languages.length, 2);
    const en = bundle.languages.find((l) => l.code === "en");
    assert.equal(en.wantMetadata, true);
    assert.equal(en.wantCaptions, true);
    assert.equal(en.wantDub, true);
    assert.equal(en.wantThumbnail, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("loadMokaairBundle supports unpacked Google Drive folder layout (captions/, dubs/, thumbnails/)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-drive-folder-test-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "captions"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "dubs"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "thumbnails"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "descriptions"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "metadata.json"),
      JSON.stringify({
        title: "Drive Folder Episode",
        description: "中文說明",
        default_language: "zh-TW",
        localizations: {
          en: { title: "Drive Episode EN" },
        },
        language_choice: {
          en: { metadata: true, captions: true, dub: true },
        },
      }),
    );
    fs.writeFileSync(
      path.join(tmpDir, "backup.json"),
      JSON.stringify({ slug: "curio-w04-doraemon-after-fujiko", series: "curio" }),
    );
    fs.writeFileSync(path.join(tmpDir, "final.mp4"), "fake-mp4");
    fs.writeFileSync(path.join(tmpDir, "thumbnail.png"), "fake-png");
    fs.writeFileSync(path.join(tmpDir, "captions", "zh-TW.srt"), "1\n00:00:00,000 --> 00:00:01,000\n嗨\n");
    fs.writeFileSync(path.join(tmpDir, "captions", "en.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHi\n");
    fs.writeFileSync(path.join(tmpDir, "dubs", "en.m4a"), "fake-m4a");
    fs.writeFileSync(path.join(tmpDir, "thumbnails", "en.jpg"), "fake-jpg");
    fs.writeFileSync(path.join(tmpDir, "descriptions", "en.txt"), "Description from descriptions/en.txt");

    const bundle = loadMokaairBundle(tmpDir);
    assert.equal(bundle.projectSlug, "curio-w04-doraemon-after-fujiko");
    assert.equal(bundle.slug, "curio-w04-doraemon-after-fujiko");
    assert.deepEqual(bundle.playlists, ["奇聞檔案局"]);
    assert.ok(bundle.defaultSubtitlePath?.endsWith(path.join("captions", "zh-TW.srt")));
    const en = bundle.languages.find((l) => l.code === "en");
    assert.ok(en.subtitlePath?.endsWith(path.join("captions", "en.srt")));
    assert.ok(en.dubPath?.endsWith(path.join("dubs", "en.m4a")));
    assert.ok(en.localizedThumbnailPath?.endsWith(path.join("thumbnails", "en.jpg")));
    assert.equal(en.description, "Description from descriptions/en.txt");
    assert.equal(en.wantCaptions, true);
    assert.equal(en.wantDub, true);
    assert.equal(en.wantThumbnail, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MCP server exposes 14 tools and enforces confirm_token publish guardrail", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "yt-mcp-home-"));
  try {
    const orchestrator = new YouTubeStudioOrchestrator({ runtimeHome: tmpHome });
    const dispatch = createToolDispatcher(orchestrator);

    const init = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
      { dispatch },
    );
    assert.equal(init.result.serverInfo.name, "mokaair-youtube-studio");

    const list = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, { dispatch });
    assert.equal(list.result.tools.length, 14);
    assert.equal(MCP_TOOLS.length, 14);

    // Plan publish issues single-use token
    const planCall = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "yt_plan_publish",
          arguments: { videoId: "lO0Rgtg0-Yk", visibility: "schedule", publishAt: "2026-12-10T20:00:00+08:00" },
        },
      },
      { dispatch },
    );
    const planPayload = JSON.parse(planCall.result.content[0].text);
    assert.equal(planPayload.ok, true);
    assert.match(planPayload.plan.confirmToken, /^[a-f0-9]{32}$/);

    // Consuming directly works once and rejects replay
    const consumed = consumePublishPlan({
      runtimeHome: tmpHome,
      confirmToken: planPayload.plan.confirmToken,
      videoId: "lO0Rgtg0-Yk",
    });
    assert.equal(consumed.visibility, "schedule");
    assert.throws(
      () => consumePublishPlan({ runtimeHome: tmpHome, confirmToken: planPayload.plan.confirmToken }),
      /already consumed/,
    );

    // Status without remote probe works cleanly
    const statusCall = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "yt_status", arguments: { probeRemote: false } },
      },
      { dispatch },
    );
    const statusPayload = JSON.parse(statusCall.result.content[0].text);
    assert.equal(statusPayload.ok, true);
    assert.equal(statusPayload.profile, "default");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("inferDefaultPlaylists maps main series slugs without secondary playlists", () => {
  assert.deepEqual(inferDefaultPlaylists("curio-w43-gunpla"), ["奇聞檔案局"]);
  assert.deepEqual(inferDefaultPlaylists("sothatswhy-g827-first-tea-wash"), ["原來如此事務所"]);
  assert.deepEqual(inferDefaultPlaylists("other-series-01"), []);
});

test("parseScheduleDateParts parses ISO schedule timestamp", () => {
  const p = parseScheduleDateParts("2026-12-10T20:30:00+08:00");
  assert.equal(p.isoDate, "2026-12-10");
  assert.equal(p.time24, "20:30");
});

test("normalizeProjectSlug and linkProjectToYouTube call /api/video/reviews/{slug}/youtube", async () => {
  assert.equal(normalizeProjectSlug("curio-w04-doraemon-after-fujiko-upload"), "curio-w04-doraemon-after-fujiko");
  assert.equal(normalizeProjectSlug("unpacked"), null);

  const skipped = await linkProjectToYouTube({
    projectSlug: "curio-w04-doraemon-after-fujiko",
    videoId: "lO0Rgtg0-Yk",
    env: {},
  });
  assert.equal(skipped.skipped, true);

  let seenUrl = null;
  let seenBody = null;
  let seenAuth = null;
  const linked = await linkProjectToYouTube({
    projectSlug: "curio-w04-doraemon-after-fujiko",
    videoId: "lO0Rgtg0-Yk",
    publishAt: "2026-12-10T20:00:00+08:00",
    env: { MOKAAIR_API_BASE: "https://mokaair.com", MOKAAIR_FLOW_API_TOKEN: "mkv_test_token_1234567890" },
    fetchImpl: async (url, init) => {
      seenUrl = url;
      seenAuth = init.headers.Authorization;
      seenBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            slug: "curio-w04-doraemon-after-fujiko",
            youtube_video_id: "lO0Rgtg0-Yk",
            youtube_publish_at: "2026-12-10T20:00:00+08:00",
          }),
      };
    },
  });
  assert.equal(linked.ok, true);
  assert.equal(seenUrl, "https://mokaair.com/api/video/reviews/curio-w04-doraemon-after-fujiko/youtube");
  assert.equal(seenAuth, "Bearer mkv_test_token_1234567890");
  assert.deepEqual(seenBody, { url: "lO0Rgtg0-Yk", publish_at: "2026-12-10T20:00:00+08:00" });
});
