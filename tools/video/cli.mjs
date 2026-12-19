#!/usr/bin/env node
// The automated YouTube video pipeline, one subcommand per stage (docs/videos/DESIGN.md).
//
// The core commands live in ./core. Media stages live in their own directories and are built by
// their own tickets; until one exists, its command says which ticket builds it and exits with
// the "missing tool" code, so an agent following `status` knows the gap is expected.
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { tidiedNote } from "./automation/tidy.mjs";
import { approve, GATES } from "./core/approvals.mjs";
import { inspectStartedStoryMigration, migrateStartedStoryLexicon } from "./core/lexicon-migration.mjs";
import { applyStoryLexiconRevision, inspectStoryLexiconRevision } from "./core/lexicon-revision.mjs";
import { pullDriveLexicon } from "./core/lexicon-store.mjs";
import { NARRATIVE_REVIEW, narrativeRecord, panelPayload, panelQuestions, panelVerdict } from "./core/narrative.mjs";
import { atomicWrite, docDir, readJson, resolveWorkdir, ROOT, UsageError } from "./core/paths.mjs";
import { estimateTimeline } from "./core/timeline.mjs";
import { eachLine, LINE_ID } from "./core/schema.mjs";
import { StageError, runCaptions } from "./core/stages.mjs";
import { narrativeHash, writeScreenplay } from "./core/screenplay.mjs";
import { askOpeningReview, OPENING_PACKET, OPENING_PERSONAS, OPENING_REVIEW, openingPacket, openingReviewProblems, openingReviewRecord, sessionVerdicts } from "./core/opening-review.mjs";
import { lintProject, loadProject, pipelineStatus } from "./core/state.mjs";

// `incomplete`: a STOP file ended the stage before it finished. What it made so far is kept and a
// rerun continues, but nothing it was to write is current yet, so a caller must not move on.
export const EXIT = { ok: 0, lint: 1, usage: 2, owner: 3, external: 4, missing: 5, incomplete: 6 };

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Stage commands built outside the core: command -> [directory, ticket that builds it].
export const AREAS = {
  login: ["tts", "2026-09-24-video-tts-azure"],
  tts: ["tts", "2026-09-24-video-tts-azure"],
  audition: ["tts", "2026-09-24-video-tts-azure"],
  "minimax-quota": ["tts", "2026-11-12-add-minimax-speech-as-a-third"],
  "check-audio": ["tts", "2026-09-24-video-audio-check"],
  render: ["render", "2026-09-24-video-render-slides"],
  assemble: ["assemble", "2026-09-24-video-assemble-package"],
  review: ["review", "2026-09-24-video-assemble-package"],
  "review-push": ["review", "2026-09-25-video-tool-pushes-reviews-and-pulls"],
  "review-pull": ["review", "2026-09-25-video-tool-pushes-reviews-and-pulls"],
  "review-files": ["review", "2026-10-26-video-tool-token-downloads-a-video"],
  "i18n-sheet": ["i18n", "2026-09-24-video-captions-i18n"],
  "i18n-merge": ["i18n", "2026-09-24-video-captions-i18n"],
  package: ["package", "2026-09-24-video-assemble-package"],
  dub: ["dubs", "2026-09-26-video-dubs-command"],
  "youtube-sync": ["youtube", "2026-09-24-video-youtube-sync"],
  qa: ["qa", "2026-09-26-video-hands-off-qa"],
  auto: ["automation", "2026-09-25-video-auto-orchestrator-one-command-that"],
  tidy: ["automation", "2026-09-28-video-story-tidy-finished"],
  restyle: ["automation", "2026-09-29-video-storytelling-prompts"],
  restore: ["automation", "2026-11-03-restore-a-purged-video-from-drive"],
  // The drama format's media stages (docs/videos/DRAMA.md).
  look: ["media", "2026-09-26-video-drama-look-keyframes"],
  keyframes: ["media", "2026-09-26-video-drama-look-keyframes"],
  clips: ["media", "2026-09-26-video-drama-clips-music"],
  music: ["media", "2026-09-26-video-drama-clips-music"],
  "media-status": ["media", "2026-09-26-video-drama-media-client"],
  // Stock photos for an illustrated video's slides, with the credit each vendor asks for
  // (docs/videos/ILLUSTRATED.md §圖庫照片).
  stock: ["media", "2026-10-05-stock-photo-slides-and-attribution"],
  // A binge series' compilation: the episodes' cuts joined with chapter cards (docs/videos/BINGE.md).
  compile: ["compile", "2026-09-27-video-binge-compile"],
  "production-check": ["production", "ten-drama-animation-production"],
  "production-build": ["production", "ten-drama-animation-production"],
  branding: ["branding", "2026-09-30-video-channel-branding"],
  // A long video finished by another tool, sent to /admin/videos for its final review.
  import: ["import", "2026-09-28-video-tool-import-a-finished-long"],
  // Stop RunPod pods nobody is using; the video worker runs it after every auto round.
  "runpod-reap": ["runpod", "2026-10-30-runpod-pod-broker"],
};

const HELP = `Automated YouTube video pipeline (docs/videos/DESIGN.md)

Usage: node tools/video/cli.mjs <command> [options]

  status   --slug S [--workdir D]                  where the video is, and the next command
  lint     --slug S | --file F [--json]            check video.json, brief.md, dictionary, YouTube limits
  ids      [--count N] [--slug S]                  fresh line ids that are not in use
  approve  --slug S --gate outline|script|look|storyboard|audio|final|publish [--workdir D] [--note T]
                                                   record the owner's approval of the file as it is now
  opening-review --slug S [--record F --author A | --ask | --check] [--workdir D]
                                                   the strict first-300-seconds review of 原來如此, 奇聞 and brand stories:
                                                   writes the packet; --record takes three subagents' answers, --ask the site's model; tts waits for it
  narrative --slug S [--answers F] [--workdir D] [--json]
                                                   the storytelling panel (script-writing.md §故事主線與鉤子): without --answers it
                                                   prints the narration and its ten yes-or-no questions for a blind reader; with
                                                   --answers it records the verdict and exits 1 while a required question is "no"
  script   --slug S                                write docs/videos/<slug>/script.md, the screenplay a series episode's owner reads
  story-lexicon-migrate --slug S [--workdir D] [--apply] [--json]
                                                   pin a story started before per-story dictionaries that has no narration yet
                                                   (docs/videos/story-lexicon-migration.md); without --apply it only prints each
                                                   precondition and the snapshot SHA-256; exits 1 when refused
  lexicon-pull [--from F]                          merge the Drive lexicon pulled by npm run vdrive -- pull-rules (or F) into
                                                   docs/videos/lexicon.json: Drive's readings win, terms only here are kept and
                                                   listed for push-rule; exits 1 when the Drive copy does not validate
  story-lexicon-revise --slug S [--workdir D] [--proposal SHA]... [--review F] [--apply] [--json]
                                                   review a story's pronunciation proposals (docs/videos/story-lexicon-revision.md):
                                                   without --review it lists them and prints a receipt to fill in; with --review it
                                                   checks the receipt, and --apply publishes the reviewed dictionary; exits 1 when refused
  review-push --slug S [--gate G | --report-only] [--manual-review]
                                                   report and submit; --manual-review requires --gate final and keeps QA from auto-approving it
  review-pull --slug S [--gate G]                  record the owner's decisions made on /admin/videos
  review-files --slug S (--out D | --dry-run) [--gate G]...
                                                   copy the files of the video's pending and approved reviews from the site to
                                                   D/<gate>/<role>.<ext>, each checked against its SHA-256 (docs/videos/IMPORT.md)
  captions --slug S [--workdir D]                  caption files for every current locale
  i18n-sheet --slug S [--locale L,L]               a translation worksheet per locale, in the work directory
  i18n-merge --slug S [--locale L,L]               write i18n/<locale>.json from filled worksheets, hashes included
  qa       --slug S [--workdir D]                  the eleven checks of the finished cut, written to review/qa.json (docs/videos/HANDS-OFF.md)
  auto [--once]                                    run the pipeline from the settings on /admin/videos (docs/videos/AUTOMATION.md)
  runpod-reap [--json]                             ask the site to stop RunPod pods that are idle, past the longest run or the monthly cap
  tidy [--dry-run] [--workdir D]                   clear the work files of the oldest video finished $VIDEO_TIDY_DAYS (7) days ago;
                                                   auto does this once a round, --dry-run only lists what would go
  restore --slug S [--dry-run] [--workdir D]       bring a video the host cleared back from Google Drive (docs/videos/BACKUP.md §還原)
  restyle --slug S [--dry-run]                     retell a worker's video in the storytelling register (docs/videos/ILLUSTRATED.md);
                                                   --dry-run only measures the script

  login [--name N] [--paste | --token-file F] [--colab] [--runpod]  pair with the site: allow the printed code on the admin card
  audition --text-file F [--voices V] [--style T] [--slug S] [--workdir D]
                                                   compare voices; A01/B18 pilot samples require their exact budgeted --slug
  minimax-quota [--json]                           what is left of the owner's MiniMax M Plan (speech, images, video), as MiniMax reports it
  check-audio --slug S [--locale L] [--threshold 0.5] [--force] [--second-opinion "PROGRAM ARGS"]  transcribe every line; Jev judges the ones that differ; a second transcriber rechecks what Jev doubts
  dub --slug S [--locale en,ja,ko] [--format m4a|mp3|wav] [--dry-run] [--redo F [--keep-fitting]] [--line-by-line] [--force] [--style T]
                                                   a YouTube audio track per locale: the translation read by the
                                                   narration voice, laid into the slide windows (docs/videos/DUBS.md)
  tts, review, render, assemble, package, youtube-sync
                                                   media stages, each built by its own ticket
  look, keyframes, clips, music, media-status      the drama format's generation stages (docs/videos/DRAMA.md)
  stock search --query Q [--provider pexels|pixabay] [--orientation landscape|portrait|square] [--per-page N] [--page N] [--slug S] [--json]
                                                   stock photo candidates with the credit each vendor asks for; nothing is downloaded
  stock fetch --slug S --provider P --id N [--workdir D] [--json]
                                                   the photo into <workdir>/stock/ and its credit into video.json assets[] (docs/videos/ILLUSTRATED.md)
  clips import --slug S --shot ID --file MP4 --provider hailuo-web|kling-mcp|external [--plan P] [--credits N] [--usd N] [--note T] [--judge] [--force]
                                                   bring in a clip made outside the pipeline: checked like a bought take, booked in the ledger
  branding [--install DIR | --pull] [--series sothatswhy] [--workdir D] [--dry-run] [--json]
                                                   inspect or install a fixed intro/outro package for new long videos;
                                                   --pull fetches the one the site's worker uses (docs/videos/BRANDING.md)
  assemble --slug S [--workdir D] [--adopt-branding] [--intro-after-condensation]
                                                   explicitly add current branding to an existing unapproved cut;
                                                   or move a not-uploaded narrated cut's intro after chapter 1
  render --slug S [--workdir D] [--adopt-watermark]
                                                   explicitly draw an existing unapproved cut with the channel mark (docs/videos/WATERMARK.md)
  compile --slug <series>-full [--workdir D] [--force] [--dry-run] [--adopt-branding]
                                                   join a binge series' cleared episodes into its compilation, with
                                                   chapter cards, merged captions and chapters (docs/videos/BINGE.md)
  production-check [--slug S,S]                   check source-bound director plans, all episodes and cast
  production-build [--slug S,S] [--out DIR]        build pending review bundles, audition text and a local storyboard viewer; no generation
  import --from DIR [--workdir D] [--force]        a long video another tool finished (final.mp4, meta.json, optional
                                                   zh-TW.srt and thumbnail.png): reported to /admin/videos with its final cut;
                                                   then --languages, and --publish [--clips DIR] once the cut is approved: the
                                                   upload package, with every <shot>.mp4 of DIR (default <from>/clips) for the
                                                   host's full-tier Drive backup (docs/videos/BACKUP.md)

--workdir defaults to $VIDEO_WORKDIR, then ~/mokaair-work/videos; a video's files go in <workdir>/<slug>/, outside the repository.
Exit codes: 0 ok, 1 lint or check failed, 2 usage, 3 needs the owner, 4 external service, 5 tool missing,
6 stopped by a STOP file before finishing (tts, check-audio, dub; a rerun continues).
`;

function parse(args, options) {
  return parseArgs({ args, options, allowPositionals: false, strict: true }).values;
}

function printProblems(out, label, problems) {
  for (const problem of problems) out.write(`${label} ${problem.path || "(file)"}: ${problem.message}\n`);
}

// The working lexicon (docs/videos/lexicon.json) takes the Drive copy `npm run vdrive -- pull-rules` left.
async function cmdLexiconPull(args, ctx) {
  const values = parse(args, { from: { type: "string" } });
  let result;
  try { result = pullDriveLexicon(ctx.root, values.from ? { source: path.resolve(values.from) } : {}); }
  catch (error) {
    if (error.code === "DRIVE_LEXICON_NOT_PULLED") throw new UsageError("no pulled Drive lexicon: run npm run vdrive -- pull-rules common first");
    if (error instanceof SyntaxError || error.problems) { ctx.stdout.write(`${error.message}
`); return EXIT.lint; }
    throw error;
  }
  ctx.stdout.write(`${path.relative(ctx.root, result.file)}: ${result.added.length} added, ${result.changed.length} changed from Drive
`);
  if (result.localOnly.length) {
    ctx.stdout.write(`${result.localOnly.length} terms are only here, not on Drive (push them with npm run vdrive -- push-rule): ${result.localOnly.join(", ")}
`);
  }
  return EXIT.ok;
}

async function cmdLint(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, file: { type: "string" }, json: { type: "boolean" } });
  if (!values.slug && !values.file) throw new UsageError("lint needs --slug or --file");
  const project = loadProject({ slug: values.slug, file: values.file, root: ctx.root });
  const result = lintProject(project);
  if (values.json) {
    ctx.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.errors.length ? EXIT.lint : EXIT.ok;
  }
  ctx.stdout.write(`${project.doc.slug ?? project.file}: ${result.errors.length} errors, ${result.warnings.length} warnings\n`);
  printProblems(ctx.stdout, "ERROR", result.errors);
  printProblems(ctx.stdout, "WARN ", result.warnings);
  if (result.summary) {
    const { minutes, lines, spoken_units: units, billable_characters: billable, chapters } = result.summary;
    ctx.stdout.write(`\nEstimate: ${minutes.toFixed(1)} min, ${lines} lines, ${units} spoken units\n`);
    ctx.stdout.write(`Azure billable characters (estimate): ${billable}, ${((billable / 500_000) * 100).toFixed(1)}% of the free tier's 500,000 a month\n`);
    ctx.stdout.write(`Chapters (estimated times):\n${chapters.map((chapter) => `  ${chapter}`).join("\n")}\n`);
  }
  return result.errors.length ? EXIT.lint : EXIT.ok;
}

async function cmdStatus(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, workdir: { type: "string" } });
  if (!values.slug) throw new UsageError("status needs --slug");
  const workdir = resolveWorkdir({ flag: values.workdir, env: ctx.env, slug: values.slug, root: ctx.root });
  const status = await pipelineStatus({ slug: values.slug, root: ctx.root, workdir });
  ctx.stdout.write(`${values.slug}  (work directory: ${workdir})\n`);
  for (const step of status.steps) {
    ctx.stdout.write(`  [${step.done ? "x" : " "}] ${step.id}${!step.done && step.note ? `: ${step.note}` : ""}${step.detail ? ` (${step.detail})` : ""}\n`);
  }
  if (status.stop) ctx.stdout.write("\nA STOP file is present: stages will exit after their current unit of work.\n");
  // Dubs are optional (the owner picks each video's languages), so they are shown only once one exists.
  const dubs = Object.entries(status.dubs ?? {}).filter(([, dub]) => dub.status !== "missing");
  if (dubs.length) ctx.stdout.write(`  dubs: ${dubs.map(([locale, dub]) => `${locale} ${dub.status}${dub.note ? ` (${dub.note})` : ""}`).join("; ")}\n`);
  // The storytelling panel is not a checklist step: it is shown once it has been asked.
  if (status.narrative && status.narrative.status !== "missing") ctx.stdout.write(`  storytelling panel: ${status.narrative.status}${status.narrative.failed.length ? ` (${status.narrative.failed.join(", ")})` : ""}\n`);
  // A finished video whose work files the tidy cleared has no next step, whatever the files say.
  const tidied = tidiedNote(workdir);
  if (tidied) ctx.stdout.write(`\n${tidied}\n`);
  else ctx.stdout.write(status.next ? `\nNext: ${status.next.todo}\n` : "\nDone: the video is on YouTube.\n");
  return EXIT.ok;
}

export function freshIds(count, taken, random = randomInt) {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"; // no l, o, 0, 1: they read alike
  const ids = [];
  while (ids.length < count) {
    let id = "";
    for (let index = 0; index < 4; index++) id += alphabet[random(alphabet.length)];
    if (LINE_ID.test(id) && !taken.has(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

async function cmdIds(args, ctx) {
  const values = parse(args, { count: { type: "string", default: "10" }, slug: { type: "string" } });
  const count = Number(values.count);
  if (!Number.isInteger(count) || count < 1 || count > 500) throw new UsageError("--count must be 1 to 500");
  const taken = new Set();
  if (values.slug) for (const { line } of eachLine(loadProject({ slug: values.slug, root: ctx.root }).doc)) taken.add(line.id);
  ctx.stdout.write(`${freshIds(count, taken).join("\n")}\n`);
  return EXIT.ok;
}

async function cmdApprove(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, gate: { type: "string" }, workdir: { type: "string" }, note: { type: "string", default: "" } });
  if (!values.slug || !values.gate) throw new UsageError("approve needs --slug and --gate");
  if (!Object.hasOwn(GATES, values.gate)) throw new UsageError(`--gate must be one of ${Object.keys(GATES).join(", ")}`);
  const workdir = resolveWorkdir({ flag: values.workdir, env: ctx.env, slug: values.slug, root: ctx.root });
  const entry = await approve({ gate: values.gate, docDir: docDir(values.slug, ctx.root), workdir, now: ctx.now(), note: values.note });
  ctx.stdout.write(`approved ${entry.gate}: ${entry.file} sha256 ${entry.sha256.slice(0, 12)} at ${entry.approved_at}\n`);
  return EXIT.ok;
}

/**
 * The storytelling panel on a script written by hand (core/narrative.mjs; the worker asks it
 * itself after the listener's edit). Without `--answers` it prints the panel: the narration as a
 * reader sees it and the ten yes-or-no questions, for an agent to answer in a fresh session
 * knowing nothing else. With `--answers <file>` ({"answers": [...]}) it records the verdict,
 * bound to the script it read, and exits 1 while a required question is answered no.
 */
async function cmdNarrative(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, file: { type: "string" }, answers: { type: "string" }, workdir: { type: "string" }, json: { type: "boolean" } });
  if (!values.slug && !values.file) throw new UsageError("narrative needs --slug or --file");
  const project = loadProject({ slug: values.slug, file: values.file, root: ctx.root });
  const timeline = estimateTimeline(project.doc);
  const payload = panelPayload(project.doc, timeline);
  if (!values.answers) {
    if (values.json) ctx.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    else ctx.stdout.write(`${payload.narration}\n${payload.questions.map((question, index) => `${index + 1}. [${question.id}] ${question.question}`).join("\n")}\n\nAnswer in a fresh session that has read nothing else, as {"answers": [{"id", "yes", "evidence"}]}, then run this again with --answers <file>.\n`);
    return EXIT.ok;
  }
  const verdict = panelVerdict(readJson(path.resolve(values.answers)), panelQuestions(project.doc));
  const workdir = resolveWorkdir({ flag: values.workdir, env: ctx.env, slug: project.doc.slug, root: ctx.root });
  const file = path.join(workdir, ...NARRATIVE_REVIEW);
  const round = (readJson(file, null)?.round ?? 0) + 1;
  mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, `${JSON.stringify(narrativeRecord(project.doc, verdict, round), null, 2)}
`);
  if (values.json) ctx.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
  else {
    ctx.stdout.write(`${project.doc.slug}: the storytelling panel ${verdict.passed ? "passed" : "failed"}; verdict in ${path.relative(ctx.root, file)}\n`);
    for (const problem of verdict.problems) ctx.stdout.write(`  FAIL  ${problem}\n`);
    for (const each of verdict.advisory) ctx.stdout.write(`  note  ${each.id}: ${each.evidence}\n`);
  }
  return verdict.passed ? EXIT.ok : EXIT.lint;
}

/**
 * The opening review (core/opening-review.mjs; owner, 2026-11-19): writes the packet the readers
 * read (review/opening-packet.md); --record <file> --author <name> records three fresh subagents of
 * the session that made the episode, --ask asks the site's model instead, one request per viewer.
 * Either exits 1 until every reader would stay the first 300 seconds with nothing to fix; --check
 * prints where it stands. tts refuses a hand-made episode until it passes.
 */
async function cmdOpeningReview(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, workdir: { type: "string" }, ask: { type: "boolean" }, check: { type: "boolean" }, record: { type: "string" }, author: { type: "string" } });
  if (!values.slug) throw new UsageError("opening-review needs --slug");
  const project = loadProject({ slug: values.slug, root: ctx.root });
  const workdir = resolveWorkdir({ flag: values.workdir, env: ctx.env, slug: project.doc.slug, root: ctx.root, home: ctx.home });
  const reviewFile = path.join(workdir, ...OPENING_REVIEW);
  const report = (record, label) => {
    const problems = openingReviewProblems(project.doc, record);
    ctx.stdout.write(`${project.doc.slug}: opening review ${label} ${problems.length ? "not passed" : "passed"} (${reviewFile})\n`);
    for (const problem of problems) ctx.stdout.write(`  FAIL  ${problem}\n`);
    return problems.length ? EXIT.lint : EXIT.ok;
  };
  if (values.record && values.ask) throw new UsageError("opening-review takes --record or --ask, not both");
  if (values.check) return report(readJson(reviewFile, null), "is");
  const packet = path.join(workdir, ...OPENING_PACKET);
  mkdirSync(path.dirname(packet), { recursive: true });
  atomicWrite(packet, openingPacket(project.doc));
  if (values.record) {
    // Three fresh subagents of the session making the episode read the packet, one per viewer.
    if (!values.author) throw new UsageError("opening-review --record needs --author (the agent that wrote the script, never one of its readers)");
    const verdicts = readJson(path.resolve(values.record));
    if (!Array.isArray(verdicts)) throw new UsageError("--record names a JSON array of the three readers' answers");
    const round = (readJson(reviewFile, null)?.round ?? 0) + 1;
    const record = openingReviewRecord(project.doc, sessionVerdicts(verdicts), { round, at: ctx.now(), author: values.author });
    mkdirSync(path.dirname(reviewFile), { recursive: true });
    atomicWrite(reviewFile, `${JSON.stringify(record, null, 2)}\n`);
    return report(record, `round ${round}`);
  }
  if (!values.ask) {
    ctx.stdout.write(`${project.doc.slug}: wrote ${packet}\nGive it to three fresh subagents of this session, one per viewer (${Object.keys(OPENING_PERSONAS).join(", ")}), and record their answers with --record <file> --author <you>; or run --ask to have the site's model read it.\n`);
    return EXIT.ok;
  }
  const { automationClient } = await import("./automation/client.mjs");
  const round = (readJson(reviewFile, null)?.round ?? 0) + 1;
  mkdirSync(path.dirname(reviewFile), { recursive: true });
  // Each answer is saved as it arrives, so a request that fails later does not lose the paid ones.
  const save = (verdicts) => {
    const record = openingReviewRecord(project.doc, verdicts, { round, at: ctx.now() });
    atomicWrite(reviewFile, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  };
  const verdicts = await askOpeningReview(automationClient(ctx, { attempts: 2 }), project.doc, { onVerdict: save });
  return report(save(verdicts), `round ${round}`);
}

async function cmdScript(args, ctx) {
  const values = parse(args, { slug: { type: "string" } });
  if (!values.slug) throw new UsageError("script needs --slug");
  const project = loadProject({ slug: values.slug, root: ctx.root });
  const file = writeScreenplay(project.dir, project.doc);
  ctx.stdout.write(`${values.slug}: wrote ${path.relative(ctx.root, file)} (narrative ${narrativeHash(project.doc)})\n`);
  return EXIT.ok;
}

async function cmdCaptions(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, workdir: { type: "string" } });
  if (!values.slug) throw new UsageError("captions needs --slug");
  const workdir = resolveWorkdir({ flag: values.workdir, env: ctx.env, slug: values.slug, root: ctx.root });
  const manifest = runCaptions({ slug: values.slug, root: ctx.root, workdir, now: ctx.now() });
  for (const [locale, result] of Object.entries(manifest.locales)) {
    ctx.stdout.write(`${locale}: ${result.cues} cues${result.problems.length ? `, ${result.problems.length} to review` : ""}\n`);
    for (const problem of result.problems) ctx.stdout.write(`  ${problem}\n`);
  }
  for (const [locale, lines] of Object.entries(manifest.skipped)) {
    ctx.stdout.write(`${locale}: not written, ${lines.length} lines missing or older than zh-TW (${lines.join(", ")})\n`);
  }
  for (const problem of manifest.chapters) ctx.stdout.write(`chapters: ${problem}\n`);
  return manifest.chapters.length ? EXIT.lint : EXIT.ok;
}

/** docs/videos/story-lexicon-migration.md: a dry run unless --apply; refused (exit 1) unless every precondition holds. */
async function cmdStoryLexiconMigrate(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, workdir: { type: "string" }, apply: { type: "boolean" }, json: { type: "boolean" } });
  if (!values.slug) throw new UsageError("story-lexicon-migrate needs --slug");
  const workdir = resolveWorkdir({ flag: values.workdir, env: ctx.env, slug: values.slug, root: ctx.root });
  const report = inspectStartedStoryMigration({ root: ctx.root, slug: values.slug, workdir });
  let applied = null;
  let failure = null;
  if (values.apply && report.status === "allowed") {
    try { applied = migrateStartedStoryLexicon({ root: ctx.root, slug: values.slug, workdir, names: report.names, now: ctx.now }); }
    catch (error) { if (!error?.code) throw error; failure = error; }
  }
  if (values.json) {
    ctx.stdout.write(`${JSON.stringify({ ...report, apply: Boolean(values.apply), applied: applied && { lexicon_sha256: applied.lexicon_sha256, head_event_sha256: applied.head_event_sha256, transaction_id: applied.transaction_id ?? null, migrated: applied.migrated }, error: failure && { code: failure.code, message: failure.message } }, null, 2)}\n`);
  } else {
    ctx.stdout.write(`${values.slug}: ${report.status}${report.lexicon_sha256 ? `; snapshot sha256 ${report.lexicon_sha256}` : ""}\n`);
    for (const check of report.checks) ctx.stdout.write(`  ${check.ok ? "ok  " : "FAIL"}  ${check.id}${check.ok ? "" : ` -> ${check.code}${check.detail ? ` (${check.detail})` : ""}`}\n`);
    if (report.shared_sha256 !== undefined && report.status !== "already_pinned") ctx.stdout.write(`  shared lexicon sha256 ${report.shared_sha256 ?? "(none)"}; seeded ${report.seeded_terms.length ? report.seeded_terms.join(", ") : "nothing"}\n`);
    if (applied) ctx.stdout.write(`pinned ${values.slug}: lexicon ${applied.lexicon_sha256}, event ${applied.head_event_sha256}${applied.transaction_id ? `, transaction ${applied.transaction_id}` : ""}\n`);
    else if (failure) ctx.stdout.write(`not pinned: ${failure.message}\n`);
    else if (report.status === "allowed") ctx.stdout.write("dry run: nothing written; run again with --apply to pin it\n");
  }
  if (failure || report.status === "refused") return EXIT.lint;
  return EXIT.ok;
}

/** docs/videos/story-lexicon-revision.md: list proposals and a receipt template, or check (and with --apply publish) a filled receipt. */
async function cmdStoryLexiconRevise(args, ctx) {
  const values = parse(args, { slug: { type: "string" }, workdir: { type: "string" }, proposal: { type: "string", multiple: true }, review: { type: "string" }, apply: { type: "boolean" }, json: { type: "boolean" } });
  if (!values.slug) throw new UsageError("story-lexicon-revise needs --slug");
  if (values.apply && !values.review) throw new UsageError("--apply needs --review <receipt.json>");
  const workdir = resolveWorkdir({ flag: values.workdir, env: ctx.env, slug: values.slug, root: ctx.root });
  const out = (value) => ctx.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  if (!values.review) {
    const report = inspectStoryLexiconRevision({ root: ctx.root, slug: values.slug, workdir, only: values.proposal ?? [] });
    if (values.json) out(report);
    else {
      ctx.stdout.write(`${values.slug}: pinned dictionary ${report.lexicon_sha256 ?? "(unreadable)"}${report.sequence ? ` (version ${report.sequence})` : ""}; work directory ${workdir}\n`);
      for (const refusal of report.refusals) ctx.stdout.write(`  REFUSED  ${refusal.code}${refusal.detail ? ` (${refusal.detail})` : ""}\n`);
      if (report.lexicon_sha256 && !report.proposals.length) ctx.stdout.write("  no pronunciation proposals\n");
      for (const proposal of report.proposals) {
        const stale = proposal.before_sha256 && proposal.before_sha256 !== report.lexicon_sha256;
        ctx.stdout.write(`  ${proposal.status.padEnd(7)}  ${proposal.sha256}${proposal.problem ? `: ${proposal.problem}` : ""}${stale ? ` (made against ${proposal.before_sha256})` : ""}\n`);
        for (const [term, spoken] of Object.entries(proposal.pending)) ctx.stdout.write(`             ${term} -> ${spoken === null ? "null (read as written)" : JSON.stringify(spoken)}\n`);
      }
      if (report.template) {
        ctx.stdout.write("\nReview receipt to fill in: set each decision to accept, accept_as (with \"spoken\") or reject, the reviewer,\nreviewed_at and independent: true; then run again with --review <file>, and --apply to publish.\n");
        out(report.template);
      }
    }
    return report.refusals.length ? EXIT.lint : EXIT.ok;
  }
  let result = null;
  let failure = null;
  try {
    result = applyStoryLexiconRevision({ root: ctx.root, slug: values.slug, workdir, reviewBytes: readFileSync(path.resolve(values.review)), apply: Boolean(values.apply), now: ctx.now });
  } catch (error) { if (!error?.code) throw error; failure = error; }
  if (values.json) out({ slug: values.slug, apply: Boolean(values.apply), result, error: failure && { code: failure.code, message: failure.message } });
  else if (failure) ctx.stdout.write(`${values.slug}: refused: ${failure.message}\n`);
  else if (result.status === "already_applied") ctx.stdout.write(`${values.slug}: this receipt (${result.review_sha256}) is already published; the pinned dictionary is ${result.lexicon_sha256}\n`);
  else {
    const terms = Object.entries(result.accepted).map(([term, spoken]) => `${term} -> ${spoken === null ? "null" : JSON.stringify(spoken)}`);
    ctx.stdout.write(`${values.slug}: receipt ${result.review_sha256}\n  accept: ${terms.join(", ")}\n  reject: ${result.rejected.length ? result.rejected.join(", ") : "nothing"}\n  dictionary ${result.before_sha256} -> ${result.next_sha256}\n`);
    if (result.rejected.length) ctx.stdout.write("  note: a rejected term stays in the worker's pending list, so the story stays blocked on it (docs/videos/story-lexicon-revision.md)\n");
    if (result.status === "dry_run") ctx.stdout.write("dry run: nothing written; run again with --apply to publish\n");
    else ctx.stdout.write(`published version ${result.sequence}: event ${result.head_event_sha256}; receipt kept at ${result.review_file}\nNext: retry ${values.slug} on /admin/videos so the worker takes the new dictionary.\n`);
  }
  return failure ? EXIT.lint : EXIT.ok;
}

async function delegate(command, args, ctx) {
  const [area, ticket] = AREAS[command];
  const entry = path.join(ctx.here, area, "cli.mjs");
  if (!existsSync(entry)) {
    ctx.stderr.write(`"${command}" is not built yet: ticket ${ticket} builds tools/video/${area}/.\n`);
    return EXIT.missing;
  }
  const module = await import(pathToFileURL(entry).href);
  return module.run(command, args, { ...ctx, EXIT });
}

const COMMANDS = { lint: cmdLint, status: cmdStatus, ids: cmdIds, approve: cmdApprove, narrative: cmdNarrative, "opening-review": cmdOpeningReview, script: cmdScript, captions: cmdCaptions, "story-lexicon-migrate": cmdStoryLexiconMigrate, "story-lexicon-revise": cmdStoryLexiconRevise, "lexicon-pull": cmdLexiconPull };

export async function main(argv, overrides = {}) {
  const ctx = { root: ROOT, here: HERE, env: process.env, stdout: process.stdout, stderr: process.stderr, now: () => new Date(), ...overrides };
  const [command, ...args] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    ctx.stdout.write(HELP);
    return command ? EXIT.ok : EXIT.usage;
  }
  try {
    if (Object.hasOwn(COMMANDS, command)) return await COMMANDS[command](args, ctx);
    if (Object.hasOwn(AREAS, command)) return await delegate(command, args, ctx);
    throw new UsageError(`unknown command "${command}"; run with --help`);
  } catch (error) {
    if (error instanceof UsageError || error?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" || error?.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" || error?.code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") {
      ctx.stderr.write(`${error.message}\n`);
      return EXIT.usage;
    }
    if (error instanceof StageError) {
      ctx.stderr.write(`${error.message}\n`);
      return error.code === "lint" ? EXIT.lint : EXIT.usage;
    }
    if (error instanceof SyntaxError) {
      ctx.stderr.write(`invalid JSON: ${error.message}\n`);
      return EXIT.lint;
    }
    throw error;
  }
}

// No top-level await here: `auto` runs sub-commands through `main` by importing this module
// (automation/flow.mjs), and importing a module that is still awaiting at its top level never
// settles. The worker's `auto` hung that way on its first approved gate (exit 13, 2026-09-25).
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
