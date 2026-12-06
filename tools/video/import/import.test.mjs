import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { AREAS, EXIT, main } from "../cli.mjs";
import { UsageError } from "../core/paths.mjs";
import { wavFile } from "./recordings.mjs";
import { chaptersFrom, clipFiles, finalReview, MAX_CLIPS, IMPORT_LOCALES, IMPORTED, drivePathProblem, importLanguages, importLong, importSlug, importPublish, languageFileProblem, languageFiles, measureProblems, projectBody, publishFields, readMeta, recordVdrive } from "./import.mjs";

const DESCRIPTION = "一段說明。\n\n章節\n00:00 一張圖，三個問題\n00:48 畫面真，不代表故事真\n1:02:03 很長的一章\n\n資料來源\nS01｜NIST";
const META = { slug: "ai-real-world-01-image-trust", titles: ["照片不能當證據之後，我們還能相信什麼？", "AI 圖片越來越真：我們該怎麼查證？"], description: DESCRIPTION };

// What ffprobe says of a cut the pipeline would make, and of season one's 24 fps review cuts.
const stream = (overrides = {}) => ({
  streams: [
    { codec_type: "video", codec_name: "h264", width: 1920, height: 1080, r_frame_rate: "30/1", pix_fmt: "yuv420p", duration: "480.000000", nb_read_packets: "14400", ...overrides.video },
    { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, duration: "480.021333", ...overrides.audio },
  ],
});
const LOUD = { integrated: -14.2, truePeak: -1.3 };

test("the command is registered under its own area", () => {
  assert.deepEqual(AREAS.import, ["import", "2026-09-28-video-tool-import-a-finished-long"]);
});

test("chapters come from the description's clock lines", () => {
  assert.deepEqual(chaptersFrom(DESCRIPTION), [
    { time: "00:00", title: "一張圖，三個問題" },
    { time: "00:48", title: "畫面真，不代表故事真" },
    { time: "1:02:03", title: "很長的一章" },
  ]);
  assert.deepEqual(chaptersFrom("no chapters here"), []);
});

test("meta.json takes one title or two, and reads chapters from the description", () => {
  const meta = readMeta(META);
  assert.deepEqual(meta.titles, META.titles);
  assert.equal(meta.chapters.length, 3);
  assert.equal(meta.source_guide, null);
  assert.equal(meta.category, null, "the owner files an unfiled import on the page");
  assert.equal(readMeta({ ...META, category: "tutorial" }).category, "tutorial");
  assert.deepEqual(readMeta({ ...META, titles: undefined, title: " 一個標題 " }).titles, ["一個標題"]);
  const listed = readMeta({ ...META, chapters: [{ time: "00:00", title: "開場" }] });
  assert.deepEqual(listed.chapters, [{ time: "00:00", title: "開場" }]);
});

test("meta.json that cannot be imported lists every problem", () => {
  assert.throws(() => readMeta({ slug: "Bad Slug", titles: ["a", "b", "c"], description: "" }), (error) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /slug/);
    assert.match(error.message, /titles/);
    assert.match(error.message, /description required/);
    return true;
  });
  assert.throws(() => readMeta({ ...META, titles: ["x".repeat(101)] }), /titles/);
  assert.throws(() => readMeta({ ...META, titles: ["<b>bold</b>"] }), /angle brackets/);
  assert.throws(() => readMeta({ ...META, description: "字".repeat(1700) }), /5100 bytes, YouTube takes 5000/);
  assert.throws(() => readMeta({ ...META, chapters: [{ time: "later", title: "x" }] }), /chapters/);
  assert.throws(() => readMeta({ ...META, source_guide: "Not A Slug" }), /source_guide/);
  assert.throws(() => readMeta({ ...META, category: "news" }), /category must be one of ai-terms, ai-news/);
});

test("a cut on the pipeline's profile has nothing to say", () => {
  const { seconds, problems } = measureProblems(stream(), LOUD);
  assert.equal(seconds, 480);
  assert.deepEqual(problems, []);
});

test("every difference from the pipeline's profile is said, none refuses", () => {
  const probe = stream({ video: { r_frame_rate: "24/1", width: 1280, height: 720, duration: "454.500000" }, audio: { channels: 1, sample_rate: "44100", duration: "454.520000" } });
  const { seconds, problems } = measureProblems(probe, { integrated: -18.4, truePeak: 0.2 });
  assert.equal(seconds, 454.5);
  assert.deepEqual(problems, [
    "picture is 1280×720, the pipeline makes 1920×1080",
    "24 fps, the pipeline makes 30",
    "audio at 44100 Hz, the pipeline makes 48000",
    "1 audio channel(s), the pipeline makes stereo",
    "loudness -18.4 LUFS, the pipeline makes -14 ± 1",
    "true peak 0.2 dBFS, above -1",
  ]);
  assert.deepEqual(measureProblems({ streams: [] }, LOUD), { seconds: 0, problems: ["no video stream"] });
  assert.deepEqual(measureProblems(stream({ audio: { duration: "470.000000" } }), LOUD).problems, ["sound lasts 470.00 s, picture 480.00 s"]);
  const silent = { streams: [stream().streams[0]] };
  assert.deepEqual(measureProblems(silent, LOUD).problems, ["no audio stream"]);
});

test("the site is told of a tutorial waiting at its final cut, marked as imported", () => {
  const body = projectBody(readMeta({ ...META, source_guide: "ai-image-trust" }));
  assert.equal(body.title, META.titles[0]);
  assert.equal(body.format, "slides");
  assert.equal(body.stage, "final video approved");
  assert.equal(body.source_guide, "ai-image-trust");
  assert.deepEqual(body.checklist.map((item) => [item.key, item.done]), [[IMPORTED, true], ["final_video_approved", false]]);
  assert.equal(projectBody(readMeta(META)).source_guide, undefined);
  assert.equal(projectBody(readMeta(META)).category, undefined, "nothing filed is left to the page");
  assert.equal(projectBody(readMeta({ ...META, category: "comparison" })).category, "comparison");
});

test("the final review carries what the page shows and says it was imported", () => {
  const meta = readMeta({ ...META, note: "PR #880" });
  const review = finalReview({ meta, sha256: "a".repeat(64), seconds: 481.4, problems: ["24 fps, the pipeline makes 30"], captions: true });
  assert.equal(review.gate, "final");
  assert.equal(review.content_sha256, "a".repeat(64));
  assert.equal(review.summary, "成片 08:01，別的工具做好後匯入；有 1 項跟產線規格不同；沒有自動品管報告");
  assert.deepEqual(review.payload.checks, { ok: false, problems: ["24 fps, the pipeline makes 30"] });
  assert.deepEqual(review.payload.titles, META.titles);
  assert.equal(review.payload.chapters.length, 3);
  assert.deepEqual(review.payload.metadata, { "zh-TW": { title: META.titles[0], description: DESCRIPTION } });
  assert.deepEqual(review.payload.imported, { note: "PR #880", captions: true });
  assert.equal(review.payload.hand_pushed, true, "an imported film waits for the owner at every gate");
  const single = finalReview({ meta: readMeta({ ...META, titles: ["一個"] }), sha256: "b".repeat(64), seconds: 60, problems: [], captions: false });
  assert.equal(single.payload.titles, undefined);
  assert.match(single.summary, /規格檢查全部通過/);
});

/** A directory to import, a work directory outside it, and a site that records what it is sent. */
function fixture(t, { meta = META, known = null, thumbnail = true, captions = true } = {}) {
  const box = mkdtempSync(path.join(os.tmpdir(), "video-import-"));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  const from = path.join(box, "from");
  mkdirSync(from);
  writeFileSync(path.join(from, "final.mp4"), "the cut");
  writeFileSync(path.join(from, "meta.json"), JSON.stringify(meta));
  if (thumbnail) writeFileSync(path.join(from, "thumbnail.png"), "png");
  if (captions) writeFileSync(path.join(from, "zh-TW.srt"), "1\n00:00:00,000 --> 00:00:01,000\n字幕\n");
  const calls = [];
  const client = {
    project: async (slug) => (calls.push(["project", slug]), known),
    report: async (slug, body) => (calls.push(["report", slug, body]), {}),
    part: async (slug, sha) => (calls.push(["part", slug, sha]), { complete: true }),
    submit: async (slug, review) => (calls.push(["submit", slug, review]), { status: "pending" }),
  };
  const encodes = [];
  const encode = async (source, target) => (encodes.push(source), writeFileSync(target, "preview"));
  const measure = async () => ({ probe: stream({ video: { r_frame_rate: "24/1" } }), loudness: LOUD });
  return { from, workdir: path.join(box, "work"), client, calls, encode, encodes, measure };
}

test("an import reports the video, sends its files and submits the final cut", async (t) => {
  const box = fixture(t);
  const result = await importLong({ from: box.from, workdir: box.workdir, client: box.client, measure: box.measure, encode: box.encode });
  assert.deepEqual(result, { slug: META.slug, status: "pending", seconds: 480, problems: ["24 fps, the pipeline makes 30"] });
  assert.deepEqual(box.calls.map((call) => call[0]), ["project", "report", "part", "part", "part", "submit"]);
  assert.equal(box.calls[1][2].title, META.titles[0]);
  const review = box.calls.at(-1)[2];
  assert.deepEqual(review.files.map((file) => [file.role, file.content_type]), [["preview", "video/mp4"], ["thumbnail", "image/png"], ["captions_zh-TW", "application/x-subrip"]]);
  // The review is bound to the cut itself, not to the 720p copy the page plays.
  assert.equal(review.content_sha256, createHash("sha256").update("the cut").digest("hex"));
  assert.notEqual(review.content_sha256, review.files[0].sha256);
  assert.equal(review.payload.imported.captions, true);
  assert.equal(box.encodes.length, 1);

  // Sent again: the copy is reused, and the site answers with the review it has.
  await importLong({ from: box.from, workdir: box.workdir, client: box.client, measure: box.measure, encode: box.encode });
  assert.equal(box.encodes.length, 1);
});

test("a directory without a thumbnail or captions sends the cut alone", async (t) => {
  const box = fixture(t, { thumbnail: false, captions: false });
  await importLong({ from: box.from, workdir: box.workdir, client: box.client, measure: box.measure, encode: box.encode });
  const review = box.calls.at(-1)[2];
  assert.deepEqual(review.files.map((file) => file.role), ["preview"]);
  assert.equal(review.payload.imported.captions, false);
});

test("a video the site knows from elsewhere is not overwritten without --force", async (t) => {
  const box = fixture(t, { known: { slug: META.slug, checklist: [{ key: "brief", label: "企劃書", done: true }] } });
  await assert.rejects(importLong({ from: box.from, workdir: box.workdir, client: box.client, measure: box.measure, encode: box.encode }), /already on the site and was not imported/);
  assert.deepEqual(box.calls.map((call) => call[0]), ["project"]);
  const forced = await importLong({ from: box.from, workdir: box.workdir, client: box.client, measure: box.measure, encode: box.encode, force: true });
  assert.equal(forced.status, "pending");
  // One it imported before is updated without asking.
  const again = fixture(t, { known: { slug: META.slug, checklist: [{ key: IMPORTED, label: "別的工具做好的成片", done: true }] } });
  assert.equal((await importLong({ from: again.from, workdir: again.workdir, client: again.client, measure: again.measure, encode: again.encode })).status, "pending");
});

test("a directory missing its cut or meta.json is refused before the site is asked", async (t) => {
  const box = fixture(t);
  rmSync(path.join(box.from, "meta.json"));
  await assert.rejects(importLong({ from: box.from, workdir: box.workdir, client: box.client, measure: box.measure, encode: box.encode }), /has no meta.json/);
  assert.deepEqual(box.calls, []);
});

test("the command asks for --from", async () => {
  let err = "";
  const code = await main(["import"], { stderr: { write: (chunk) => { err += chunk; } }, stdout: { write: () => {} } });
  assert.equal(code, EXIT.usage);
  assert.match(err, /import needs --from DIR/);
});

test("ordinary import cannot preserve stale approved languages or bypass a renewal with force", async (t) => {
  for (const review of [
    { gate: "languages", status: "approved", payload: {} },
    { gate: "dubs", status: "pending", payload: {} },
    { gate: "publish", status: "approved", payload: {} },
    { gate: "final", status: "pending", payload: { _final_renewal: {} } },
  ]) {
    const box = fixture(t, { known: { checklist: [{ key: IMPORTED }], reviews: [review] } });
    await assert.rejects(importLong({ ...box, force: true }), /stage a final-renewal candidate/);
    assert.deepEqual(box.calls.map(([kind]) => kind), ["project"]);
    assert.equal(box.encodes.length, 0);
  }
});

test("a new cut may replace one whose only downstream review is this command's pending languages batch", async (t) => {
  const own = { gate: "languages", status: "pending", payload: { imported: true, hand_pushed: true } };
  const box = fixture(t, { known: { checklist: [{ key: IMPORTED }], reviews: [own] } });
  const lines = [];
  const result = await importLong({ ...box, log: (line) => lines.push(line) });
  assert.equal(result.status, "pending");
  assert.ok(lines.some((line) => /send --languages again/.test(line)));
  for (const review of [{ ...own, status: "approved" }, { ...own, payload: { hand_pushed: true } }]) {
    const other = fixture(t, { known: { checklist: [{ key: IMPORTED }], reviews: [review] } });
    await assert.rejects(importLong({ ...other }), /stage a final-renewal candidate/, "an approved or foreign batch still blocks");
  }
});

/** An imported video on the site, its newest final this directory's cut, en and ja ticked on the panel. */
function imported(t, { status = "pending", sha = createHash("sha256").update("the cut").digest("hex"), locales } = {}) {
  const box = fixture(t);
  const known = {
    slug: META.slug,
    checklist: [{ key: IMPORTED }],
    locales: locales ?? { en: { metadata: true, captions: true, dub: true }, ja: { metadata: false, captions: true, dub: true } },
    reviews: [{ id: "f1", gate: "final", subject: null, status, content_sha256: sha, payload: { duration_seconds: 113.5 } }],
  };
  box.client.project = async (slug) => (box.calls.push(["project", slug]), known);
  writeFileSync(path.join(box.from, "description.en.txt"), "Farm, Wed, Conquer · Episode 1 | CC\n\nA failed interview, a thunderstorm, a debt.\n");
  writeFileSync(path.join(box.from, "en.srt"), "1\n00:00:00,000 --> 00:00:01,000\nA farmer?\n");
  writeFileSync(path.join(box.from, "dub.en.m4a"), "en track");
  writeFileSync(path.join(box.from, "description.ja.txt"), "種田娶妻打天下 第1話 | CC字幕\n\n説明。\n");
  writeFileSync(path.join(box.from, "ja.srt"), "1\n00:00:00,000 --> 00:00:01,000\n農夫？\n");
  writeFileSync(path.join(box.from, "dub.ja.m4a"), "ja track");
  writeFileSync(path.join(box.from, "ko.srt"), "1\n00:00:00,000 --> 00:00:01,000\n농부?\n");
  return { ...box, known, probe: async () => 113.4 };
}

test("--languages sends the ticked parts as one hand-pushed batch bound to the imported cut", async (t) => {
  const box = imported(t);
  const result = await importLanguages({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  assert.equal(result.status, "pending");
  assert.deepEqual(result.unticked, ["ja metadata", "ko captions"], "a file the owner did not tick is not sent");
  assert.deepEqual(result.missing, []);
  const review = box.calls.at(-1)[2];
  assert.equal(review.gate, "languages");
  assert.deepEqual(review.files.map((file) => [file.role, file.content_type]), [
    ["description_en", "text/plain"], ["captions_en", "application/x-subrip"], ["dub_en", "audio/mp4"],
    ["captions_ja", "application/x-subrip"], ["dub_ja", "audio/mp4"],
  ]);
  assert.deepEqual(review.payload.locales.en, { metadata: "ready", captions: "ready", dub: "ready", file: "dub.en.m4a", format: "m4a", file_role: "dub_en", sha256: createHash("sha256").update("en track").digest("hex") });
  assert.equal(review.payload.locales.ja.metadata, undefined);
  assert.deepEqual(review.payload.source, { final: { review_id: "f1", content_sha256: createHash("sha256").update("the cut").digest("hex") } });
  assert.equal(review.payload.hand_pushed, true, "the owner fetches the tracks for Studio and approves");
  assert.match(review.summary, /^語言：en 標題說明、CC、配音；ja CC、配音（匯入）。配音到 Studio/);
  assert.notEqual(review.content_sha256, review.files[0].sha256);
  // Nothing in the batch moves when it is sent again, so the site answers with the batch it has.
  const again = await importLanguages({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  assert.equal(box.calls.at(-1)[2].content_sha256, review.content_sha256);
  assert.equal(again.status, "pending");
});

test("--languages sends es, pt, id, vi and th beside en, ja and ko when the owner ticked them", async (t) => {
  assert.deepEqual(IMPORT_LOCALES, ["en", "ja", "ko", "es", "pt", "id", "vi", "th"]);
  const five = ["es", "pt", "id", "vi", "th"];
  const all = { metadata: true, captions: true, dub: true };
  const box = imported(t, { locales: Object.fromEntries(["en", ...five].map((locale) => [locale, all])) });
  const titles = { es: "Siembra, cásate y conquista Cap. 1 | CC", pt: "Plantar, Casar e Conquistar Ep. 1 | Legendado", id: "Bertani, Beristri, Berkuasa Episode 1 | Sub Indo", vi: "Làm Ruộng Cưới Vợ Đoạt Thiên Hạ Tập 1 | Vietsub", th: "ทะลุมิติไปทำนา ได้เมีย ครองแผ่นดิน ตอนที่ 1 | ซับไทย" };
  for (const locale of five) {
    writeFileSync(path.join(box.from, `description.${locale}.txt`), `${titles[locale]}

${locale} description.
`);
    writeFileSync(path.join(box.from, `${locale}.srt`), `1
00:00:00,000 --> 00:00:01,000
${locale}
`);
    writeFileSync(path.join(box.from, `dub.${locale}.m4a`), `${locale} track`);
  }
  const result = await importLanguages({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  assert.deepEqual(Object.keys(result.locales), ["en", ...five], "in the panel's order");
  assert.deepEqual(result.missing, []);
  const review = box.calls.at(-1)[2];
  assert.deepEqual(review.files.map((file) => file.role).filter((role) => five.some((locale) => role.endsWith(`_${locale}`))),
    five.flatMap((locale) => [`description_${locale}`, `captions_${locale}`, `dub_${locale}`]));
  for (const locale of five) {
    assert.deepEqual(review.payload.locales[locale], { metadata: "ready", captions: "ready", dub: "ready", file: `dub.${locale}.m4a`, format: "m4a", file_role: `dub_${locale}`, sha256: createHash("sha256").update(`${locale} track`).digest("hex") }, locale);
  }
  assert.match(review.summary, /th 標題說明、CC、配音（匯入）/);
  assert.deepEqual(result.unticked, ["ja metadata", "ja captions", "ja dub", "ko captions"], "en, ja and ko are read as before");
});

test("--languages sends a drama Short its episode's languages, cut to the Short", async (t) => {
  // 種田娶妻打天下's Shorts (hailuo/shorts-dh.mjs) went up through tools/video/shorts import and push.
  const box = imported(t);
  box.known.checklist = [{ key: "built", done: true }, { key: "qa", done: true }];
  box.known.shorts_line = "drama";
  const result = await importLanguages({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  assert.equal(result.status, "pending");
  assert.deepEqual(Object.keys(box.calls.at(-1)[2].payload.locales), ["en", "ja"]);
});

test("--languages says which ticked parts the folder lacks", async (t) => {
  const box = imported(t, { locales: { en: { metadata: true, captions: true, dub: true }, ko: { metadata: true, captions: true, dub: true } } });
  const result = await importLanguages({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  assert.deepEqual(result.missing, ["ko metadata", "ko dub"]);
  assert.deepEqual(Object.keys(result.locales), ["en", "ko"]);
  const none = imported(t, { locales: {} });
  await assert.rejects(importLanguages({ from: none.from, workdir: none.workdir, client: none.client, probe: none.probe }), /ticked no language part/);
});

test("--languages refuses a batch for another cut, a dub of another length, and a bad title", async (t) => {
  const other = imported(t, { sha: "c".repeat(64) });
  await assert.rejects(importLanguages({ from: other.from, workdir: other.workdir, client: other.client, probe: other.probe }), /newest final cut is not this directory's final.mp4/);
  const rejected = imported(t, { status: "rejected" });
  await assert.rejects(importLanguages({ from: rejected.from, workdir: rejected.workdir, client: rejected.client, probe: rejected.probe }), /import the cut first/);
  const notOurs = imported(t);
  notOurs.known.checklist = [];
  await assert.rejects(importLanguages({ from: notOurs.from, workdir: notOurs.workdir, client: notOurs.client, probe: notOurs.probe }), /was not imported by this command, nor is it a drama Short/);
  notOurs.known.shorts_line = "lab";
  await assert.rejects(importLanguages({ from: notOurs.from, workdir: notOurs.workdir, client: notOurs.client, probe: notOurs.probe }), /nor is it a drama Short/, "a narrated Short has no episode's tracks");
  const long = imported(t);
  await assert.rejects(importLanguages({ from: long.from, workdir: long.workdir, client: long.client, probe: async () => 120 }), /dub.en.m4a: lasts 120.00 s, the cut 113.50 s/);
  const titled = imported(t);
  writeFileSync(path.join(titled.from, "description.en.txt"), "only a title\n");
  await assert.rejects(importLanguages({ from: titled.from, workdir: titled.workdir, client: titled.client, probe: titled.probe }), /description.en.txt: the description follows the title/);
  for (const box of [other, long, titled]) assert.deepEqual(box.calls.map(([kind]) => kind), ["project"], "nothing is uploaded before every file passes");
});

test("language files are found by name and checked by kind", (t) => {
  const box = fixture(t);
  writeFileSync(path.join(box.from, "dub.ko.wav"), "wav");
  writeFileSync(path.join(box.from, "zh-TW.txt"), "not a language part");
  assert.deepEqual(languageFiles(box.from), { ko: { dub: { file: path.join(box.from, "dub.ko.wav"), role: "dub_ko", content_type: "audio/wav", format: "wav" } } });
  assert.equal(languageFileProblem("captions", Buffer.from("no cues")), "no caption cues");
  assert.match(languageFileProblem("metadata", Buffer.from(`${"x".repeat(101)}\n\nbody`)), /1–100 characters/);
  assert.equal(languageFileProblem("metadata", Buffer.from("Title\r\n\r\nBody\r\n")), null);
});

/** An imported drama whose cut the owner approved, its en and ja batch sent before. */
function approved(t, overrides = {}) {
  const box = imported(t, { status: "approved", ...overrides });
  box.known.locales_decided_at = "2026-10-19T17:09:11Z";
  box.known.reviews.push({ id: "l1", gate: "languages", subject: null, status: "approved", payload: {} });
  writeFileSync(path.join(box.from, "meta.json"), JSON.stringify({ ...META, category: "drama", tags: ["種田", "AI短劇"], category_id: 24 }));
  return box;
}

test("--publish sends the upload package: metadata.json, the cut, the thumbnail and the ticked language files", async (t) => {
  const box = approved(t);
  const lines = [];
  const result = await importPublish({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe, log: (line) => lines.push(line) });
  assert.equal(result.status, "pending");
  assert.deepEqual(result.locales, ["en"], "ja's title was not ticked");
  assert.deepEqual(result.skipped, { captions: {}, dub: {} });
  const review = box.calls.at(-1)[2];
  assert.equal(review.gate, "publish");
  assert.deepEqual(review.files.map((file) => [file.role, file.content_type]), [
    ["metadata", "application/json"], ["final", "video/mp4"], ["thumbnail", "image/png"], ["captions_zh-TW", "application/x-subrip"],
    ["captions_en", "application/x-subrip"], ["dub_en", "audio/mp4"], ["captions_ja", "application/x-subrip"], ["dub_ja", "audio/mp4"],
  ]);
  // The site binds the approval to metadata.json, and metadata.json to the approved cut.
  assert.equal(review.content_sha256, review.files[0].sha256);
  const bytes = readFileSync(path.join(box.workdir, META.slug, "review", `publish-import-${createHash("sha256").update("the cut").digest("hex").slice(0, 16)}.json`));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), review.content_sha256);
  const metadata = JSON.parse(bytes);
  assert.equal(metadata.final_sha256, createHash("sha256").update("the cut").digest("hex"));
  assert.equal(metadata.title, META.titles[0]);
  assert.equal(metadata.default_language, "zh-TW");
  assert.deepEqual(metadata.tags, ["種田", "AI短劇"]);
  assert.equal(metadata.category_id, "24");
  assert.equal(metadata.made_for_kids, false);
  assert.equal(metadata.contains_synthetic_media, true, "a drama is disclosed");
  assert.deepEqual(metadata.localizations, { en: { title: "Farm, Wed, Conquer · Episode 1 | CC", description: "A failed interview, a thunderstorm, a debt." } });
  assert.deepEqual(metadata.language_choice, box.known.locales, "the panel as the site checks it");
  assert.equal(metadata.skipped_dub_locales, undefined);
  assert.equal(review.payload.hand_pushed, true);
  assert.equal(review.payload.package.ok, true);
  assert.deepEqual(review.payload.package.items.map((item) => item.id), ["files", "descriptions", "captions", "disclosure"]);
  assert.deepEqual(review.payload.locales, ["zh-TW", "en"]);
  assert.equal(review.payload.zh.title, META.titles[0]);
  assert.deepEqual(lines, [`${META.slug}: upload package pending (zh-TW, en)`]);
});

test("--publish says a ticked caption or dub the folder lacks as skipped, and refuses a ticked title it lacks", async (t) => {
  const box = approved(t, { locales: { en: { metadata: true, captions: true, dub: true }, ko: { metadata: false, captions: true, dub: true } } });
  rmSync(path.join(box.from, "dub.en.m4a"));
  const result = await importPublish({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  assert.deepEqual(Object.keys(result.skipped.dub), ["en", "ko"]);
  assert.deepEqual(result.skipped.captions, {});
  const metadata = JSON.parse(readFileSync(path.join(box.workdir, META.slug, "review", readdirSync(path.join(box.workdir, META.slug, "review")).find((name) => name.startsWith("publish-import-"))), "utf8"));
  assert.match(metadata.skipped_dub_locales.ko, /has no dub.ko track/);
  const untitled = approved(t, { locales: { ko: { metadata: true, captions: false, dub: false } } });
  await assert.rejects(importPublish({ from: untitled.from, workdir: untitled.workdir, client: untitled.client, probe: untitled.probe }), /ko title and description: no description.ko.txt/);
});

test("--publish waits for the approved cut and refuses what YouTube or the site would refuse", async (t) => {
  const pending = approved(t, { status: "pending" });
  await assert.rejects(importPublish({ from: pending.from, workdir: pending.workdir, client: pending.client, probe: pending.probe }), /approved as the site's newest final cut/);
  const other = approved(t, { sha: "c".repeat(64) });
  await assert.rejects(importPublish({ from: other.from, workdir: other.workdir, client: other.client, probe: other.probe }), /approved as the site's newest final cut/);
  const long = approved(t);
  await assert.rejects(importPublish({ from: long.from, workdir: long.workdir, client: long.client, probe: async () => 120 }), /dub.en.m4a: lasts 120.00 s/);
  const big = approved(t);
  writeFileSync(path.join(big.from, "thumbnail.png"), Buffer.alloc(2 * 1024 * 1024 + 1));
  await assert.rejects(importPublish({ from: big.from, workdir: big.workdir, client: big.client, probe: big.probe }), /YouTube takes 2097152/);
  const unsaid = approved(t);
  writeFileSync(path.join(unsaid.from, "meta.json"), JSON.stringify({ ...META, category: "tutorial", tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }));
  await assert.rejects(importPublish({ from: unsaid.from, workdir: unsaid.workdir, client: unsaid.client, probe: unsaid.probe }), (error) => /contains_synthetic_media/.test(error.message) && /tags/.test(error.message));
  for (const box of [pending, other, long]) assert.ok(!box.calls.some(([kind]) => kind === "part" || kind === "submit"), "nothing is uploaded before the package passes");
  for (const box of [big, unsaid]) assert.deepEqual(box.calls, [], "the folder is checked before the site is asked");
});

test("--publish carries <from>/clips as clip_<shot> files after the package, for the host's Drive backup", async (t) => {
  const box = approved(t);
  mkdirSync(path.join(box.from, "clips"));
  for (const shot of ["s02-t1", "s01-t1"]) writeFileSync(path.join(box.from, "clips", `${shot}.mp4`), `clip ${shot}`);
  writeFileSync(path.join(box.from, "clips", "takes.tsv"), "not a clip");
  const lines = [];
  const result = await importPublish({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe, log: (line) => lines.push(line) });
  assert.equal(result.clips, 2);
  const review = box.calls.at(-1)[2];
  assert.deepEqual(review.files.slice(-2).map((file) => [file.role, file.content_type]), [["clip_s01-t1", "video/mp4"], ["clip_s02-t1", "video/mp4"]]);
  assert.equal(review.files[0].role, "metadata", "the package is still bound to metadata.json");
  assert.equal(review.payload.clips, 2);
  assert.match(review.payload.package.items[0].detail, /2 clip\(s\) for the Drive backup/);
  const metadata = JSON.parse(readFileSync(path.join(box.workdir, META.slug, "review", readdirSync(path.join(box.workdir, META.slug, "review")).find((name) => name.startsWith("publish-import-"))), "utf8"));
  assert.equal(JSON.stringify(metadata).includes("clip"), false, "metadata.json does not change with the clips, so a resend updates the waiting package");
  assert.ok(lines.includes(`${META.slug}: 2 clip(s) sent with the package for the Drive backup`));

  // --clips names another folder: a Colab work directory's clips/.
  const other = approved(t);
  const colab = path.join(path.dirname(other.from), "zhong-tian-qu-qi-e033-dh", "clips");
  mkdirSync(colab, { recursive: true });
  writeFileSync(path.join(colab, "s01-t1.mp4"), "colab clip");
  assert.equal((await importPublish({ from: other.from, workdir: other.workdir, clips: colab, client: other.client, probe: other.probe })).clips, 1);
  await assert.rejects(importPublish({ from: other.from, workdir: other.workdir, clips: path.join(colab, "nope"), client: other.client, probe: other.probe }), /--clips .*nope does not exist/);
});

test("--publish carries the clips' workdir build data: cut logs, music cues, the edit table and first frames", async (t) => {
  const box = approved(t);
  const work = path.join(path.dirname(box.from), "zhong-tian-qu-qi-e049-dh");
  for (const dir of ["clips", "cut", "music", "first-frames"]) mkdirSync(path.join(work, dir), { recursive: true });
  writeFileSync(path.join(work, "clips", "s01-t1.mp4"), "colab clip");
  writeFileSync(path.join(work, "cut", "final.log"), "s01 0.00 +2.00s s01-t1.mp4\n");
  writeFileSync(path.join(work, "cut", "dub-en.log"), "zq49a01 1.20s x1.05\n");
  writeFileSync(path.join(work, "cut", "e049-dh.mp4"), "not build data");
  writeFileSync(path.join(work, "music", "cue-comedy.mp3"), "mp3");
  writeFileSync(path.join(work, "first-frames", "s10-t1.png"), "png");
  const edit = path.join(box.from, "edit-dh-e049.json");
  writeFileSync(edit, JSON.stringify({ default_grade: "dh" }));
  const lines = [];
  const result = await importPublish({ from: box.from, workdir: box.workdir, clips: path.join(work, "clips"), edit, client: box.client, probe: box.probe, log: (line) => lines.push(line) });
  assert.deepEqual(result.build, { logs: 2, music: 1, edit: 1, firstFrames: 1 });
  assert.deepEqual(result.missing, []);
  const review = box.calls.at(-1)[2];
  const roles = review.files.map((file) => [file.role, file.content_type]);
  for (const pair of [["build_log-final", "text/plain"], ["build_log-dub-en", "text/plain"], ["build_music-cue-comedy", "audio/mpeg"], ["build_edit-edit-dh-e049", "application/json"], ["kf_s10-t1", "image/png"]]) {
    assert.ok(roles.some(([role, type]) => role === pair[0] && type === pair[1]), `${pair[0]} in ${roles.map(([role]) => role).join(", ")}`);
  }
  assert.ok(!roles.some(([role]) => role.includes("e049-dh")), "the cut itself is not build data");
  assert.deepEqual(review.payload.build, { logs: 2, music: 1, edit: 1, firstFrames: 1 });
  const dir = path.join(box.workdir, META.slug, "review");
  const metadata = JSON.parse(readFileSync(path.join(dir, readdirSync(dir).find((name) => name.startsWith("publish-import-"))), "utf8"));
  assert.match(metadata.build_sha256, /^[0-9a-f]{64}$/, "the package names its build data, so sending it later is a new review");
  assert.ok(lines.some((line) => line.includes("build data sent with the package for the Drive backup: 2 log(s), 1 music cue(s), 1 edit table(s), 1 first frame(s)")), lines.join("\n"));

  // A drama episode whose workdir lacks them still goes, and the import says what the backup will miss.
  const bare = approved(t);
  const empty = path.join(path.dirname(bare.from), "zhong-tian-qu-qi-e050-dh", "clips");
  mkdirSync(empty, { recursive: true });
  writeFileSync(path.join(empty, "s01-t1.mp4"), "clip");
  const said = [];
  const sent = await importPublish({ from: bare.from, workdir: bare.workdir, clips: empty, client: bare.client, probe: bare.probe, log: (line) => said.push(line) });
  assert.equal(sent.build, null);
  assert.deepEqual(sent.missing, ["cut/final.log", "music/", "the edit table (edit*.json or --edit FILE)"]);
  assert.ok(said.some((line) => line.includes("the Drive backup will not have them")), said.join("\n"));

  const other = approved(t);
  await assert.rejects(importPublish({ from: other.from, workdir: other.workdir, clips: path.join(work, "clips"), edit: path.join(work, "nope.json"), client: other.client, probe: other.probe }), /--edit .*nope\.json does not exist/);
  writeFileSync(path.join(work, "cut", "a.b.log"), "x");
  await assert.rejects(importPublish({ from: other.from, workdir: other.workdir, clips: path.join(work, "clips"), client: other.client, probe: other.probe }), /build data: cut\/a\.b\.log: a name is 1–28/);
});

test("--publish carries the clips' workdir line recordings as recording_<locale> wavs and a manifest metadata.json names", async (t) => {
  const box = approved(t);
  const work = path.join(path.dirname(box.from), "zhong-tian-qu-qi-e033-dh");
  for (const dir of ["clips", "audio", "audio-en"]) mkdirSync(path.join(work, dir), { recursive: true });
  writeFileSync(path.join(work, "clips", "s01-t1.mp4"), "colab clip");
  const fmt = Buffer.from([1, 0, 1, 0, 0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0]);
  writeFileSync(path.join(work, "audio", "a01.wav"), wavFile(fmt, Buffer.from([1, 2])));
  writeFileSync(path.join(work, "audio-en", "a01.wav"), wavFile(fmt, Buffer.from([3, 4])));
  const lines = [];
  const result = await importPublish({ from: box.from, workdir: box.workdir, clips: path.join(work, "clips"), client: box.client, probe: box.probe, log: (line) => lines.push(line) });
  assert.equal(result.clips, 1);
  assert.equal(result.recordings, 3);
  const review = box.calls.at(-1)[2];
  assert.deepEqual(review.files.slice(-3).map((file) => [file.role, file.content_type]), [
    ["recordings_manifest", "application/json"], ["recording_zh-TW", "audio/wav"], ["recording_en", "audio/wav"],
  ]);
  assert.equal(review.payload.recordings, 2);
  const dir = path.join(box.workdir, META.slug, "review");
  const metadata = JSON.parse(readFileSync(path.join(dir, readdirSync(dir).find((name) => name.startsWith("publish-import-"))), "utf8"));
  assert.equal(metadata.recordings_sha256, review.files.at(-3).sha256, "the package names its recordings, so sending them later is a new review");
  assert.ok(lines.includes(`${META.slug}: 2 locale(s) of line recordings sent with the package for the Drive backup`));

  // The default <from>/clips layout: the recordings are <from>/audio*.
  const local = approved(t);
  for (const dir of ["clips", "audio"]) mkdirSync(path.join(local.from, dir), { recursive: true });
  writeFileSync(path.join(local.from, "clips", "s01-t1.mp4"), "clip");
  writeFileSync(path.join(local.from, "audio", "a01.wav"), wavFile(fmt, Buffer.from([5, 6])));
  assert.equal((await importPublish({ from: local.from, workdir: local.workdir, client: local.client, probe: local.probe })).recordings, 2);

  const other = approved(t);
  await assert.rejects(importPublish({ from: other.from, workdir: other.workdir, recordings: path.join(work, "nope"), client: other.client, probe: other.probe }), /--recordings .*nope does not exist/);
  await assert.rejects(importPublish({ from: other.from, workdir: other.workdir, recordings: path.join(work, "clips"), client: other.client, probe: other.probe }), /has no audio\/ or audio-<locale>\//);
});

test("--publish sends no clips into a package the site already approved without them", async (t) => {
  const box = approved(t);
  await importPublish({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  const first = box.calls.at(-1)[2];
  box.known.reviews.push({ id: "p1", gate: "publish", subject: null, status: "approved", content_sha256: first.content_sha256, files: first.files, payload: {} });
  mkdirSync(path.join(box.from, "clips"));
  writeFileSync(path.join(box.from, "clips", "s01-t1.mp4"), "clip");
  const lines = [];
  const result = await importPublish({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe, log: (line) => lines.push(line) });
  assert.equal(result.clips, 0);
  assert.ok(!box.calls.at(-1)[2].files.some((file) => file.role.startsWith("clip_")));
  assert.match(lines[0], /already approved without clips; the 1 clip\(s\) are not sent/);
});

test("clip names are kept as roles the site takes, and no more than it takes", (t) => {
  const box = fixture(t);
  const dir = path.join(box.from, "clips");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "s 01.mp4"), "x");
  assert.match(clipFiles(dir).problems[0], /clips\/s 01.mp4: a clip's name/);
  rmSync(path.join(dir, "s 01.mp4"));
  for (let index = 0; index <= MAX_CLIPS; index++) writeFileSync(path.join(dir, `s${index}.mp4`), "x");
  assert.match(clipFiles(dir).problems[0], /holds 121 clips; the site takes 120/);
  assert.deepEqual(clipFiles(path.join(box.from, "absent")), { clips: [], problems: [] });
});

test("--clips goes only with --publish", async () => {
  let err = "";
  const code = await main(["import", "--from", ".", "--clips", "clips"], { stderr: { write: (chunk) => { err += chunk; } }, stdout: { write: () => {} } });
  assert.equal(code, EXIT.usage);
  assert.match(err, /--clips goes with --publish/);
});

test("a languages batch is not sent after the upload package", async (t) => {
  const box = approved(t);
  box.known.reviews.push({ id: "p1", gate: "publish", subject: null, status: "pending", payload: {} });
  await assert.rejects(importLanguages({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe }), /upload package was already sent/);
  assert.deepEqual(box.calls.map(([kind]) => kind), ["project"]);
});

test("publish fields: a drama is disclosed unless meta.json says otherwise", () => {
  const meta = readMeta({ ...META, category: "drama" });
  assert.equal(publishFields({}, meta).fields.contains_synthetic_media, true);
  assert.equal(publishFields({ contains_synthetic_media: false, disclosure_reason: "stylised" }, meta).fields.contains_synthetic_media, false);
  assert.deepEqual(publishFields({ made_for_kids: "no", category_id: "ent" }, meta).problems, ["category_id is YouTube's number, 24 for entertainment", "made_for_kids: true or false"]);
});

test("the command reads --publish, not beside --languages", async () => {
  let err = "";
  const code = await main(["import", "--from", ".", "--languages", "--publish"], { stderr: { write: (chunk) => { err += chunk; } }, stdout: { write: () => {} } });
  assert.equal(code, EXIT.usage);
  assert.match(err, /two steps/);
});

test("the command reads --languages", async () => {
  let err = "";
  const code = await main(["import", "--languages"], { stderr: { write: (chunk) => { err += chunk; } }, stdout: { write: () => {} } });
  assert.equal(code, EXIT.usage);
  assert.match(err, /--languages then sends/);
});

test("--publish waits for the owner's languages and for the languages batch", async (t) => {
  const none = imported(t, { status: "approved", locales: {} });
  writeFileSync(path.join(none.from, "meta.json"), JSON.stringify({ ...META, category: "drama", category_id: 24 }));
  await assert.rejects(importPublish({ from: none.from, workdir: none.workdir, client: none.client, probe: none.probe }), /has not chosen its languages/);
  const early = imported(t, { status: "approved" });
  writeFileSync(path.join(early.from, "meta.json"), JSON.stringify({ ...META, category: "drama", category_id: 24 }));
  await assert.rejects(importPublish({ from: early.from, workdir: early.workdir, client: early.client, probe: early.probe }), /send the languages batch first/);
  assert.ok(!early.calls.some(([kind]) => kind === "submit"), "nothing is sent");
  const zhOnly = imported(t, { status: "approved", locales: {} });
  zhOnly.known.locales_decided_at = "2026-11-01T00:00:00Z";
  writeFileSync(path.join(zhOnly.from, "meta.json"), JSON.stringify({ ...META, category: "drama", category_id: 24 }));
  assert.equal((await importPublish({ from: zhOnly.from, workdir: zhOnly.workdir, client: zhOnly.client, probe: zhOnly.probe })).status, "pending", "zh-TW alone needs no batch");
});

test("--languages --force repairs a package sent first, and the package sent again names the batch", async (t) => {
  const box = imported(t, { status: "approved" });
  box.known.reviews.push({ id: "p1", gate: "publish", subject: null, status: "approved", payload: {} });
  const lines = [];
  const sent = await importLanguages({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe, force: true, log: (line) => lines.push(line) });
  assert.equal(sent.status, "pending");
  assert.ok(lines.some((line) => /send --publish again/.test(line)));
  box.known.reviews.push({ id: "l9", gate: "languages", subject: null, status: "approved", payload: {} });
  writeFileSync(path.join(box.from, "meta.json"), JSON.stringify({ ...META, category: "drama", category_id: 24 }));
  await importPublish({ from: box.from, workdir: box.workdir, client: box.client, probe: box.probe });
  const dir = path.join(box.workdir, META.slug, "review");
  const metadata = JSON.parse(readFileSync(path.join(dir, readdirSync(dir).find((name) => name.startsWith("publish-import-"))), "utf8"));
  assert.equal(metadata.languages_review_id, "l9");
});

test("publishFields carries caption_tag: false through into metadata.json and rejects non-boolean values", () => {
  const ok = publishFields({ category_id: 24, contains_synthetic_media: true, caption_tag: false }, META);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.fields.caption_tag, false);
  const omit = publishFields({ category_id: 24, contains_synthetic_media: true }, META);
  assert.deepEqual(omit.problems, []);
  assert.equal("caption_tag" in omit.fields, false);
  const bad = publishFields({ category_id: 24, contains_synthetic_media: true, caption_tag: "no" }, META);
  assert.ok(bad.problems.some((problem) => /caption_tag: true or false/.test(problem)));
});

// 奇聞檔案局 and 原來如此事務所 are made locally and pushed to Drive by `vdrive push-episode` since
// 2026-12: `--drive-path` tells the site where, so the host worker's backup skips the video.
test("--drive-path records where vdrive push-episode put the video, so the host backup skips it", async (t) => {
  const box = fixture(t);
  const sent = [];
  const client = { request: async (method, route, options) => (sent.push([method, route, options.json]), { vdrive_path: options.json.path }) };
  const view = await recordVdrive({ slug: META.slug, drivePath: " 奇聞檔案局/H/H14/製作檔/curio-h14 ", client });
  assert.deepEqual(sent, [["POST", `automation/backup/${META.slug}/vdrive`, { path: "奇聞檔案局/H/H14/製作檔/curio-h14" }]]);
  assert.equal(view.vdrive_path, "奇聞檔案局/H/H14/製作檔/curio-h14");
  assert.equal(importSlug(box.from), META.slug);
  for (const bad of ["", "  ", "奇聞檔案局/../x", "./x", "x".repeat(501)]) {
    assert.ok(drivePathProblem(bad), `refused: ${JSON.stringify(bad.slice(0, 20))}`);
    await assert.rejects(recordVdrive({ slug: META.slug, drivePath: bad, client }), UsageError);
  }
  assert.equal(drivePathProblem("G:\\我的雲端硬碟\\AI\\備份\\AI劇\\奇聞檔案局\\H14"), null, "a pasted Windows path is the site's to normalise");
  assert.equal(sent.length, 1, "nothing refused reaches the site");
});

test("the command refuses a --drive-path that climbs out before it imports anything", async () => {
  let err = "";
  const code = await main(["import", "--from", "nowhere", "--drive-path", "../x"], { stderr: { write: (chunk) => { err += chunk; } }, stdout: { write: () => {} } });
  assert.equal(code, EXIT.usage);
  assert.match(err, /--drive-path may not hold \. or \.\./);
});
