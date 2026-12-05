// `import`: a long video finished by another tool goes to /admin/videos for the owner to review.
//
// review-push needs a docs/videos/<slug>/video.json project and the work directory the slides or
// drama pipeline leaves; a cut made elsewhere (PR #880's season, built by its own script) has
// neither, so it never reached the site. This takes a directory holding final.mp4 and meta.json,
// and optionally zh-TW.srt and a thumbnail, reports the video as a tutorial and submits its final
// cut: a 720p copy, the thumbnail, the captions, the titles, the chapters and what the cut
// measures against the pipeline's profile. Nothing the other tool measured is taken over. The
// Shorts twin is tools/video/shorts/import.mjs.
//
// meta.json: { slug, title | titles: [a, b], description, chapters?: [{ time, title }],
//              source_guide?, category?, note? }
// Chapters left out are read from the description's "00:00 title" lines.
//
// `--languages` sends the same directory's other languages afterwards, as the languages gate the
// worker would (docs/videos/LANGUAGES.md): description.<l>.txt (title, a blank line, the
// description), <l>.srt and dub.<l>.m4a|mp3|wav, for the parts the owner ticked on the panel,
// for en, ja, ko and the five only an imported video may add (es, pt, id, vi, th).
//
// `--publish` then sends the upload package, once the owner approved the cut: the same files with
// final.mp4 itself and a metadata.json, so the site can send the video to YouTube. meta.json may
// add tags, category_id, made_for_kids and contains_synthetic_media (with disclosure_reason).
// The package also carries the episode's per-shot clips, every <name>.mp4 in <from>/clips/ or
// `--clips DIR`, as `clip_<name>`: the host's worker fetches the approved package into
// video_work/<slug>/ and the full-tier Drive backup keeps clips/ (docs/videos/BACKUP.md). So does
// the episode's build data (build.mjs): the cut and dub logs, the music cues, the edit table and the
// first frames a re-cut needs.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { locateFfmpeg, runTool } from "../assemble/ffmpeg.mjs";
import { ebur128Args, HEIGHT, LOUDNESS, LOUDNESS_TOLERANCE, parseEbur128, probeArgs, WIDTH } from "../assemble/plan.mjs";
import { sha256File } from "../core/approvals.mjs";
import { resolveWorkdir, UsageError } from "../core/paths.mjs";
import { TARGET_LOCALES, NARRATION_LOCALE, VIDEO_CATEGORIES } from "../core/schema.mjs";
import { FPS, formatClock } from "../core/timeline.mjs";
import { previewArgs } from "../review/sync.mjs";
import { upload } from "../shorts/push.mjs";
import { siteClient } from "../shorts/site.mjs";
import { buildDigest, buildFiles, missingBuild } from "./build.mjs";
import { packRecordings } from "./recordings.mjs";

// The site's video slug (apps/api/app/video_reviews/storage.py) and article slug (schemas.py).
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const GUIDE_SLUG = /^[a-z0-9][a-z0-9-]{0,118}[a-z0-9]$/;
const CLOCK = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/;
// YouTube's limits: a title of 100 characters, a description of 5,000 bytes.
const TITLE_MAX = 100;
const DESCRIPTION_BYTES = 5000;
const NOTE_MAX = 200;
// The checklist key that marks a video on the site as one this command put there.
export const IMPORTED = "imported";
const THUMBNAILS = ["thumbnail.png", "thumbnail.jpg", "thumbnail.jpeg"];
const CAPTIONS = "zh-TW.srt";
const text = (value) => typeof value === "string" && value.trim().length > 0;

/** The chapters a description lists, one "00:00 title" per line; empty when it lists none. */
export function chaptersFrom(description) {
  const chapters = [];
  for (const line of String(description ?? "").split(/\r?\n/)) {
    const match = /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2})\s+(.+?)\s*$/.exec(line);
    if (match) chapters.push({ time: match[1], title: match[2] });
  }
  return chapters;
}

/** meta.json as the import uses it, or a UsageError listing everything wrong with it. */
export function readMeta(meta) {
  const problems = [];
  if (!SLUG.test(meta?.slug ?? "")) problems.push("slug: lower-case letters, digits and hyphens, at most 80");
  const titles = Array.isArray(meta?.titles) ? meta.titles : text(meta?.title) ? [meta.title] : [];
  if (titles.length < 1 || titles.length > 2 || titles.some((title) => !text(title) || [...title].length > TITLE_MAX || /[<>]/.test(title))) {
    problems.push(`title, or titles [a, b]: 1–${TITLE_MAX} characters without angle brackets`);
  }
  if (!text(meta?.description)) problems.push("description required");
  else if (Buffer.byteLength(meta.description) > DESCRIPTION_BYTES) problems.push(`description is ${Buffer.byteLength(meta.description)} bytes, YouTube takes ${DESCRIPTION_BYTES}`);
  const chapters = meta?.chapters === undefined ? chaptersFrom(meta?.description) : meta.chapters;
  if (!Array.isArray(chapters) || chapters.some((chapter) => !CLOCK.test(chapter?.time ?? "") || !text(chapter?.title))) problems.push('chapters: [{ time: "00:00", title }]');
  if (meta?.source_guide !== undefined && !GUIDE_SLUG.test(meta.source_guide)) problems.push("source_guide must be an article slug");
  if (meta?.category !== undefined && !VIDEO_CATEGORIES.includes(meta.category)) problems.push(`category must be one of ${VIDEO_CATEGORIES.join(", ")}`);
  if (meta?.note !== undefined && (!text(meta.note) || [...meta.note].length > NOTE_MAX)) problems.push(`note: 1–${NOTE_MAX} characters`);
  if (problems.length) throw new UsageError(`meta.json cannot be imported:\n  ${problems.join("\n  ")}`);
  return { slug: meta.slug, titles: titles.map((title) => title.trim()), description: meta.description, chapters, source_guide: meta.source_guide ?? null, category: meta.category ?? null, note: meta.note ?? null };
}

const rate = (value) => {
  const [top, bottom] = String(value ?? "").split("/").map(Number);
  return bottom ? top / bottom : top;
};

/**
 * Where the cut differs from what the pipeline makes (tools/video/assemble/plan.mjs): picture,
 * frame rate, sound and loudness. Each is said, none refuses the import: the owner decides.
 * Returns { seconds, problems }, the length from the picture.
 */
export function measureProblems(probe, loudness) {
  const problems = [];
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
  if (!video) return { seconds: 0, problems: ["no video stream"] };
  const fps = rate(video.r_frame_rate);
  const seconds = Number(video.duration) || Number(video.nb_read_packets) / fps || 0;
  if (video.codec_name !== "h264") problems.push(`video is ${video.codec_name}, the pipeline makes H.264`);
  if (video.width !== WIDTH || video.height !== HEIGHT) problems.push(`picture is ${video.width}×${video.height}, the pipeline makes ${WIDTH}×${HEIGHT}`);
  if (Math.abs(fps - FPS) > 0.01) problems.push(`${Number(fps.toFixed(3))} fps, the pipeline makes ${FPS}`);
  if (video.pix_fmt && video.pix_fmt !== "yuv420p") problems.push(`pixel format ${video.pix_fmt}`);
  if (!audio) problems.push("no audio stream");
  else {
    if (audio.codec_name !== "aac") problems.push(`audio is ${audio.codec_name}, the pipeline makes AAC`);
    if (Number(audio.sample_rate) !== 48000) problems.push(`audio at ${audio.sample_rate} Hz, the pipeline makes 48000`);
    if (audio.channels !== 2) problems.push(`${audio.channels} audio channel(s), the pipeline makes stereo`);
    // An AAC stream ends on its own block of 1,024 samples, a little past the last frame.
    if (Math.abs(Number(audio.duration) - seconds) > 0.1) problems.push(`sound lasts ${Number(audio.duration).toFixed(2)} s, picture ${seconds.toFixed(2)} s`);
  }
  if (loudness) {
    if (Math.abs(loudness.integrated - LOUDNESS.integrated) > LOUDNESS_TOLERANCE) problems.push(`loudness ${loudness.integrated} LUFS, the pipeline makes ${LOUDNESS.integrated} ± ${LOUDNESS_TOLERANCE}`);
    if (loudness.truePeak !== null && loudness.truePeak > LOUDNESS.truePeak + 0.5) problems.push(`true peak ${loudness.truePeak} dBFS, above ${LOUDNESS.truePeak}`);
  }
  return { seconds, problems };
}

/**
 * What the site is told about the video: a tutorial waiting at its final cut. The first
 * checklist item marks it as imported, so a later import may update it and nothing else.
 */
export function projectBody(meta) {
  return {
    title: meta.titles[0],
    stage: "final video approved",
    checklist: [
      { key: IMPORTED, label: "別的工具做好的成片", done: true },
      { key: "final_video_approved", label: "成片核准", done: false },
    ],
    format: "slides",
    ...(meta.source_guide ? { source_guide: meta.source_guide } : {}),
    // Filed on /admin/videos under it; left out, the owner files it on the page.
    ...(meta.category ? { category: meta.category } : {}),
  };
}

/** The final review, without its files: bound to the cut, carrying what the page shows. */
export function finalReview({ meta, sha256, seconds, problems, captions }) {
  const checks = problems.length ? `有 ${problems.length} 項跟產線規格不同` : "規格檢查全部通過";
  return {
    gate: "final",
    content_sha256: sha256,
    summary: `成片 ${formatClock(Math.round(seconds))}，別的工具做好後匯入；${checks}；沒有自動品管報告`,
    payload: {
      duration_seconds: seconds,
      ...(meta.titles.length > 1 ? { titles: meta.titles } : {}),
      checks: { ok: problems.length === 0, problems },
      chapters: meta.chapters,
      metadata: { "zh-TW": { title: meta.titles[0], description: meta.description } },
      imported: { note: meta.note, captions },
      // Another tool made it, not the worker: the owner decides at every gate (owner, 2026-10-17;
      // docs/videos/HANDS-OFF.md), whatever the site's switches say.
      hand_pushed: true,
    },
  };
}

/** The cut's streams and loudness, measured with ffprobe and ffmpeg. */
export async function measureCut(file, env = process.env) {
  const { ffmpeg, ffprobe } = await locateFfmpeg(env);
  const probe = JSON.parse((await runTool(ffprobe, probeArgs(file))).stdout);
  const loudness = parseEbur128((await runTool(ffmpeg, ebur128Args(file))).stderr);
  return { probe, loudness };
}

/** The 720p copy the review page plays, as review-push makes it. */
export async function encodePreview(source, target, env = process.env) {
  const { ffmpeg } = await locateFfmpeg(env);
  await runTool(ffmpeg, previewArgs("preview", source, target));
}

/**
 * Send one directory. Refuses a slug the site knows as a video it did not import, unless `force`.
 * Returns { slug, status, seconds, problems }: the final review's status on the site.
 */
export async function importLong({ from, workdir, env = process.env, home, force = false, client = null, measure = measureCut, encode = encodePreview, log = () => {} }) {
  const final = path.join(from, "final.mp4");
  const metaFile = path.join(from, "meta.json");
  for (const file of [final, metaFile]) if (!existsSync(file)) throw new UsageError(`${from} has no ${path.basename(file)}`);
  const meta = readMeta(JSON.parse(readFileSync(metaFile, "utf8")));
  const site = client ?? siteClient({ env, home });
  const known = await site.project(meta.slug);
  // A languages batch this command sent and the owner has not approved belongs to the old cut and
  // retains nothing: the new cut goes in, and `--languages` sends a batch that supersedes it.
  const ownBatch = (review) => review.gate === "languages" && review.status === "pending" && review.payload?.imported === true && review.payload?.hand_pushed === true;
  if (known?.reviews?.some((review) => review.payload?._final_renewal || (!ownBatch(review) && ["publish", "languages", "dubs"].includes(review.gate) && ["approved", "pending"].includes(review.status)))) {
    throw new UsageError(`${meta.slug} has downstream reviews or an owner renewal: stage a final-renewal candidate instead of importing over retained approvals`);
  }
  if (known?.reviews?.some(ownBatch)) log(`${meta.slug}: its pending languages batch belongs to the old cut; send --languages again after this import`);
  if (known && !force && !(known.checklist ?? []).some((item) => item.key === IMPORTED)) {
    throw new UsageError(`${meta.slug} is already on the site and was not imported: pick another slug, or pass --force to replace what it says`);
  }

  const { probe, loudness } = await measure(final, env);
  const { seconds, problems } = measureProblems(probe, loudness);
  const sha256 = await sha256File(final);
  const preview = path.join(resolveWorkdir({ flag: workdir, env, slug: meta.slug, home }), "review", `preview-${sha256.slice(0, 16)}.mp4`);
  if (!existsSync(preview)) {
    mkdirSync(path.dirname(preview), { recursive: true });
    log(`${meta.slug}: encode the 720p review copy`);
    await encode(final, preview, env);
  }

  await site.report(meta.slug, projectBody(meta));
  const files = [await upload(site, meta.slug, preview, "preview")];
  const thumbnail = THUMBNAILS.map((name) => path.join(from, name)).find((file) => existsSync(file));
  if (thumbnail) files.push(await upload(site, meta.slug, thumbnail, "thumbnail"));
  const captions = existsSync(path.join(from, CAPTIONS));
  if (captions) files.push(await upload(site, meta.slug, path.join(from, CAPTIONS), "captions_zh-TW"));
  const review = await site.submit(meta.slug, { ...finalReview({ meta, sha256, seconds, problems, captions }), files });
  log(`${meta.slug}: final review ${review.status}${problems.length ? `; ${problems.length} difference(s) from the pipeline's profile` : ""}`);
  return { slug: meta.slug, status: review.status, seconds, problems };
}

/**
 * `--drive-path`: where `npm run vdrive -- push-episode` put this video on Drive, the folder it
 * printed after "->" (<series>/<path>, under AI/備份/AI劇/). 奇聞檔案局 and 原來如此事務所 are made
 * locally and pushed that way since 2026-12, SHA-256 checked file by file, so the site keeps the
 * folder as the video's receipt and the host worker's backup skips the video instead of fetching
 * its package and copying it to Drive a second time (tools/video/automation/backup.mjs vdrivePath).
 */
export function drivePathProblem(drivePath) {
  const text = String(drivePath ?? "").trim().replaceAll("\\", "/");
  if (!text) return "--drive-path needs the folder vdrive push-episode printed, e.g. 奇聞檔案局/H/H14/製作檔/curio-h14";
  if (text.length > 500) return "--drive-path is longer than 500 characters";
  if (text.split("/").some((part) => part === "." || part === "..")) return "--drive-path may not hold . or ..";
  return null;
}

export async function recordVdrive({ slug, drivePath, env = process.env, home, client = null }) {
  const problem = drivePathProblem(drivePath);
  if (problem) throw new UsageError(problem);
  const site = client ?? siteClient({ env, home });
  return site.request("POST", `automation/backup/${slug}/vdrive`, { json: { path: String(drivePath).trim() } });
}

/** The slug of an import directory's meta.json, checked as the import checks it. */
export function importSlug(from) {
  const metaFile = path.join(from, "meta.json");
  if (!existsSync(metaFile)) throw new UsageError(`${from} has no meta.json`);
  return readMeta(JSON.parse(readFileSync(metaFile, "utf8"))).slug;
}

// The languages an imported video may carry besides zh-TW, in the panel's order: every one a
// video can carry (core/schema.mjs TARGET_LOCALES), en, ja and ko and the five the owner added on
// 2026-10-18 for 種田娶妻打天下 (docs/videos/LANGUAGES.md). Since 2026-10-20 the worker makes the
// five's captions and titles too; their dubs are still made only outside the pipeline. The files
// keep the site's short codes: es is Latin-American Spanish and pt Brazilian Portuguese.
export const IMPORT_LOCALES = Object.freeze(TARGET_LOCALES.filter((each) => each !== NARRATION_LOCALE));

// The audio types the review store takes for a dub track, as review-push sends them (review/sync.mjs DUB_TYPES).
const DUB_TYPES = { m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav" };
const PART_NAMES = { metadata: "標題說明", captions: "CC", dub: "配音" };
// A dub is laid over the cut it was timed to: a track longer or shorter than that belongs to another cut.
const DUB_TOLERANCE = 0.5;

/** The language files a directory holds: { <locale>: { metadata?, captions?, dub? } }, each { file, role, content_type }. */
export function languageFiles(from) {
  const found = {};
  for (const locale of IMPORT_LOCALES) {
    const parts = {};
    const description = path.join(from, `description.${locale}.txt`);
    if (existsSync(description)) parts.metadata = { file: description, role: `description_${locale}`, content_type: "text/plain" };
    const captions = path.join(from, `${locale}.srt`);
    if (existsSync(captions)) parts.captions = { file: captions, role: `captions_${locale}`, content_type: "application/x-subrip" };
    const format = Object.keys(DUB_TYPES).find((ext) => existsSync(path.join(from, `dub.${locale}.${ext}`)));
    if (format) parts.dub = { file: path.join(from, `dub.${locale}.${format}`), role: `dub_${locale}`, content_type: DUB_TYPES[format], format };
    if (Object.keys(parts).length) found[locale] = parts;
  }
  return found;
}

/** What is wrong with one language file, or null: a title and description as YouTube takes them, captions that are an SRT. */
export function languageFileProblem(part, bytes) {
  if (part === "dub") return null;
  const content = bytes.toString("utf8");
  if (part === "captions") return content.includes("-->") ? null : "no caption cues";
  const [title = "", ...rest] = content.split(/\r?\n/);
  const description = rest.join("\n").trim();
  if (!text(title) || [...title.trim()].length > TITLE_MAX || /[<>]/.test(title)) return `first line is the title: 1–${TITLE_MAX} characters without angle brackets`;
  if (!description) return "the description follows the title after a blank line";
  if (Buffer.byteLength(description) > DESCRIPTION_BYTES) return `description is ${Buffer.byteLength(description)} bytes, YouTube takes ${DESCRIPTION_BYTES}`;
  return null;
}

/** The batch's summary line: each language with what it carries, and what the owner does. */
export function languagesSummary(locales) {
  const said = Object.entries(locales).map(([locale, entry]) => `${locale} ${Object.entries(PART_NAMES).filter(([part]) => entry[part] === "ready").map(([, name]) => name).join("、")}`);
  const dubbed = Object.values(locales).some((entry) => entry.dub === "ready");
  return `語言：${said.join("；")}（匯入）。${dubbed ? "配音到 Studio「語言」上傳後按「已在 Studio 上傳配音」" : "沒有要你上傳的配音"}`;
}

/** The length of a dub track in seconds, read with ffprobe. */
export async function probeSeconds(file, env = process.env) {
  const { ffprobe } = await locateFfmpeg(env);
  const probe = JSON.parse((await runTool(ffprobe, probeArgs(file))).stdout);
  const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
  return Number(audio?.duration ?? probe.format?.duration) || 0;
}

/**
 * Send a directory's other languages as one languages batch (`import --languages`), for a video
 * this command imported. The batch belongs to the site's newest final cut, which must be the
 * directory's final.mp4: a dub is timed to one cut. Only the parts the owner ticked go; a part
 * ticked and not in the directory stays "working" on the page. The batch is hand-pushed, so it
 * waits for the owner, who fetches the tracks from its card for Studio and approves.
 * Returns { slug, status, locales, unticked, missing }.
 */
export async function importLanguages({ from, workdir, env = process.env, home, force = false, client = null, probe = probeSeconds, log = () => {} }) {
  const final = path.join(from, "final.mp4");
  const metaFile = path.join(from, "meta.json");
  for (const file of [final, metaFile]) if (!existsSync(file)) throw new UsageError(`${from} has no ${path.basename(file)}`);
  const meta = readMeta(JSON.parse(readFileSync(metaFile, "utf8")));
  const site = client ?? siteClient({ env, home });
  const known = await site.project(meta.slug);
  // A drama Short (tools/video/shorts import and push) carries its episode's languages the same way.
  const takes = known && ((known.checklist ?? []).some((item) => item.key === IMPORTED) || known.shorts_line === "drama");
  if (!takes) throw new UsageError(`${meta.slug} was not imported by this command, nor is it a drama Short; import its cut first`);
  // --force is the way back for a package sent before its languages (e032 and e034 of zhong-tian, 2026-11-01): the
  // batch goes in, and `--publish` sent again afterwards names it, so the newest package comes after the batch again.
  if (publishSent(known) && !force) throw new UsageError(`${meta.slug}: an upload package was already sent; a languages batch after it would not match it (docs/videos/COMPILATIONS.md). To repair a package sent before its languages, pass --force and send --publish again once the owner approves the batch`);
  if (publishSent(known)) log(`${meta.slug}: an upload package was sent before this batch; after the owner approves the batch, send --publish again so the package comes after it`);
  const current = (known.reviews ?? []).find((review) => review.gate === "final" && !review.subject);
  const sha256 = await sha256File(final);
  if (!current || current.content_sha256 !== sha256 || !["pending", "approved"].includes(current.status)) {
    throw new UsageError(`${meta.slug}: the site's newest final cut is not this directory's final.mp4${current ? ` (it is ${current.content_sha256.slice(0, 12)}…, ${current.status})` : ""}; import the cut first`);
  }
  const chosen = known.locales ?? {};
  const found = languageFiles(from);
  const unticked = [];
  const missing = [];
  const send = [];
  for (const locale of IMPORT_LOCALES) {
    for (const part of Object.keys(PART_NAMES)) {
      const file = found[locale]?.[part];
      if (!chosen[locale]?.[part]) {
        if (file) unticked.push(`${locale} ${part}`);
        continue;
      }
      if (!file) missing.push(`${locale} ${part}`);
      else send.push({ locale, part, ...file });
    }
  }
  if (!send.length) throw new UsageError(`${meta.slug}: nothing to send: ${missing.length ? `the owner ticked ${missing.join(", ")} and ${from} has none of them` : "the owner ticked no language part on the panel"}`);
  const problems = [];
  const seconds = Number(current.payload?.duration_seconds) || 0;
  for (const item of send) {
    const problem = item.part === "dub"
      ? await (async () => {
        const length = await probe(item.file, env);
        return seconds && Math.abs(length - seconds) > DUB_TOLERANCE ? `lasts ${length.toFixed(2)} s, the cut ${seconds.toFixed(2)} s` : null;
      })()
      : languageFileProblem(item.part, readFileSync(item.file));
    if (problem) problems.push(`${path.basename(item.file)}: ${problem}`);
  }
  if (problems.length) throw new UsageError(`${meta.slug}: language files cannot be sent:\n  ${problems.join("\n  ")}`);

  const files = [];
  const locales = {};
  for (const item of send) {
    const sent = { ...(await upload(site, meta.slug, item.file, item.role)), content_type: item.content_type };
    files.push(sent);
    const entry = (locales[item.locale] ??= {});
    entry[item.part] = "ready";
    if (item.part === "dub") Object.assign(entry, { file: path.basename(item.file), format: item.format, file_role: item.role, sha256: sent.sha256 });
  }
  const source = { final: { review_id: current.id, content_sha256: current.content_sha256 } };
  // The batch is bound to the bytes of what it names: the cut and every file sent.
  const manifest = path.join(resolveWorkdir({ flag: workdir, env, slug: meta.slug, home }), "review", `languages-import-${sha256.slice(0, 16)}.json`);
  mkdirSync(path.dirname(manifest), { recursive: true });
  writeFileSync(manifest, `${JSON.stringify({ source, locales, files: files.map(({ role, sha256: sha }) => ({ role, sha256: sha })) }, null, 2)}\n`);
  const review = await site.submit(meta.slug, {
    gate: "languages",
    content_sha256: await sha256File(manifest),
    summary: languagesSummary(locales),
    payload: { locales, source, imported: true, hand_pushed: true },
    files,
  });
  log(`${meta.slug}: languages batch ${review.status} (${Object.keys(locales).join(", ")})`);
  return { slug: meta.slug, status: review.status, locales, unticked, missing };
}

// The site reads a publish review's own files for a language when the languages batch came before
// it (apps/api/app/video_youtube/language_package.py compose); a batch sent after it must carry a
// source manifest and metadata this command does not make, and the package would be refused.
const publishSent = (known) => (known?.reviews ?? []).some((review) => review.gate === "publish" && ["pending", "approved"].includes(review.status));
// YouTube's limits for what the package sets besides the text: tags, and a thumbnail of 2 MB.
const TAGS_MAX = 10;
const TAGS_CHARS = 500;
const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
// A drama's shots and music are generated: disclosed, as the pipeline does (qa/checks.mjs disclosureDecision).
const DRAMA_DISCLOSURE = "a drama: AI-generated shots and music are always disclosed";

/**
 * What meta.json says for the upload package besides the title and description: tags, YouTube's
 * category id, the made-for-kids and synthetic-media answers. A drama is disclosed unless it says
 * otherwise; any other video has to say. Returns the fields, or a list of problems.
 */
export function publishFields(raw, meta) {
  const problems = [];
  const tags = raw?.tags ?? [];
  if (!Array.isArray(tags) || tags.some((tag) => !text(tag)) || tags.length > TAGS_MAX || tags.join(",").length > TAGS_CHARS) problems.push(`tags: at most ${TAGS_MAX} words, ${TAGS_CHARS} characters together`);
  if (raw?.category_id !== undefined && !/^\d+$/.test(String(raw.category_id))) problems.push("category_id is YouTube's number, 24 for entertainment");
  if (raw?.made_for_kids !== undefined && typeof raw.made_for_kids !== "boolean") problems.push("made_for_kids: true or false");
  if (raw?.caption_tag !== undefined && typeof raw.caption_tag !== "boolean") problems.push("caption_tag: true or false");
  let synthetic = raw?.contains_synthetic_media;
  let reason = typeof raw?.disclosure_reason === "string" ? raw.disclosure_reason : "";
  if (synthetic === undefined && meta.category === "drama") [synthetic, reason] = [true, reason || DRAMA_DISCLOSURE];
  if (typeof synthetic !== "boolean") problems.push("contains_synthetic_media: true or false, YouTube asks whether realistic people, events or places were generated");
  return {
    problems,
    fields: {
      tags: Array.isArray(tags) ? tags.map((tag) => String(tag).trim()) : [],
      ...(raw?.category_id !== undefined ? { category_id: String(raw.category_id) } : {}),
      made_for_kids: raw?.made_for_kids === true,
      contains_synthetic_media: synthetic === true,
      disclosure_reason: reason,
      ...(raw?.caption_tag === false ? { caption_tag: false } : {}),
    },
  };
}

// What the site takes beside a package's own files (apps/api/app/video_reviews/schemas.py
// MAX_CLIP_FILES), and the clip name a role keeps: clip_ and 1–35 more characters.
export const MAX_CLIPS = 120;
const CLIP_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,34}$/;

/**
 * The clips a package carries: every <name>.mp4 directly in `dir`, by name, as
 * { file, role: "clip_<name>", content_type }. `dir` given and missing is a mistake; the default
 * <from>/clips may be absent (a video with no shots to keep). Returns { clips, problems }.
 */
export function clipFiles(dir, { required = false } = {}) {
  if (!dir || !existsSync(dir)) return { clips: [], problems: required ? [`--clips ${dir} does not exist`] : [] };
  const problems = [];
  const clips = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.toLowerCase().endsWith(".mp4") || !statSync(path.join(dir, name)).isFile()) continue;
    const stem = name.slice(0, -4);
    if (!CLIP_NAME.test(stem)) problems.push(`clips/${name}: a clip's name is 1–35 letters, digits, - or _`);
    else clips.push({ file: path.join(dir, name), role: `clip_${stem}`, content_type: "video/mp4" });
  }
  if (clips.length > MAX_CLIPS) problems.push(`${dir} holds ${clips.length} clips; the site takes ${MAX_CLIPS}`);
  return { clips, problems };
}

/** A description.<l>.txt as the package's localization: { title, description }. */
const localization = (bytes) => {
  const [title, ...rest] = bytes.toString("utf8").replace(/\r\n/g, "\n").split("\n");
  return { title: title.trim(), description: rest.join("\n").trim() };
};

/**
 * Send a directory's upload package (`import --publish`), the publish gate the pipeline's
 * `package` and `review-push --gate publish` make: once the owner approves it, the video's card
 * reaches 「可以上架」 and 「送到 YouTube」 sends it like any other (docs/videos/COMPILATIONS.md).
 * The site's newest final cut must be the directory's final.mp4 and approved, and the package
 * carries the language parts the owner ticked from the same files `--languages` sends: a title
 * and description is required, captions and dubs the folder lacks are said as skipped. Send it
 * after the languages batch, never before. Hand-pushed: it waits for the owner. The episode's
 * per-shot clips (clipFiles: `clips`, else <from>/clips) go with it as clip_<name> files, for the
 * host's Drive backup, unless the site already approved this very package without them. So do
 * the episode's line-by-line recordings (recordings.mjs: `recordings`, else the clips folder's
 * parent, <from> itself for <from>/clips, when it has audio/ or audio-<l>/), as recording_<locale> wavs and a
 * recordings_manifest; metadata.json names the manifest, so a package sent again with them is a new review.
 * And its build data (build.mjs, from the same workdir): cut/*.log, music/, first-frames/ and the edit
 * table (an edit*.json there, or `edit`), as build_* files and kf_<name> keyframes; metadata.json names
 * them by one digest. What a drama episode should have and lacks is logged, never refused.
 * Returns { slug, status, locales, skipped, clips, recordings, build, missing }: what was sent and what was not found.
 */
export async function importPublish({ from, workdir, clips: clipsDir = null, recordings: recordingsDir = null, edit = null, env = process.env, home, client = null, probe = probeSeconds, log = () => {} }) {
  const final = path.join(from, "final.mp4");
  const metaFile = path.join(from, "meta.json");
  for (const file of [final, metaFile]) if (!existsSync(file)) throw new UsageError(`${from} has no ${path.basename(file)}`);
  const raw = JSON.parse(readFileSync(metaFile, "utf8"));
  const meta = readMeta(raw);
  const thumbnail = THUMBNAILS.map((name) => path.join(from, name)).find((file) => existsSync(file));
  const problems = [];
  if (!thumbnail) problems.push(`no ${THUMBNAILS.join(" or ")}`);
  else if (statSync(thumbnail).size > THUMBNAIL_MAX_BYTES) problems.push(`${path.basename(thumbnail)} is ${statSync(thumbnail).size} bytes, YouTube takes ${THUMBNAIL_MAX_BYTES}`);
  const { problems: fieldProblems, fields } = publishFields(raw, meta);
  problems.push(...fieldProblems.map((problem) => `meta.json ${problem}`));
  const { clips, problems: clipProblems } = clipFiles(clipsDir ?? path.join(from, "clips"), { required: clipsDir !== null });
  problems.push(...clipProblems);
  if (recordingsDir !== null && !existsSync(recordingsDir)) problems.push(`--recordings ${recordingsDir} does not exist`);
  // The recordings sit beside the clips folder: --clips DIR's parent, or <from> for <from>/clips.
  const episodeDir = recordingsDir ?? (clipsDir ? path.dirname(clipsDir) : from);
  const packed = episodeDir && !problems.length ? packRecordings(episodeDir, path.join(resolveWorkdir({ flag: workdir, env, slug: meta.slug, home }), "review", "recordings")) : { files: [], problems: [] };
  problems.push(...packed.problems.map((problem) => `recordings: ${problem}`));
  if (recordingsDir !== null && !packed.files.length && !packed.problems.length) problems.push(`--recordings ${recordingsDir} has no audio/ or audio-<locale>/ with wav files`);
  const build = buildFiles(episodeDir, { edit });
  problems.push(...build.problems.map((problem) => `build data: ${problem}`));
  if (problems.length) throw new UsageError(`${meta.slug}: the upload package cannot be made:\n  ${problems.join("\n  ")}`);

  const site = client ?? siteClient({ env, home });
  const known = await site.project(meta.slug);
  if (!known || !(known.checklist ?? []).some((item) => item.key === IMPORTED)) throw new UsageError(`${meta.slug} was not imported by this command; import its cut first`);
  const current = (known.reviews ?? []).find((review) => review.gate === "final" && !review.subject);
  const sha256 = await sha256File(final);
  if (!current || current.content_sha256 !== sha256 || current.status !== "approved") {
    throw new UsageError(`${meta.slug}: the upload package needs this directory's final.mp4 approved as the site's newest final cut${current ? ` (the site has ${current.content_sha256.slice(0, 12)}…, ${current.status})` : ""}`);
  }
  const batch = (known.reviews ?? []).find((review) => review.gate === "languages" && !review.subject && ["pending", "approved"].includes(review.status));
  // Languages first, then the package: a batch sent after it cannot be read with it, and without a batch the site
  // never counts the ticked languages as made, so the video is neither ready to upload nor backed up.
  if (!known.locales_decided_at && !Object.keys(known.locales ?? {}).length) throw new UsageError(`${meta.slug}: the owner has not chosen its languages on /admin/videos yet; send the upload package after they do and after --languages`);
  const foreign = Object.values(known.locales ?? {}).some((parts) => parts && (parts.metadata || parts.captions || parts.dub));
  if (foreign && !batch) throw new UsageError(`${meta.slug}: send the languages batch first (import --from DIR --languages), then the upload package (docs/videos/COMPILATIONS.md)`);
  if (batch?.status === "pending") log(`${meta.slug}: its languages batch still waits for the owner; the package carries the same files`);

  const chosen = known.locales ?? {};
  const found = languageFiles(from);
  const localizations = {};
  const skipped = { captions: {}, dub: {} };
  const send = [];
  const seconds = Number(current.payload?.duration_seconds) || 0;
  for (const locale of IMPORT_LOCALES) {
    const ticked = chosen[locale] ?? {};
    const files = found[locale] ?? {};
    if (ticked.metadata) {
      const problem = files.metadata ? languageFileProblem("metadata", readFileSync(files.metadata.file)) : `no description.${locale}.txt`;
      if (problem) problems.push(`${locale} title and description: ${problem}`);
      else localizations[locale] = localization(readFileSync(files.metadata.file));
    }
    if (ticked.captions) {
      const problem = files.captions ? languageFileProblem("captions", readFileSync(files.captions.file)) : null;
      if (problem) problems.push(`${locale}.srt: ${problem}`);
      else if (files.captions) send.push(files.captions);
      else skipped.captions[locale] = `${from} has no ${locale}.srt`;
    }
    if (ticked.dub) {
      if (!files.dub) skipped.dub[locale] = `${from} has no dub.${locale} track`;
      else {
        const length = await probe(files.dub.file, env);
        if (seconds && Math.abs(length - seconds) > DUB_TOLERANCE) problems.push(`${path.basename(files.dub.file)}: lasts ${length.toFixed(2)} s, the cut ${seconds.toFixed(2)} s`);
        else send.push(files.dub);
      }
    }
  }
  if (problems.length) throw new UsageError(`${meta.slug}: the upload package cannot be made:\n  ${problems.join("\n  ")}`);

  const metadata = {
    title: meta.titles[0],
    description: meta.description,
    ...fields,
    default_language: NARRATION_LOCALE,
    final_sha256: sha256,
    chapters: meta.chapters,
    localizations,
    // The batch this package follows: a package sent again after a repaired batch (--languages --force) differs
    // from the one before it, so the site takes it as a new review instead of answering with the old one.
    ...(batch?.id ? { languages_review_id: String(batch.id) } : {}),
    // The recordings this package carries for the Drive backup (recordings.mjs), by their manifest.
    ...(packed.files.length ? { recordings_sha256: await sha256File(packed.files[0].file) } : {}),
    // And its build data (build.mjs): one digest over the logs, cues, edit table and first frames.
    ...(build.files.length || build.firstFrames.length ? { build_sha256: buildDigest([...build.files, ...build.firstFrames]) } : {}),
    // The site checks the package against the panel as it is now (language_package.py compose).
    ...(known.locales_decided_at || Object.keys(chosen).length ? { language_choice: chosen } : {}),
    ...(Object.keys(skipped.captions).length ? { skipped_caption_locales: skipped.captions } : {}),
    ...(Object.keys(skipped.dub).length ? { skipped_dub_locales: skipped.dub } : {}),
  };
  const file = path.join(resolveWorkdir({ flag: workdir, env, slug: meta.slug, home }), "review", `publish-import-${sha256.slice(0, 16)}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(metadata, null, 2)}\n`);

  // An approved package with this metadata.json is what the site answers with, as it is: clips
  // sent now would be named by no review and dropped from the store (docs/videos/BACKUP.md).
  const metadataSha256 = await sha256File(file);
  const settled = (known.reviews ?? []).find((review) => review.gate === "publish" && !review.subject && review.status === "approved" && review.content_sha256 === metadataSha256);
  const carried = settled ? [] : clips;
  const recorded = settled ? [] : packed.files;
  const built = settled ? [] : [...build.files, ...build.firstFrames];
  if (settled && clips.length && !(settled.files ?? []).some((each) => String(each.role).startsWith("clip_"))) {
    log(`${meta.slug}: this upload package is already approved without clips; the ${clips.length} clip(s) are not sent (docs/videos/BACKUP.md §匯入的影片)`);
  }
  const captions = existsSync(path.join(from, CAPTIONS));
  const items = [
    { id: "files", ok: true, detail: `final.mp4, ${path.basename(thumbnail)}${captions ? `, ${CAPTIONS}` : ""} and ${send.length} language file(s)${carried.length ? `; ${carried.length} clip(s) for the Drive backup` : ""}` },
    { id: "descriptions", ok: true, detail: `zh-TW${Object.keys(localizations).length ? ` and ${Object.keys(localizations).join(", ")}` : ""}` },
    { id: "captions", ok: true, detail: `${captions ? "zh-TW" : "no zh-TW captions"}${send.some((each) => each.role.startsWith("captions_")) ? ` and ${send.filter((each) => each.role.startsWith("captions_")).map((each) => each.role.slice(9)).join(", ")}` : ""}`, ...(Object.keys(skipped.captions).length ? { warnings: Object.entries(skipped.captions).map(([locale, why]) => `${locale}: ${why}`) } : {}) },
    { id: "disclosure", ok: true, detail: `${fields.contains_synthetic_media ? "tick altered or synthetic content" : "no disclosure needed"}${fields.disclosure_reason ? `: ${fields.disclosure_reason}` : ""}` },
  ];
  const sent = [{ ...(await upload(site, meta.slug, file, "metadata")), content_type: "application/json" }];
  sent.push(await upload(site, meta.slug, final, "final"));
  sent.push(await upload(site, meta.slug, thumbnail, "thumbnail"));
  if (captions) sent.push(await upload(site, meta.slug, path.join(from, CAPTIONS), "captions_zh-TW"));
  for (const item of send) sent.push({ ...(await upload(site, meta.slug, item.file, item.role)), content_type: item.content_type });
  for (const item of carried) sent.push({ ...(await upload(site, meta.slug, item.file, item.role)), content_type: item.content_type });
  if (carried.length) log(`${meta.slug}: ${carried.length} clip(s) sent with the package for the Drive backup`);
  for (const item of recorded) sent.push({ ...(await upload(site, meta.slug, item.file, item.role)), content_type: item.content_type });
  const fittedSent = recorded.filter((item) => item.role.startsWith("recording_fit-")).length;
  if (recorded.length) log(`${meta.slug}: ${recorded.length - 1 - fittedSent} locale(s) of line recordings${fittedSent ? ` and ${fittedSent} fitted folder(s)` : ""} sent with the package for the Drive backup`);
  for (const item of built) sent.push({ ...(await upload(site, meta.slug, item.file, item.role)), content_type: item.content_type });
  if (built.length) log(`${meta.slug}: build data sent with the package for the Drive backup: ${build.counts.logs} log(s), ${build.counts.music} music cue(s), ${build.counts.edit} edit table(s), ${build.counts.firstFrames} first frame(s)`);
  // A drama episode (one with clips) whose workdir lacks part of its build data: said, not refused.
  const lacking = clips.length && !settled ? missingBuild(build.counts) : [];
  if (lacking.length) log(`${meta.slug}: no ${lacking.join(", ")} in ${episodeDir}; the Drive backup will not have them (docs/videos/BACKUP.md §匯入的影片)`);
  const review = await site.submit(meta.slug, {
    gate: "publish",
    content_sha256: sent[0].sha256,
    summary: `上傳包 ${items.length} 項齊全（匯入）：請確認可以上架`,
    payload: {
      package: { ok: true, final_sha256: sha256, items },
      minutes: seconds ? Math.round((seconds / 60) * 10) / 10 : null,
      chapters: meta.chapters.length,
      locales: [NARRATION_LOCALE, ...Object.keys(localizations)],
      zh: { title: metadata.title, description: metadata.description, tags: metadata.tags },
      disclosure: { synthetic: fields.contains_synthetic_media, reason: fields.disclosure_reason },
      checklist: [],
      ...(carried.length ? { clips: carried.length } : {}),
      ...(recorded.length ? { recordings: recorded.length - 1 } : {}),
      ...(built.length ? { build: { ...build.counts } } : {}),
      imported: true,
      hand_pushed: true,
    },
    files: sent,
  });
  log(`${meta.slug}: upload package ${review.status} (zh-TW${Object.keys(localizations).length ? `, ${Object.keys(localizations).join(", ")}` : ""})`);
  return { slug: meta.slug, status: review.status, locales: Object.keys(localizations), skipped, clips: carried.length, recordings: recorded.length, build: built.length ? { ...build.counts } : null, missing: lacking };
}
