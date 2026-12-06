// The backup round (backup.mjs) against a fake rclone that copies between real folders, and a
// fake site: what is copied, when it is copied again, and when the tidy may clear a video.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { backupRound, contentsOf, DRIVE_LOOKUPS_PER_ROUND, drivePath, MANIFEST_FILE, planFiles, prefixUnder, STATE_FILE, vdrivePath, verdictOf, videoDir } from "./backup.mjs";
import { clearedLine, roundLines, tidyRound } from "./tidy.mjs";

const NOW = new Date("2026-10-20T03:00:00Z");
const later = (minutes) => new Date(NOW.getTime() + minutes * 60_000);

function sandbox() {
  const box = mkdtempSync(path.join(os.tmpdir(), "backup-test-"));
  const work = path.join(box, "work");
  const drive = path.join(box, "drive");
  mkdirSync(work, { recursive: true });
  mkdirSync(drive, { recursive: true });
  const conf = path.join(box, "rclone.conf");
  writeFileSync(conf, "[videobackup]\ntype = alias\n");
  return { box, work, drive, conf };
}

function put(dir, name, content = name) {
  const file = path.join(dir, ...name.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** A video on YouTube with an upload package, and the media that never goes to Drive. */
function video(work, slug, files = {}) {
  const dir = path.join(work, slug);
  put(dir, "auto.json", JSON.stringify({ slug, status: "done", youtube_video_id: "dQw4w9WgXcQ" }));
  const defaults = {
    "upload/final.mp4": "cut",
    "upload/metadata.json": JSON.stringify({ skipped_caption_locales: {}, skipped_dub_locales: {} }),
    "upload/description.zh-TW.txt": "說明",
    "upload/captions/zh-TW.srt": "字幕",
    "upload/thumbnail.jpg": "jpg",
    "segments/s1.mp4": "never",
    "build/video.mp4": "never",
    "frames/f.png": "never",
  };
  for (const [name, content] of Object.entries({ ...defaults, ...files })) if (content !== null) put(dir, name, content);
  return dir;
}

const listing = (dir, prefix = "") => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? listing(path.join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`])).sort() : []);

/** rclone over real folders: the remote "videobackup:" is `drive`. `fail` makes a command fail. */
function fakeRclone(drive, { free = 100 * 1024 ** 3, fail = {}, corrupt = false } = {}) {
  const calls = [];
  const local = (where) => (where.startsWith("videobackup:") ? path.join(drive, ...where.slice("videobackup:".length).split("/").filter(Boolean)) : where);
  const run = async (args) => {
    calls.push(args);
    const [command] = args;
    if (fail[command]) return { code: 1, stdout: "", stderr: `${command} failed: ${fail[command]}` };
    if (command === "about") return { code: 0, stdout: JSON.stringify({ total: 15 * 1024 ** 3, free }), stderr: "" };
    if (command === "copy") {
      const [, source, target] = args;
      const backupDir = local(args[args.indexOf("--backup-dir") + 1]);
      for (const relative of listing(source)) {
        const into = path.join(local(target), relative);
        if (existsSync(into) && readFileSync(into, "utf8") !== readFileSync(path.join(source, relative), "utf8")) {
          mkdirSync(path.dirname(path.join(backupDir, relative)), { recursive: true });
          cpSync(into, path.join(backupDir, relative));
        }
        mkdirSync(path.dirname(into), { recursive: true });
        cpSync(path.join(source, relative), into);
        if (corrupt) writeFileSync(into, "garbled");
      }
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "check") {
      const [, source, target] = args;
      const bad = listing(source).filter((relative) => !existsSync(path.join(local(target), relative)) || readFileSync(path.join(local(target), relative), "utf8") !== readFileSync(path.join(source, relative), "utf8"));
      return bad.length ? { code: 1, stdout: "", stderr: `ERROR : ${bad[0]}: sizes differ\nNOTICE: ${bad.length} differences found` } : { code: 0, stdout: "", stderr: "" };
    }
    if (command === "copyto") {
      const into = local(args[2]);
      mkdirSync(path.dirname(into), { recursive: true });
      cpSync(args[1], into);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "lsf") {
      const where = local(args[1]);
      if (!existsSync(where)) return { code: 3, stdout: "", stderr: "ERROR : directory not found" };
      return { code: 0, stdout: readdirSync(where, { withFileTypes: true }).map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).join("\n"), stderr: "" };
    }
    if (command === "move") {
      const [, from, to] = args;
      if (!existsSync(local(from))) return { code: 3, stdout: "", stderr: "ERROR : directory not found" };
      const backupDir = args.includes("--backup-dir") ? local(args[args.indexOf("--backup-dir") + 1]) : null;
      const skipOld = args.includes("--exclude") && args[args.indexOf("--exclude") + 1] === "/_舊版/**";
      for (const relative of listing(local(from))) {
        if (skipOld && relative.startsWith("_舊版/")) continue;
        const into = path.join(local(to), relative);
        const source = path.join(local(from), relative);
        if (existsSync(into)) {
          if (args.includes("--ignore-existing")) continue;
          if (readFileSync(into, "utf8") !== readFileSync(source, "utf8")) {
            mkdirSync(path.dirname(path.join(backupDir, relative)), { recursive: true });
            cpSync(into, path.join(backupDir, relative));
          }
        }
        mkdirSync(path.dirname(into), { recursive: true });
        cpSync(source, into);
        rmSync(source);
      }
      const prune = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) prune(path.join(dir, entry.name));
        if (!readdirSync(dir).length) rmSync(dir, { recursive: true });
      };
      if (args.includes("--delete-empty-src-dirs")) prune(local(from));
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "moveto") {
      const [, from, to] = args;
      if (!existsSync(local(from))) return { code: 3, stdout: "", stderr: "ERROR : directory not found" };
      mkdirSync(path.dirname(local(to)), { recursive: true });
      cpSync(local(from), local(to), { recursive: true });
      rmSync(local(from), { recursive: true, force: true });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "lsjson") {
      // Drive's id of a file or folder: a stable stand-in made from its path. Like rclone 1.74,
      // `--stat` on a folder answers as the root of its own listing, with no ID; a folder's id
      // only shows in its parent's listing.
      const remotePath = args.at(-1);
      const where = local(remotePath);
      if (!existsSync(where)) return { code: 3, stdout: "", stderr: "ERROR : directory not found" };
      const idFor = (each) => `id_${Buffer.from(each).toString("hex").slice(-24)}`;
      if (args[1] === "--dirs-only") {
        const base = remotePath.endsWith(":") ? remotePath : `${remotePath}/`;
        const dirs = readdirSync(where, { withFileTypes: true }).filter((entry) => entry.isDirectory());
        return { code: 0, stdout: JSON.stringify(dirs.map((entry) => ({ Path: entry.name, Name: entry.name, IsDir: true, ID: idFor(`${base}${entry.name}`) }))), stderr: "" };
      }
      if (statSync(where).isDirectory()) return { code: 0, stdout: JSON.stringify({ Path: "", Name: "", Size: -1, IsDir: true }), stderr: "" };
      return { code: 0, stdout: JSON.stringify({ Path: path.basename(where), Name: path.basename(where), IsDir: false, ID: idFor(remotePath) }), stderr: "" };
    }
    if (command === "deletefile") {
      rmSync(local(args[1]), { force: true });
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 2, stdout: "", stderr: `unknown command ${command}` };
  };
  return { run, calls };
}

const target = (slug, extra = {}) => ({
  slug, youtube_video_id: "dQw4w9WgXcQ", category: "explainer", series_key: "curio", series_slug: null, episode_number: null,
  folder: `奇聞檔案局/${slug}`, shared_folder: "奇聞檔案局/_共用", tier: "basic",
  expected: { required: ["final.mp4", "metadata.json"], descriptions: [], captions: [], dubs: [] }, backup: null, ...extra,
});

/** The site's backup routes: the config the worker reads, and every report it sends. */
function fakeSite({ videos = [], enabled = true, lock = "AI/備份", prefix = "", answer = () => "done", test: probe = null } = {}) {
  const site = { reports: [], locks: [], answers: [], drive: [], lock, test: probe };
  site.client = {
    config: async () => ({ enabled, path: "AI/備份", lock_path: site.lock, remote_prefix: enabled && site.lock ? prefix : null, problem: enabled ? (site.lock ? null : "no lock") : "備份尚未開啟", test: site.test, videos }),
    lock: async (body) => {
      site.locks.push(body);
      site.lock = body.lock_path;
      return {};
    },
    answer: async (id, body) => {
      site.answers.push({ id, ...body });
      site.test = null;
      return {};
    },
    drive: async (slug, body) => {
      site.drive.push({ slug, ...body });
      return {};
    },
    report: async (slug, body) => {
      site.reports.push({ slug, ...body });
      const state = body.state === "done" ? answer(slug, body) : body.state;
      return { state, missing: state === "partial" ? ["dubs/en"] : [] };
    },
  };
  return site;
}

function ctxFor(box, { now = NOW, env = {} } = {}) {
  // The daily Drive index has tests of its own (drive-index.test.mjs); these rounds leave it off.
  return { env: { VIDEO_WORKDIR: box.work, VIDEO_BACKUP_RCLONE_CONFIG: box.conf, VIDEO_BACKUP_LOCK_PATH: "AI/備份", TMPDIR: box.box, VIDEO_BACKUP_INDEX_HOURS: "0", ...env }, now: () => now, root: path.join(box.box, "repo") };
}

const stateOf = (dir) => JSON.parse(readFileSync(path.join(dir, STATE_FILE), "utf8"));

test("paths: a pasted PC path and a lock read as the site reads them", () => {
  assert.equal(drivePath("G:\\我的雲端硬碟\\AI\\備份\\"), "AI/備份");
  assert.equal(drivePath("G:\\My Drive\\AI\\備份"), "AI/備份");
  assert.equal(prefixUnder("AI/備份", "AI/備份"), "");
  assert.equal(prefixUnder("AI/備份/影片", "G:\\My Drive\\AI\\備份"), "影片");
  assert.equal(prefixUnder("AI/備份二", "AI/備份"), null);
  assert.equal(prefixUnder("AI/備份", ""), null);
});

test("planFiles: the whole upload package, descriptions renamed, and the full tier's media; never segments, build or frames", () => {
  const box = sandbox();
  const dir = video(box.work, "ou-ep-1", {
    "upload/description.en.txt": "en",
    "upload/thumbnails/en.jpg": "jpg",
    "upload/thumbnail-b.jpg": "jpg",
    "upload/dubs/en.m4a": "dub",
    "clips/s1.mp4": "clip",
    "clips/manifest.json": "{}",
    "keyframes/s1.png": "png",
    "characters/a/sheet.png": "png",
    "recordings/manifest.json": "{}",
    "recordings/zh-TW.wav": "wav",
    "recut/cut/final.log": "s01 0.00 +2.00s s01-t1.mp4",
    "build/seg.mp4": "never",
    "timeline.json": "{}",
    "narration.wav": "wav",
    "audio/k1.wav": "take",
    "dubs/en/audio/k1.wav": "en take",
    "dubs/en/narration.wav": "never",
    "i18n/en.json": "{}",
    "approvals.json": "{}",
    "auto.json": JSON.stringify({ slug: "ou-ep-1", status: "done", youtube_video_id: "dQw4w9WgXcQ" }),
    "review/preview-0123456789abcdef.mp4": "never",
  });
  const basic = planFiles(dir, "basic").map((item) => item.path);
  assert.deepEqual(basic, [
    "captions/zh-TW.srt", "descriptions/en.txt", "descriptions/zh-TW.txt", "dubs/en.m4a", "final.mp4", "metadata.json",
    "thumbnail-b.jpg", "thumbnail.jpg", "thumbnails/en.jpg",
  ]);
  const full = planFiles(dir, "full").map((item) => item.path);
  assert.deepEqual(full.filter((item) => !basic.includes(item)), [
    "approvals.json", "audio/k1.wav", "characters/a/sheet.png", "clips/manifest.json", "clips/s1.mp4", "dub-lines/en/k1.wav", "i18n/en.json", "keyframes/s1.png", "narration.wav", "recordings/manifest.json", "recordings/zh-TW.wav", "recut/cut/final.log", "timeline.json",
  ]);
  // 2026-11-03: the host clears a video whole once Drive holds it, so the line takes, the
  // worksheets and the approvals go to Drive; what can be made again from them does not.
  assert.ok(!full.some((item) => /^(segments|build|frames|review|media)\//.test(item) || item === "auto.json" || item.endsWith("/narration.wav")));
});

test("planFiles: the full tier keeps each chosen language's unpackaged dub track, captions and thumbnail, never an unchosen one", () => {
  const box = sandbox();
  const languages = { locales: { en: { metadata: true, captions: true, dub: true }, ja: { metadata: true, captions: true, dub: true }, ko: { metadata: true, captions: false, dub: false } } };
  const dir = video(box.work, "story-a4", {
    "languages.json": JSON.stringify(languages),
    "upload/dubs/en.m4a": "packaged",
    "upload/thumbnails/en.jpg": "jpg",
    "upload/captions/en.srt": "packaged",
    "captions/en.srt": "packaged",
    "captions/ja.srt": "not approved yet",
    "captions/ko.srt": "not chosen",
    "captions/manifest.json": "{}",
    "dubs/en.m4a": "packaged",
    "dubs/ja.m4a": "given up",
    "dubs/ko.m4a": "not chosen",
    "dubs/ja/audio/l1.wav": "line take",
    "thumbnails/en.jpg": "jpg",
    "thumbnails/ja.jpg": "jpg",
    "thumbnails/ko.jpg": "jpg",
    "thumbnails/th.jpg": "not chosen",
  });
  const basic = planFiles(dir, "basic").map((item) => item.path);
  assert.ok(!basic.some((item) => item.includes("未進上傳包/") || item === "thumbnails/ja.jpg"), "the basic tier is the package alone");
  const full = planFiles(dir, "full");
  assert.deepEqual(full.map((item) => item.path).filter((item) => !basic.includes(item)), ["captions/未進上傳包/ja.srt", "dub-lines/ja/l1.wav", "dubs/未進上傳包/ja.m4a", "languages.json", "thumbnails/ja.jpg", "thumbnails/ko.jpg"]);
  assert.equal(full.find((item) => item.path === "thumbnails/en.jpg").source, path.join(dir, "upload", "thumbnails", "en.jpg"), "the package's own copy wins");
  assert.deepEqual(contentsOf(full.map((item) => item.path)).dubs, ["en"], "an unpackaged track is not counted as a packaged dub");
  assert.deepEqual(contentsOf(full.map((item) => item.path)).captions, ["en", "zh-TW"], "nor an unpackaged caption file as packaged captions");

  rmSync(path.join(dir, "languages.json"));
  const unchosen = planFiles(dir, "full").map((item) => item.path);
  assert.ok(unchosen.includes("dubs/未進上傳包/ko.m4a") && unchosen.includes("captions/未進上傳包/ko.srt"), "without a choice every track and caption file is kept");
});

test("contentsOf: what the site counts, a Short's caption beside its cut, and the parts skipped with a reason", () => {
  const contents = contentsOf(
    ["final.mp4", "metadata.json", "thumbnail.jpg", "descriptions/en.txt", "captions/en.srt", "dubs/en.m4a", "zh-TW.srt", "clips/manifest.json", "clips/a.mp4"],
    { skipped_caption_locales: { ja: "12 lines missing" }, skipped_dub_locales: { ja: "dub given up" } },
  );
  assert.deepEqual(contents, {
    final: true, metadata: true, thumbnail: true, descriptions: ["en"], captions: ["en", "zh-TW"], dubs: ["en"],
    skipped: { descriptions: [], captions: ["ja"], dubs: ["ja"] }, clips: 1, keyframes: 0,
  });
});

test("a round copies the package into the series folder, checks it, uploads backup.json last and reports done", async () => {
  const box = sandbox();
  const dir = video(box.work, "curio-h01");
  const site = fakeSite({ videos: [target("curio-h01")] });
  const rclone = fakeRclone(box.drive);
  const { lines, gate } = await backupRound(ctxFor(box), { client: site.client, rclone: rclone.run });
  const episode = path.join(box.drive, "奇聞檔案局", "curio-h01");
  assert.deepEqual(listing(episode), ["backup.json", "captions/zh-TW.srt", "descriptions/zh-TW.txt", "final.mp4", "metadata.json", "thumbnail.jpg"]);
  assert.deepEqual(rclone.calls.map(([command]) => command), ["about", "copy", "check", "copyto"], "backup.json only after the check");
  const copy = rclone.calls.find(([command]) => command === "copy");
  assert.ok(copy.includes("--checksum") && copy.includes(`videobackup:奇聞檔案局/curio-h01/_舊版/20261020T030000Z`));
  assert.ok(!rclone.calls.some(([command]) => command === "sync" || command === "delete" || command === "purge"), "never deletes in Drive");
  const [queued, done] = site.reports;
  assert.equal(queued.state, "pending");
  assert.equal(done.state, "done");
  assert.equal(done.files, 5);
  assert.match(done.files_hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(done.contents.captions, ["zh-TW"]);
  const manifest = JSON.parse(readFileSync(path.join(episode, MANIFEST_FILE), "utf8"));
  assert.equal(manifest.files_hash, done.files_hash);
  assert.equal(stateOf(dir).site_state, "done");
  assert.deepEqual(gate.verdicts.get("curio-h01"), { ok: true, why: "in Drive" });
  assert.ok(!existsSync(path.join(box.work, "_backup-stage", "curio-h01")), "the staging folder goes");
  assert.match(lines.at(-1), /curio-h01: 5 files/);
});

test("a flat drama backup moves in Drive into its series folder before anything is copied, and the site learns the new folder", async () => {
  const box = sandbox();
  video(box.work, "zhong-tian-qu-qi-e031");
  const old = "drama/zhong-tian-qu-qi-e031";
  const now = "drama/zhong-tian-qu-qi/zhong-tian-qu-qi-e031";
  const first = fakeSite({ videos: [target("zhong-tian-qu-qi-e031", { folder: old, shared_folder: "drama/_共用", category: "drama", series_key: "drama" })] });
  await backupRound(ctxFor(box), { client: first.client, rclone: fakeRclone(box.drive).run });
  assert.ok(listing(path.join(box.drive, ...old.split("/"))).includes("final.mp4"));

  const moving = fakeSite({ videos: [target("zhong-tian-qu-qi-e031", { folder: now, moved_from: old, shared_folder: "drama/zhong-tian-qu-qi/_共用", category: "drama", series_key: "zhong-tian-qu-qi" })] });
  const rclone = fakeRclone(box.drive);
  const { lines } = await backupRound(ctxFor(box, { now: later(5) }), { client: moving.client, rclone: rclone.run });
  assert.deepEqual(rclone.calls.slice(0, 2).map(([command]) => command), ["lsf", "moveto"], "the move comes first");
  assert.deepEqual(rclone.calls[1].slice(1), [`videobackup:${old}`, `videobackup:${now}`]);
  assert.ok(!existsSync(path.join(box.drive, ...old.split("/"))), "nothing is left under the old folder");
  assert.ok(listing(path.join(box.drive, ...now.split("/"))).includes("final.mp4"));
  assert.equal(moving.reports[0].state, "pending");
  assert.equal(moving.reports[0].folder, now);
  assert.ok(lines.some((line) => line.includes(`moved ${old} to ${now}`)));

  // Nothing in Drive under the old name (never backed up there): filed under the new one all the same.
  const fresh = sandbox();
  video(fresh.work, "zhong-tian-qu-qi-e040");
  const elsewhere = fakeSite({ videos: [target("zhong-tian-qu-qi-e040", { folder: "drama/zhong-tian-qu-qi/zhong-tian-qu-qi-e040", moved_from: "drama/zhong-tian-qu-qi-e040" })] });
  await backupRound(ctxFor(fresh), { client: elsewhere.client, rclone: fakeRclone(fresh.drive).run });
  assert.ok(listing(path.join(fresh.drive, "drama", "zhong-tian-qu-qi", "zhong-tian-qu-qi-e040")).includes("final.mp4"));

  // A move that fails for another reason holds the video back: no second, full upload under the new name.
  const stuck = sandbox();
  video(stuck.work, "zhong-tian-qu-qi-e032");
  const held = fakeSite({ videos: [target("zhong-tian-qu-qi-e032", { folder: "drama/zhong-tian-qu-qi/zhong-tian-qu-qi-e032", moved_from: "drama/zhong-tian-qu-qi-e032" })] });
  const failing = fakeRclone(stuck.drive, { fail: { moveto: "rate limited" } });
  const { gate } = await backupRound(ctxFor(stuck), { client: held.client, rclone: failing.run });
  assert.deepEqual(failing.calls.map(([command]) => command), ["lsf", "moveto"]);
  assert.equal(gate.verdicts.get("zhong-tian-qu-qi-e032").ok, false);
});

test("a move into an episode folder another version already holds overwrites nothing there", async () => {
  const box = sandbox();
  const episode = path.join(box.drive, "AI劇", "奇聞檔案局", "H01");
  put(path.join(episode, "_舊版", "curio-h01"), "final.mp4", "v1 final");
  put(episode, "notes.txt", "the episode's own");
  put(episode, "final.mp4", "a stray older final");
  const legacy = path.join(box.drive, "奇聞檔案局", "curio-h01-v2");
  put(legacy, "final.mp4", "v2 final");
  put(legacy, "notes.txt", "the episode's own");
  put(path.join(legacy, "_舊版", "20261101T000000Z"), "final.mp4", "v2 before a fix");
  video(box.work, "curio-h01-v2");
  const site = fakeSite({ videos: [target("curio-h01-v2", { folder: "AI劇/奇聞檔案局/H01", moved_from: "奇聞檔案局/curio-h01-v2", shared_folder: "AI劇/奇聞檔案局/_共用" })] });
  const rclone = fakeRclone(box.drive);
  await backupRound(ctxFor(box), { client: site.client, rclone: rclone.run });
  assert.deepEqual(rclone.calls.slice(0, 3).map(([command]) => command), ["lsf", "move", "move"]);
  assert.ok(!existsSync(legacy), "the old folder is emptied and goes");
  assert.equal(readFileSync(path.join(episode, "_舊版", "curio-h01", "final.mp4"), "utf8"), "v1 final");
  assert.equal(readFileSync(path.join(episode, "_舊版", "20261101T000000Z", "final.mp4"), "utf8"), "v2 before a fix");
  const displaced = listing(path.join(episode, "_舊版")).filter((name) => /^\d{8}T\d{6}Z-搬移\//.test(name));
  assert.deepEqual(displaced.map((name) => name.split("/")[1]), ["final.mp4"], "the stray final went to _舊版/<時間>-搬移/");
  assert.equal(readFileSync(path.join(episode, "_舊版", displaced[0]), "utf8"), "a stray older final");
  assert.equal(site.reports[0].folder, "AI劇/奇聞檔案局/H01");
});

test("a work directory made by hand, with no auto.json, is backed up from its upload package; an empty one is not", async () => {
  const box = sandbox();
  const dir = video(box.work, "free-vs-paid-ai-plans-2026");
  rmSync(path.join(dir, "auto.json"));
  put(path.join(box.work, "not-a-video"), "notes.txt");
  const site = fakeSite({ videos: [target("free-vs-paid-ai-plans-2026"), target("not-a-video")] });
  const { gate } = await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.ok(listing(path.join(box.drive, "奇聞檔案局", "free-vs-paid-ai-plans-2026")).includes("final.mp4"));
  assert.deepEqual(gate.verdicts.get("free-vs-paid-ai-plans-2026"), { ok: true, why: "in Drive" });
  assert.ok(!gate.verdicts.has("not-a-video") && !existsSync(path.join(box.work, "not-a-video", STATE_FILE)));
});

test("the worker's own Short is backed up from the build its lab.json names under _shorts", async () => {
  const box = sandbox();
  const home = path.join(box.work, "_shorts", "lab-short-7");
  const old = path.join(home, "build-1-1000");
  const current = path.join(home, "build-2-2000");
  put(old, "upload/final.mp4", "an older cut");
  for (const [name, content] of Object.entries({ "upload/final.mp4": "cut", "upload/zh-TW.srt": "字幕", "upload/cover.png": "png", "upload/titles.json": "{}", "frames/f.png": "never" })) put(current, name, content);
  put(home, "lab.json", JSON.stringify({ slug: "lab-short-7", build: current }));
  // A lab.json naming a folder outside its own, or a build without a cut, finds nothing.
  put(path.join(box.work, "_shorts", "lab-short-8"), "lab.json", JSON.stringify({ build: box.work }));
  put(path.join(box.work, "_shorts", "lab-short-9"), "lab.json", JSON.stringify({ build: "build-0" }));
  put(path.join(box.work, "_shorts", "lab-short-9", "build-0"), "notes.txt");
  assert.equal(videoDir(box.work, "lab-short-7"), current);
  assert.equal(videoDir(box.work, "lab-short-8"), path.join(box.work, "lab-short-8"));
  assert.equal(videoDir(box.work, "lab-short-9"), path.join(box.work, "lab-short-9"));
  const short = (slug) => target(slug, { folder: `Shorts/lab/${slug}`, expected: { required: ["final.mp4"], descriptions: [], captions: [], dubs: [] } });
  const site = fakeSite({ videos: [short("lab-short-7"), short("lab-short-8"), short("lab-short-9")] });
  const { gate } = await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  const episode = path.join(box.drive, "Shorts", "lab", "lab-short-7");
  assert.deepEqual(listing(episode), ["backup.json", "cover.png", "final.mp4", "titles.json", "zh-TW.srt"]);
  assert.equal(readFileSync(path.join(episode, "final.mp4"), "utf8"), "cut", "the build lab.json names, not an older one");
  assert.deepEqual(gate.verdicts.get("lab-short-7"), { ok: true, why: "in Drive" });
  assert.equal(stateOf(current).site_state, "done", "the record is kept with the build");
  assert.ok(!gate.verdicts.has("lab-short-8") && !gate.verdicts.has("lab-short-9"));
  assert.ok(!existsSync(path.join(box.work, "lab-short-7")), "no folder is made under the work base for it");
});

test("a file added after the backup queues it again, copies only that, and keeps the overwritten version", async () => {
  const box = sandbox();
  const dir = video(box.work, "curio-h02");
  const site = fakeSite({ videos: [target("curio-h02")] });
  await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  put(dir, "upload/dubs/en.m4a", "dub");
  put(dir, "upload/description.zh-TW.txt", "說明，改過");
  const quiet = await backupRound(ctxFor(box, { env: { VIDEO_BACKUP_PER_ROUND: "0" } }), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.equal(quiet.gate.verdicts.get("curio-h02").ok, false, "the tidy waits while new files are not in Drive");
  assert.equal(stateOf(dir).state, "pending");
  const again = await backupRound(ctxFor(box, { now: later(10) }), { client: site.client, rclone: fakeRclone(box.drive).run });
  const episode = path.join(box.drive, "奇聞檔案局", "curio-h02");
  assert.ok(listing(episode).includes("dubs/en.m4a"));
  assert.equal(readFileSync(path.join(episode, "descriptions", "zh-TW.txt"), "utf8"), "說明，改過");
  assert.equal(readFileSync(path.join(episode, "_舊版", "20261020T031000Z", "descriptions", "zh-TW.txt"), "utf8"), "說明");
  assert.ok(again.gate.verdicts.get("curio-h02").ok);
  assert.deepEqual(site.reports.at(-1).contents.dubs, ["en"]);
});

test("a video ready to upload is backed up before YouTube; a revision is copied over it only once it is ready again", async () => {
  const box = sandbox();
  const dir = video(box.work, "curio-h13");
  const ready = target("curio-h13", { youtube_video_id: null });
  const site = fakeSite({ videos: [ready] });
  await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  const episode = path.join(box.drive, "奇聞檔案局", "curio-h13");
  const manifest = () => JSON.parse(readFileSync(path.join(episode, MANIFEST_FILE), "utf8"));
  assert.equal(manifest().youtube_video_id, null);
  assert.equal(stateOf(dir).site_state, "done");
  // A renewed cut: the site drops the video from its list until the owner confirms it again.
  put(dir, "upload/final.mp4", "a new cut");
  site.client.config = ((config) => async () => ({ ...(await config()), videos: [] }))(site.client.config);
  const revising = fakeRclone(box.drive);
  await backupRound(ctxFor(box, { now: later(5) }), { client: site.client, rclone: revising.run });
  assert.deepEqual(revising.calls, [], "nothing is copied mid-revision");
  const again = fakeSite({ videos: [ready] });
  await backupRound(ctxFor(box, { now: later(10) }), { client: again.client, rclone: fakeRclone(box.drive).run });
  assert.equal(readFileSync(path.join(episode, "final.mp4"), "utf8"), "a new cut");
  assert.notEqual(readFileSync(path.join(episode, "_舊版", "20261020T031000Z", "final.mp4"), "utf8"), "a new cut");
  // Uploaded: nothing new to copy, but backup.json is sent again with the YouTube id.
  const uploaded = fakeSite({ videos: [target("curio-h13")] });
  await backupRound(ctxFor(box, { now: later(15) }), { client: uploaded.client, rclone: fakeRclone(box.drive).run });
  assert.equal(manifest().youtube_video_id, "dQw4w9WgXcQ");
  assert.equal(uploaded.reports.at(-1).state, "done");
});

test("nothing changed: a done video is not copied again", async () => {
  const box = sandbox();
  video(box.work, "curio-h03");
  const site = fakeSite({ videos: [target("curio-h03")] });
  await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  const rclone = fakeRclone(box.drive);
  const { gate } = await backupRound(ctxFor(box, { now: later(5) }), { client: site.client, rclone: rclone.run });
  assert.deepEqual(rclone.calls, []);
  assert.ok(gate.verdicts.get("curio-h03").ok);
});

test("a check that finds Drive's copy different never reports done; three in a row is failed, tried again in six hours", async () => {
  const box = sandbox();
  const dir = video(box.work, "curio-h04");
  const site = fakeSite({ videos: [target("curio-h04")] });
  for (const minutes of [0, 5, 10]) {
    const { gate } = await backupRound(ctxFor(box, { now: later(minutes) }), { client: site.client, rclone: fakeRclone(box.drive, { corrupt: true }).run });
    assert.equal(gate.verdicts.get("curio-h04").ok, false);
  }
  assert.equal(stateOf(dir).state, "failed");
  assert.equal(stateOf(dir).attempts, 3);
  assert.match(stateOf(dir).error, /^rclone check: .*differences found/);
  assert.ok(!site.reports.some((report) => report.state === "done"));
  assert.ok(!existsSync(path.join(box.drive, "奇聞檔案局", "curio-h04", MANIFEST_FILE)), "no backup.json for a backup that did not check");
  const soon = fakeRclone(box.drive);
  await backupRound(ctxFor(box, { now: later(60) }), { client: site.client, rclone: soon.run });
  assert.deepEqual(soon.calls, [], "a failed video waits six hours");
  await backupRound(ctxFor(box, { now: later(10 + 6 * 60) }), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.equal(stateOf(dir).state, "done");
});

test("not enough space: nothing is copied, the video waits and the site hears the free space", async () => {
  const box = sandbox();
  const dir = video(box.work, "curio-h05");
  const site = fakeSite({ videos: [target("curio-h05")] });
  const rclone = fakeRclone(box.drive, { free: 1024 ** 3 });
  const { gate } = await backupRound(ctxFor(box), { client: site.client, rclone: rclone.run });
  assert.deepEqual(rclone.calls.map(([command]) => command), ["about"]);
  assert.equal(stateOf(dir).state, "blocked_quota");
  assert.equal(site.reports.at(-1).free_bytes, 1024 ** 3);
  assert.match(gate.verdicts.get("curio-h05").why, /Drive space/);
});

test("the site answers partial: the tidy keeps the files and says what is missing", async () => {
  const box = sandbox();
  video(box.work, "curio-h06");
  const site = fakeSite({ videos: [target("curio-h06")], answer: () => "partial" });
  const { gate, lines } = await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.deepEqual(gate.verdicts.get("curio-h06"), { ok: false, why: "backup partial: missing dubs/en" });
  assert.match(lines.at(-1), /the site reads it partial, missing dubs\/en; the tidy keeps its files/);
});

test("a done the site did not hear is sent again; until then the tidy waits", async () => {
  const box = sandbox();
  const dir = video(box.work, "curio-h07");
  const site = fakeSite({ videos: [target("curio-h07")] });
  const report = site.client.report;
  site.client.report = async (slug, body) => {
    if (body.state === "done") throw new Error("connect ECONNREFUSED");
    return report(slug, body);
  };
  const first = await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.equal(first.gate.verdicts.get("curio-h07").ok, false);
  assert.equal(stateOf(dir).state, "done");
  site.client.report = report;
  const rclone = fakeRclone(box.drive);
  const second = await backupRound(ctxFor(box, { now: later(5) }), { client: site.client, rclone: rclone.run });
  assert.deepEqual(rclone.calls, [], "only the report is sent again");
  assert.ok(second.gate.verdicts.get("curio-h07").ok);
});

test("a video tidied before backups existed: what is left is copied, and the site decides it is partial", async () => {
  const box = sandbox();
  video(box.work, "old-video", { "upload/final.mp4": null });
  const site = fakeSite({ videos: [target("old-video")], answer: (_slug, body) => (body.contents.final ? "done" : "partial") });
  await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  const done = site.reports.find((report) => report.state === "done");
  assert.equal(done.contents.final, false);
  assert.ok(listing(path.join(box.drive, "奇聞檔案局", "old-video")).includes("metadata.json"));
});

test("a round copies at most VIDEO_BACKUP_PER_ROUND videos, oldest first, and holds the rest", async () => {
  const box = sandbox();
  for (const slug of ["a-one", "b-two", "c-three"]) video(box.work, slug);
  const site = fakeSite({ videos: ["a-one", "b-two", "c-three"].map((slug) => target(slug, { folder: `其他/${slug}` })) });
  const { gate } = await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.deepEqual([...gate.verdicts].map(([slug, verdict]) => [slug, verdict.ok]), [["a-one", true], ["b-two", true], ["c-three", false]]);
});

test("the full tier copies the media and the series' shared character sheets once", async () => {
  const box = sandbox();
  video(box.work, "ou-ep-1", { "clips/s1.mp4": "clip", "keyframes/s1.png": "png" });
  put(path.join(box.work, "_series", "ou-de-jianghu"), "characters/hero/sheet.png", "sheet");
  const site = fakeSite({ videos: [target("ou-ep-1", { tier: "full", series_slug: "ou-de-jianghu", folder: "偶的江湖/001-ou-ep-1", shared_folder: "偶的江湖/_共用" })] });
  await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.ok(listing(path.join(box.drive, "偶的江湖", "001-ou-ep-1")).includes("clips/s1.mp4"));
  assert.deepEqual(listing(path.join(box.drive, "偶的江湖", "_共用")), ["characters/hero/sheet.png"]);
  assert.equal(site.reports.at(-1).contents.clips, 1);
});

test("a series set to off is never copied, and the host keeps its files (owner, 2026-11-03)", async () => {
  const box = sandbox();
  video(box.work, "curio-off");
  const site = fakeSite({ videos: [target("curio-off", { tier: "off" })] });
  const rclone = fakeRclone(box.drive);
  const { gate } = await backupRound(ctxFor(box), { client: site.client, rclone: rclone.run });
  assert.deepEqual(rclone.calls, []);
  assert.deepEqual(gate.verdicts.get("curio-off"), { ok: false, why: "its series is set not to be backed up, so the host keeps it" });
});

test("off, an older site and a STOP file: nothing copied; an older site leaves the tidy as before, off holds it (2026-11-03)", async () => {
  const box = sandbox();
  video(box.work, "curio-h08");
  const off = await backupRound(ctxFor(box), { client: fakeSite({ enabled: false, videos: [target("curio-h08")] }).client, rclone: fakeRclone(box.drive).run });
  assert.deepEqual(off.gate, { enabled: false });
  const older = { config: async () => Promise.reject(Object.assign(new (await import("./backup.mjs")).BackupError("not found", { status: 404, code: "not_found" }))) };
  assert.deepEqual((await backupRound(ctxFor(box), { client: older })).gate, { enabled: false, legacy: true });
  const down = { config: async () => Promise.reject(new Error("connect ECONNREFUSED")) };
  assert.ok((await backupRound(ctxFor(box), { client: down })).gate.unknown, "a site that cannot answer holds the tidy");
  put(box.work, "STOP", "");
  assert.ok((await backupRound(ctxFor(box), { client: down })).gate.unknown);
  assert.equal(listing(box.drive).length, 0);
});

test("a host without the rclone file says so to the site, and backups that are on hold the tidy", async () => {
  const box = sandbox();
  video(box.work, "curio-h09");
  const site = fakeSite({ videos: [target("curio-h09")] });
  const { gate, lines } = await backupRound(ctxFor(box, { env: { VIDEO_BACKUP_RCLONE_CONFIG: path.join(box.box, "missing.conf") } }), { client: site.client });
  assert.equal(site.locks[0].lock_path, null);
  assert.match(site.locks[0].problem, /rclone/);
  assert.ok(gate.unknown);
  assert.match(lines.at(-1), /not copying/);
});

test("the owner's test: a probe file written and deleted in the configured folder, with the free space", async () => {
  const box = sandbox();
  const site = fakeSite({ test: { id: "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b", requested_at: NOW.toISOString() } });
  const rclone = fakeRclone(box.drive);
  await backupRound(ctxFor(box, { env: { VIDEO_BACKUP_LOCK_PATH: "G:\\我的雲端硬碟\\AI\\備份" } }), { client: site.client, rclone: rclone.run });
  const [answer] = site.answers;
  assert.equal(answer.ok, true);
  assert.match(answer.message, /AI\/備份/);
  assert.equal(answer.free_bytes, 100 * 1024 ** 3);
  assert.deepEqual(rclone.calls.map(([command]) => command).slice(0, 2), ["copyto", "deletefile"]);
  assert.equal(listing(box.drive).length, 0, "the probe file is gone");
  assert.deepEqual(site.locks, [], "the lock the site already has is not sent again");
});

test("verdictOf: only a done the site confirmed lets the tidy clear", () => {
  assert.equal(verdictOf({ state: "done", site_state: "done" }).ok, true);
  for (const state of [{ state: "done" }, { state: "done", site_state: "partial" }, { state: "pending" }, { state: "failed", error: "x" }, { state: "blocked_quota" }, null]) {
    assert.equal(verdictOf(state).ok, false, JSON.stringify(state));
  }
});

test("the tidy keeps a video on YouTube that Drive does not have, and clears it once Drive does", () => {
  const box = sandbox();
  const dir = video(box.work, "on-youtube");
  put(dir, "final.mp4", "big");
  put(dir, "approvals.json", JSON.stringify({ approvals: [{ gate: "publish", approved_at: "2026-10-01T00:00:00Z" }] }));
  const site = [{ slug: "on-youtube", youtube_video_id: "dQw4w9WgXcQ", publish_approved_at: "2026-10-01T00:00:00Z", youtube_publish_at: null, locales: {}, locales_decided_at: "2026-10-01T00:00:00Z", languages: {}, pending: 0 }];
  const repos = [path.join(box.box, "repo")];
  const round = (backup) => tidyRound({ base: box.work, repos, site, backup, now: NOW, days: 7, dryRun: true });
  const held = round({ enabled: true, verdicts: new Map([["on-youtube", { ok: false, why: "backup pending" }]]) });
  assert.deepEqual(held.held, [{ slug: "on-youtube", why: "not in Google Drive yet: backup pending" }]);
  assert.equal(held.cleared, null);
  assert.match(round({ unknown: "the site did not answer" }).held[0].why, /unknown/);
  assert.match(round({ enabled: true, verdicts: new Map() }).held[0].why, /no entry/);
  assert.equal(round({ enabled: true, verdicts: new Map([["on-youtube", { ok: true, why: "in Drive" }]]) }).cleared.slug, "on-youtube");
  // Owner, 2026-11-03: nothing leaves the host before Drive holds it.
  assert.match(round({ enabled: false }).held[0].why, /backups are off/);
  assert.equal(round(undefined).cleared.slug, "on-youtube", "a round without a backup gate: the old seven-day rule");
});

test("on YouTube, in Drive and every chosen language uploaded or skipped: the folder goes whole at once, its records stay", () => {
  const box = sandbox();
  const dir = video(box.work, "curio-b01", { "keyframes/k.png": "png", "i18n/en.json": "{}", "languages.json": "{}", "dubs/en/audio/l1.wav": "wav", "dubs/en.m4a": "dub" });
  put(dir, "backup-state.json", "{}");
  put(dir, "backup.json", "{}");
  // Approved yesterday: no seven days to wait.
  const approved = new Date(NOW.getTime() - 86_400_000).toISOString();
  const row = (languages) => [{ slug: "curio-b01", youtube_video_id: "dQw4w9WgXcQ", publish_approved_at: approved, youtube_publish_at: null, locales: { en: { metadata: true, captions: true, dub: true } }, locales_decided_at: approved, languages, pending: 0 }];
  const inDrive = { enabled: true, verdicts: new Map([["curio-b01", { ok: true, why: "in Drive" }]]) };
  const repos = [path.join(box.box, "repo")];
  const round = (languages, dryRun = true) => tidyRound({ base: box.work, repos, site: row(languages), backup: inDrive, now: NOW, days: 7, dryRun });
  // A dub approved but not yet put up in Studio still needs its file; titles and captions the
  // site sends to YouTube itself once their batch is approved.
  const ready = { en: { metadata: { state: "ready" }, captions: { state: "ready" }, dub: { state: "ready" } } };
  assert.deepEqual(round(ready).held, [{ slug: "curio-b01", why: "en dub not uploaded or skipped yet" }]);
  const uploaded = { en: { metadata: { state: "ready" }, captions: { state: "skipped" }, dub: { state: "uploaded" } } };
  const done = round(uploaded, false);
  assert.equal(done.cleared.slug, "curio-b01");
  assert.match(clearedLine(done.cleared), /on YouTube and in Google Drive/);
  assert.deepEqual(listing(dir), ["auto.json", "backup-state.json", "backup.json"]);
  const state = JSON.parse(readFileSync(path.join(dir, "auto.json"), "utf8"));
  assert.equal(state.tidied.purged, true);
  assert.ok(state.tidied_at);
  assert.equal(round(uploaded).cleared, null, "tidied once");
});

test("a folder made by hand or fetched from the review store is purged the same way, and records it beside its package record", () => {
  const box = sandbox();
  const dir = video(box.work, "curio-b02", { "keyframes/k.png": "png", "narration.wav": "wav" });
  rmSync(path.join(dir, "auto.json"));
  put(dir, "review-package.json", JSON.stringify({ complete: true }));
  put(dir, "backup-state.json", "{}");
  put(dir, "backup.json", "{}");
  const site = [{ slug: "curio-b02", youtube_video_id: "dQw4w9WgXcQ", publish_approved_at: NOW.toISOString(), youtube_publish_at: null, locales: {}, locales_decided_at: NOW.toISOString(), languages: {}, pending: 0 }];
  const repos = [path.join(box.box, "repo")];
  const inDrive = { enabled: true, verdicts: new Map([["curio-b02", { ok: true, why: "in Drive" }]]) };
  assert.equal(tidyRound({ base: box.work, repos, site, now: NOW, days: 7, dryRun: true }).cleared, null, "without a backup gate a hand-made folder is never cleared");
  assert.equal(tidyRound({ base: box.work, repos, site: [{ ...site[0], youtube_video_id: null }], backup: inDrive, now: NOW, days: 7, dryRun: true }).cleared, null, "not on YouTube yet");
  const done = tidyRound({ base: box.work, repos, site, backup: inDrive, now: NOW, days: 7 });
  assert.equal(done.cleared.slug, "curio-b02");
  assert.deepEqual(listing(dir), ["backup-state.json", "backup.json", "review-package.json", "tidied.json"]);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "tidied.json"), "utf8")).tidied.purged, true);
  assert.equal(tidyRound({ base: box.work, repos, site, backup: inDrive, now: NOW, days: 7, dryRun: true }).cleared, null, "tidied once");
});

test("a video the owner deleted on /admin/videos leaves the host whole, its worker Short too, on any backup state", async () => {
  const box = sandbox();
  const dir = video(box.work, "curio-gone", { "keyframes/k.png": "png" });
  const short = path.join(box.work, "_shorts", "curio-gone");
  put(short, "build-1/upload/final.mp4", "short");
  video(box.work, "curio-kept");
  // A link named like a deleted video is never followed.
  const outside = path.join(box.box, "outside");
  put(outside, "keep.txt", "keep");
  const { symlinkSync } = await import("node:fs");
  symlinkSync(outside, path.join(box.work, "curio-link"));
  const site = fakeSite({ enabled: false, videos: [] });
  site.client.config = async () => ({ enabled: false, path: "AI/備份", lock_path: null, remote_prefix: null, problem: "備份尚未開啟", test: null, videos: [], deleted: ["curio-gone", "curio-link", "../etc", "never-here"] });
  const { gate } = await backupRound(ctxFor(box), { client: site.client, rclone: fakeRclone(box.drive).run });
  assert.deepEqual(gate, { enabled: false, deleted: ["curio-gone", "curio-link", "never-here"] }, "a slug the site's pattern refuses is dropped");
  const repos = [path.join(box.box, "repo")];
  const dry = tidyRound({ base: box.work, repos, site: [], backup: gate, now: NOW, days: 7, dryRun: true });
  assert.ok(existsSync(dir) && existsSync(short), "a dry run removes nothing");
  assert.equal(dry.deleted.length, 3);
  const round = tidyRound({ base: box.work, repos, site: [], backup: gate, now: NOW, days: 7 });
  assert.ok(!existsSync(dir) && !existsSync(short));
  assert.ok(existsSync(path.join(box.work, "curio-kept")) && existsSync(path.join(outside, "keep.txt")));
  const lines = roundLines(round);
  assert.ok(lines.some((line) => /^tidy: curio-gone was deleted on \/admin\/videos: removed curio-gone\/ whole/.test(line)));
  assert.ok(lines.some((line) => /^tidy: curio-gone was deleted on \/admin\/videos: removed _shorts\/curio-gone\/ whole/.test(line)));
  assert.ok(lines.some((line) => /curio-link\/ is kept: .* not a real folder/.test(line)));
  assert.deepEqual(tidyRound({ base: box.work, repos, site: [], backup: gate, now: NOW, days: 7 }).deleted.map((outcome) => outcome.slug), ["curio-link"], "nothing is left of it the next round");
});

test("a backed-up video the site has no Drive ids for gets its folder's and final cut's, even once the host cleared it", async () => {
  const box = sandbox();
  // Backed up earlier and cleared from the host since: only Drive holds it.
  const episode = path.join(box.drive, "奇聞檔案局", "curio-h01");
  mkdirSync(episode, { recursive: true });
  writeFileSync(path.join(episode, "final.mp4"), "cut");
  const noCut = path.join(box.drive, "奇聞檔案局", "curio-h02");
  mkdirSync(noCut, { recursive: true });
  const asked = { needs_drive_ids: true, backup: { state: "done" } };
  const site = fakeSite({ videos: [
    target("curio-h01", asked), target("curio-h02", asked), target("curio-gone", asked),
    target("curio-known", { backup: { state: "done" } }), target("Bad_Slug", asked),
  ] });
  const rclone = fakeRclone(box.drive);
  const { lines } = await backupRound(ctxFor(box), { client: site.client, rclone: rclone.run });
  assert.deepEqual(site.drive.map((each) => [each.slug, each.folder, Boolean(each.folder_id), Boolean(each.final_file_id)]), [
    ["curio-h01", "奇聞檔案局/curio-h01", true, true],
    ["curio-h02", "奇聞檔案局/curio-h02", true, false],
  ]);
  assert.match(site.drive[0].folder_id, /^[A-Za-z0-9_-]{10,200}$/);
  assert.notEqual(site.drive[0].folder_id, site.drive[0].final_file_id);
  assert.ok(lines.some((line) => /curio-gone: the id of its Drive folder could not be read/.test(line)));
  const looked = rclone.calls.filter(([command]) => command === "lsjson");
  assert.ok(looked.every((args) => ["--stat", "--dirs-only"].includes(args[1])), "a lookup only reads");
  assert.ok(looked.some((args) => args[1] === "--dirs-only" && args.at(-1).endsWith(":奇聞檔案局")), "a folder's id comes from its parent's listing");
  assert.ok(!looked.some((args) => args.at(-1).includes("curio-known")), "a video the site has ids for is not read");

  // A round reads at most DRIVE_LOOKUPS_PER_ROUND.
  const many = fakeSite({ videos: Array.from({ length: DRIVE_LOOKUPS_PER_ROUND + 5 }, (_, i) => target(`curio-m${i}`, asked)) });
  for (let i = 0; i < DRIVE_LOOKUPS_PER_ROUND + 5; i += 1) mkdirSync(path.join(box.drive, "奇聞檔案局", `curio-m${i}`), { recursive: true });
  await backupRound(ctxFor(box), { client: many.client, rclone: fakeRclone(box.drive).run });
  assert.equal(many.drive.length, DRIVE_LOOKUPS_PER_ROUND);
});

test("a video vdrive push-episode already put on Drive is neither fetched nor copied again, and the tidy may clear it (2026-12)", async () => {
  const box = sandbox();
  video(box.work, "curio-h14");
  video(box.work, "curio-h15");
  const pushed = { vdrive: { path: "AI劇/奇聞檔案局/H/H14/製作檔/curio-h14", sums_sha256: "a".repeat(64), files: 37 }, review_package: { review_id: "r", content_sha256: "b".repeat(64) }, needs_drive_ids: true, backup: { state: "done" } };
  const site = fakeSite({ videos: [target("curio-h14", pushed), target("curio-h15")] });
  const rclone = fakeRclone(box.drive);
  const fetched = [];
  const ctx = { ...ctxFor(box), fetchReviewPackage: async ({ video: each }) => { fetched.push(each.slug); return null; } };
  const { gate } = await backupRound(ctx, { client: site.client, rclone: rclone.run });
  assert.deepEqual(fetched, [], "its package is not fetched from the review store");
  assert.ok(!rclone.calls.some((args) => args.some((arg) => String(arg).includes("curio-h14"))), "nothing of it is copied or looked up");
  assert.ok(rclone.calls.some((args) => args.some((arg) => String(arg).includes("curio-h15"))), "the worker's own video is backed up as before");
  assert.ok(!site.drive.some((each) => each.slug === "curio-h14"), "no Drive ids are read for it");
  assert.deepEqual(gate.verdicts.get("curio-h14"), { ok: true, why: "in Drive by vdrive push-episode (AI劇/奇聞檔案局/H/H14/製作檔/curio-h14)" });
  assert.equal(existsSync(path.join(box.work, "curio-h14", STATE_FILE)), false, "no backup state is started for it");
  assert.equal(vdrivePath({ vdrive: { path: "" } }), null);
  assert.equal(vdrivePath({ vdrive: null }), null);
  assert.equal(vdrivePath({}), null);
});
