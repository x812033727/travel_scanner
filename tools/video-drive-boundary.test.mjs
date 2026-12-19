/**
 * Route B anti-leak boundary guard (2026-11-25).
 *
 * Owner decision: all new video rules, lessons, topic pools, finalized episode scripts
 * (`video.json`, `script.md`, `i18n/*.json`), and media assets live on Google Drive
 * (`AI/備份/AI劇/_START-HERE.md` and `AI/備份/AI劇/_規則/`) as the single source of truth —
 * zero new per-episode commits or binary assets in GitHub.
 *
 * Legacy directories/files already in `docs/videos/` are frozen below and may only shrink
 * as Stage 3 moves them to Google Drive (`tasks/open/2026-11-25-slim-docs-videos-pools-and-plans.md`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MEDIA_BINARY = /\.(png|jpe?g|gif|webp|avif|mp3|mp4|m4a|wav|webm|mov|zip|gz|tgz|pdf)$/i;

// Frozen legacy episode directories under docs/videos/. Shrink-only: never add new entries.
const LEGACY_EPISODE_DIRS = new Set([
  "curio-five-recuts-20261012",
  "curio-h01",
  "curio-h01-v2",
  "curio-h01-v3",
  "curio-h02-v2",
  "curio-h03-v2",
  "curio-h04-v2",
  "curio-h04-v3",
  "curio-h05-v2",
  "curio-h05-v3",
  "curio-h06-v2",
  "curio-h07",
  "curio-h07-v2",
  "curio-h09-v2",
  "curio-h10",
  "curio-h11",
  "curio-h12",
  "curio-h24",
  "curio-l08",
  "curio-l08-v2",
  "curio-m09",
  "curio-next-five-20261016",
  "curio-s01",
  "curio-s02",
  "curio-s03",
  "curio-s06",
  "curio-s07",
  "curio-s09",
  "curio-s10",
  "curio-s10-v2",
  "curio-s11",
  "curio-s12",
  "curio-s13",
  "curio-s13-v2",
  "curio-s14",
  "curio-s15",
  "curio-s16",
  "curio-s17",
  "curio-s18",
  "curio-s19",
  "curio-s20",
  "curio-s21",
  "curio-s23-v2",
  "curio-s24",
  "curio-s24-v2",
  "curio-s25",
  "curio-s25-v2",
  "curio-s26",
  "curio-s26-v2",
  "curio-s27",
  "curio-s28",
  "curio-s29",
  "curio-s30",
  "curio-s30-v2",
  "curio-s31",
  "curio-s34",
  "curio-s37",
  "curio-s42",
  "curio-s43",
  "curio-s44",
  "curio-s45",
  "curio-s48",
  "curio-u02",
  "curio-u02-v2",
  "curio-u02-v3",
  "curio-u09",
  "curio-w01-dolby-licensing",
  "curio-w02-michelin-guide-stars",
  "curio-w03-garmin-smartphone-pivot",
  "sothatswhy-b26",
  "sothatswhy-p02-cloud-rain",
  "sothatswhy-p05-down-jacket",
  "sothatswhy-p07-fridge-door",
  "sothatswhy-p08-popcorn-pressure",
  "sothatswhy-p14-sky-colors",
  "sothatswhy-p25-train-tunnel",
  "sothatswhy-t26",
  "sothatswhy-t27",
  "story-everyday-bialetti-c16",
  "story-everyday-bubble-wrap-c04",
  "story-everyday-bubble-wrap-c04-pilot",
  "story-everyday-camelbak-c14",
  "story-everyday-crocs-c01",
  "story-everyday-dr-martens-c07",
  "story-everyday-fiskars-c18",
  "story-everyday-frixion-c15",
  "story-everyday-kikkoman-c08",
  "story-everyday-kikkoman-c08-short-v8",
  "story-everyday-kincho-c05",
  "story-everyday-moleskine-c03",
  "story-everyday-nalgene-c17",
  "story-everyday-oxo-c10",
  "story-everyday-patagonia-c09",
  "story-everyday-patagonia-c09-review",
  "story-everyday-patagonia-c09-revised-script-review",
  "story-everyday-patagonia-c09-script-review",
  "story-everyday-play-doh-c06",
  "story-everyday-pyrex-c12",
  "story-everyday-pyrex-c12-review",
  "story-everyday-pyrex-c12-script",
  "story-everyday-seven-bank-c19",
  "story-everyday-tupperware-c02",
  "story-everyday-ucc-c11",
  "story-everyday-victorinox-c13",
  "story-everyday-zippo-c20",
  "story-everyday-zippo-c20-short-v8",
  "story-plans",
]);

// Shrink-only ceiling for tracked binary media files under docs/videos/.
const MAX_LEGACY_BINARY_FILES = 246; // 349 until the topic pools left GitHub (2026-12-06)

function trackedDocsVideos() {
  const raw = execFileSync("git", ["ls-files", "-z", "--", "docs/videos"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return raw.split("\0").filter(Boolean);
}

test("no new episode script directories are committed under docs/videos/ (Route B: Drive SSOT)", () => {
  const added = new Set();
  for (const file of trackedDocsVideos()) {
    const match = /^docs\/videos\/((?:curio|sothatswhy|story)-[^/]+)\//.exec(file);
    if (match && !LEGACY_EPISODE_DIRS.has(match[1])) {
      added.add(match[1]);
    }
  }
  assert.deepEqual(
    [...added].sort(),
    [],
    "New episode scripts must live on Google Drive (`npm run vdrive -- push-episode`), not in GitHub docs/videos/.",
  );
});

test("tracked binary media files under docs/videos/ never increase", () => {
  const binaries = trackedDocsVideos().filter((f) => MEDIA_BINARY.test(f));
  assert.ok(
    binaries.length <= MAX_LEGACY_BINARY_FILES,
    `docs/videos/ has ${binaries.length} tracked binary files (limit ${MAX_LEGACY_BINARY_FILES}); store new media on Google Drive instead.`,
  );
});

test("gitignore blocks local Drive rule cache and episode draft workdirs", () => {
  const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  assert.match(gitignore, /^\.cache\/video-drive\/$/m);
  assert.match(gitignore, /^work\/video-episodes\/$/m);
});

test("the topic pools are Drive-only: never tracked again, ignored as local working copies", () => {
  // 2026-12-06: the pools left GitHub (Drive 題庫-<系列>-latest is the only copy, and the admin
  // follows it through the video worker). A session may copy one back to grow it, never commit it.
  const pools = ["docs/videos/history-curiosity/pool/", "docs/videos/so-thats-why/pool/"];
  const tracked = trackedDocsVideos().filter((file) => pools.some((pool) => file.startsWith(pool)));
  assert.deepEqual(tracked.slice(0, 5), [], "Topic pools live on Google Drive; upload the pool there instead.");
  const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  for (const pool of pools) assert.ok(gitignore.split(/\r?\n/).includes(`/${pool}`), `.gitignore must list /${pool}`);
});

test("agent entrypoints and curio-episode skill point to Google Drive SSOT (_START-HERE.md & vdrive)", () => {
  for (const rel of ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".agents/skills/curio-episode/SKILL.md"]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(text, /_START-HERE\.md/, `${rel} must point to Google Drive _START-HERE.md`);
    assert.match(text, /npm run vdrive -- pull-rules/, `${rel} must document npm run vdrive -- pull-rules`);
  }
});

// Rule and lesson files whose only source is Google Drive `_規則/` (2026-12-06). The repo keeps a
// pointer stub at each path so old links still land somewhere; PR #2248 edited these repo copies
// instead of Drive, and the two drifted apart. Each stub must stay short and name its Drive file.
const DRIVE_ONLY_STUBS = {
  "docs/videos/explainer-series/FLOW-PRODUCTION-RULES.md": "解說系列共用/FLOW-PRODUCTION-RULES.md",
  "docs/videos/explainer-series/README.md": "解說系列共用/README.md",
  "docs/videos/history-curiosity/CURIO-FLOW-CHECKLIST.md": "奇聞檔案局/CURIO-FLOW-CHECKLIST.md",
  "docs/videos/history-curiosity/README.md": "奇聞檔案局/README.md",
  "docs/videos/history-curiosity/look.md": "奇聞檔案局/look.md",
  "docs/videos/lessons/curio.md": "奇聞檔案局/curio-lessons.md",
  "docs/videos/lessons/explainer.md": "解說系列共用/explainer-lessons.md",
  "docs/videos/lessons/shared.md": "通用/shared-lessons.md",
  "docs/videos/lessons/shorts.md": "短劇與漫劇/shorts-lessons.md",
  "docs/videos/lessons/sothatswhy.md": "原來如此事務所/sothatswhy-lessons.md",
  "docs/videos/lessons/tai-nainai.md": "短劇與漫劇/tai-nainai-lessons.md",
  "docs/videos/lessons/zhong-tian-qu-qi.md": "短劇與漫劇/zhong-tian-qu-qi-lessons.md",
  "docs/videos/lessons/zhong-tian-qu-qi-r2.md": "種田娶妻打天下（真人版）/zhongtian-live-lessons.md",
  "docs/videos/so-thats-why/CURRENT.md": "原來如此事務所/CURRENT.md",
  "docs/videos/so-thats-why/look.md": "原來如此事務所/look.md",
  "docs/videos/so-thats-why/thumbnails.md": "原來如此事務所/thumbnails.md",
  "docs/videos/so-thats-why/series-sheets/README.md": "原來如此事務所/series-sheets-README.md",
  "docs/videos/so-thats-why/dialogue-pilot-20261103/README.md": "原來如此事務所/dialogue-pilot-README.md",
};
const MAX_STUB_BYTES = 1024;

test("Drive-only rule and lesson files stay pointer stubs (rules live in Drive _規則/)", () => {
  for (const [rel, driveRel] of Object.entries(DRIVE_ONLY_STUBS)) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const bytes = Buffer.byteLength(text, "utf8");
    const body = text.split("\n").filter((line) => line.trim() && !line.startsWith("# "));
    const hint = `${rel} is a pointer to Drive _規則/${driveRel}; edit the rule there with \`npm run vdrive -- push-rule\`, not in the repo.`;
    assert.ok(bytes <= MAX_STUB_BYTES, `${hint} (${bytes} bytes > ${MAX_STUB_BYTES})`);
    assert.equal(body.length, 1, `${hint} (expected one line under the title, found ${body.length})`);
    assert.ok(text.includes(`AI/備份/AI劇/_規則/${driveRel}`), `${hint} (stub must name its Drive path)`);
    assert.match(text, /npm run vdrive -- (pull-rules|push-rule)/, hint);
  }
});

test("repo pointers to Drive _規則/ name a file, not just a folder", () => {
  const pointers = [...Object.keys(DRIVE_ONLY_STUBS), "docs/videos/shorts-drama/README.md"];
  for (const rel of pointers) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const named = [...text.matchAll(/`AI\/備份\/AI劇\/_規則\/([^`]*)`/g)].map((match) => match[1]);
    assert.ok(named.length > 0, `${rel} names its Drive original`);
    for (const target of named) {
      assert.match(target, /[^/]\.(md|json)$/, `${rel} points at the Drive folder _規則/${target}; name the file that holds its content`);
    }
  }
});

test("docs/videos/lessons/ holds only Drive pointer stubs", () => {
  const extra = trackedDocsVideos().filter(
    (file) => file.startsWith("docs/videos/lessons/") && !(file in DRIVE_ONLY_STUBS),
  );
  assert.deepEqual(extra, [], "New lessons go to Drive _規則/ with `npm run vdrive -- push-rule`, not docs/videos/lessons/.");
});

test("docs/videos/rules-sync (repo -> Drive push) stays retired", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "docs", "videos", "rules-sync")), false);
});
