import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { EXIT, main } from "../cli.mjs";
import { LEASE_FILE } from "../core/project-lease.mjs";
import { sha256File } from "../core/approvals.mjs";
import { brandingHash, pinBranding } from "../core/branding.mjs";
import { fixture, sandbox } from "../core/fixtures/load.mjs";
import { eachLine, textHash } from "../core/schema.mjs";
import { dubArtifacts, loadProject } from "../core/state.mjs";
import { estimateTimeline, framesFor, msToSamples, SAMPLE_RATE, SAMPLES_PER_FRAME } from "../core/timeline.mjs";
import { concatSamples, encodeWav, parseWav } from "../tts/wav.mjs";
import { encodeArgs, stretchArgs } from "./encode.mjs";
import {
  BUDGET_MARGIN, DEFAULT_RATES, DUB_STYLES, GAP_MS, GUARD_MS, LINE_OVERHEAD_MS, MAX_TEMPO, RATE_RATIOS,
  assembleTrack, defaultRate, dubLexicon, dubLocales, dubRequests, dubScript, estimatedLengths, layoutDub, layoutWindow, lineBudgets, measureRate, narrationRate, placeLines, shrinkBudgets, translationHash, windowsOf,
} from "./plan.mjs";

// The fixture videos run seconds; the eight-minute floor has tests of its own.
process.env.VIDEO_MIN_EPISODE_MINUTES ??= "0";

const TOKEN = `mkv_${"t".repeat(43)}`;
const ms = (value) => Math.round((value / 1000) * SAMPLE_RATE);
const tone = (milliseconds) => Int16Array.from({ length: ms(milliseconds) }, (_, index) => Math.round(8000 * Math.sin(index / 7)));
const quiet = (milliseconds) => new Int16Array(ms(milliseconds));

/** A translation file with every line current; `textFor` gives each line's words. */
function translationFor(doc, textFor) {
  const lines = {};
  for (const { line } of eachLine(doc)) lines[line.id] = { source_hash: textHash(line.text), text: textFor(line) };
  return { title: "T", description: "D", tags: [], chapters: {}, source_hashes: {}, lines };
}

const geminiDoc = (doc) => ({ ...doc, voice: { provider: "gemini", name: "Sulafat", style: "Taiwan Mandarin, relaxed." } });

test("a dub reads the translation with the locale's style and only the Latin spoken forms", () => {
  const lexicon = { schema_version: 1, terms: { API: "A P I", p95: "P 九十五", Claude: null } };
  assert.deepEqual(dubLexicon(lexicon).terms, { API: "A P I", p95: null, Claude: null });

  const doc = geminiDoc(fixture());
  const translation = translationFor(doc, (line) => `EN ${line.id}`);
  const { doc: script, missing } = dubScript(doc, translation, "en");
  assert.deepEqual(missing, []);
  assert.equal(script.voice.style, DUB_STYLES.en);
  assert.equal(script.voice.name, "Sulafat");
  assert.ok(!("rate" in script.voice));
  const lines = [...eachLine(script)].map(({ line }) => line);
  assert.ok(lines.every((line) => line.text.startsWith("EN ") && !("say" in line)), "the zh-TW spoken form does not apply to a dub");
  assert.equal(dubScript(doc, translation, "ja", "Custom style").doc.voice.style, "Custom style");

  const stale = { ...translation, lines: { ...translation.lines, k7p2: { source_hash: "000000000000", text: "old" } } };
  const partial = dubScript(doc, stale, "en");
  assert.deepEqual(partial.missing, ["k7p2"]);
  assert.equal([...eachLine(partial.doc)][0].line.text, doc.scenes[0].lines[0].text, "a missing translation keeps the zh-TW text so the planner still runs");

  const other = translationFor(doc, (line) => (line.id === "m4qa" ? "changed" : `EN ${line.id}`));
  assert.notEqual(translationHash(script), translationHash(dubScript(doc, other, "en").doc));
});

test("windows are the slide states, and a window keeps, packs, speeds up or overflows", () => {
  const doc = fixture();
  const timeline = estimateTimeline(doc);
  const windows = windowsOf(timeline);
  // hook (2 lines, one state), questions (3 lines, a reveal each), wrap (2 lines).
  assert.deepEqual(windows.map((window) => window.lines), [["k7p2", "m4qa"], ["x9fe"], ["b3tn"], ["r8wd"], ["h2cz", "p5vs"]]);
  assert.equal(windows[0].start_frame, 0);
  assert.equal(windows.at(-1).end_frame, timeline.total_frames);

  const originals = new Map(timeline.lines.map((line) => [line.id, line]));
  const hook = windows[0];
  const span = (hook.end_frame - hook.start_frame) * SAMPLES_PER_FRAME;
  const share = (fraction) => Math.round(span * fraction);
  const gap = framesFor(msToSamples(GAP_MS));
  const limit = hook.end_frame - framesFor(msToSamples(GUARD_MS));

  const kept = layoutWindow(hook, originals, new Map([["k7p2", share(0.2)], ["m4qa", share(0.2)]]));
  assert.equal(kept.tempo, 1);
  assert.equal(kept.kept_starts, true);
  assert.deepEqual(kept.lines.map((line) => line.start_frame), ["k7p2", "m4qa"].map((id) => originals.get(id).start_frame), "with room to spare, each line starts where its zh-TW line did");

  const packed = layoutWindow(hook, originals, new Map([["k7p2", share(0.2)], ["m4qa", share(0.7)]]));
  assert.equal(packed.tempo, 1);
  assert.equal(packed.kept_starts, false);
  assert.equal(packed.lines[1].start_frame, packed.lines[0].end_frame + gap, "a long second line starts right after the first, not at its zh-TW time");
  assert.ok(packed.lines[1].end_frame <= limit);

  const sped = layoutWindow(hook, originals, new Map([["k7p2", share(0.5)], ["m4qa", share(0.55)]]));
  assert.ok(sped.tempo > 1 && sped.tempo <= MAX_TEMPO, `tempo ${sped.tempo}`);
  assert.equal(sped.over, false);
  assert.ok(sped.lines[1].end_frame <= limit);
  assert.equal(sped.lines[0].audio_samples, Math.round(share(0.5) / sped.tempo));

  const over = layoutWindow(hook, originals, new Map([["k7p2", share(0.8)], ["m4qa", share(0.8)]]));
  assert.equal(over.over, true);
  assert.equal(over.tempo, MAX_TEMPO);
  assert.ok(over.slack_frames < 0);

  const all = layoutDub(timeline, new Map(timeline.lines.map((line) => [line.id, Math.round(line.audio_samples / 2)])));
  assert.equal(all.length, windows.length);
  assert.ok(all.every((window) => window.tempo === 1 && !window.over));
  assert.deepEqual(placeLines(hook, originals, new Map([["k7p2", 3200], ["m4qa", 3200]]), { tempo: 2 }).map((line) => line.audio_samples), [1600, 1600]);
});

test("budgets follow the slot and the rate; an overflowing window shrinks every line by the same share", () => {
  const doc = fixture();
  const timeline = estimateTimeline(doc);
  const budgets = lineBudgets(timeline, 15);
  const first = timeline.lines[0];
  const seconds = (first.end_frame - first.start_frame) / 30 - (GAP_MS + LINE_OVERHEAD_MS) / 1000;
  assert.equal(budgets[first.id], Math.floor(seconds * 15 * MAX_TEMPO * BUDGET_MARGIN));
  assert.ok(Object.values(budgets).every((value) => Number.isInteger(value) && value >= 1));

  const originals = new Map(timeline.lines.map((line) => [line.id, line]));
  const hook = windowsOf(timeline)[0];
  const span = (hook.end_frame - hook.start_frame) * SAMPLES_PER_FRAME;
  const over = layoutWindow(hook, originals, new Map([["k7p2", Math.round(span * 0.8)], ["m4qa", Math.round(span * 0.8)]]));
  const texts = new Map([["k7p2", "a".repeat(100)], ["m4qa", "b".repeat(50)]]);
  const shrunk = shrinkBudgets(over, texts, { lengths: new Map([["k7p2", 3 * SAMPLE_RATE], ["m4qa", 2 * SAMPLE_RATE]]) });
  assert.deepEqual(shrunk.map((line) => line.id), ["k7p2", "m4qa"]);
  assert.ok(shrunk.every((line) => line.max_chars < line.chars && line.max_chars >= 1));
  assert.ok(Math.abs(shrunk[0].max_chars / 100 - shrunk[1].max_chars / 50) < 0.05, "the same share for every line");
  assert.deepEqual(shrunk.map((line) => line.seconds), [3, 2]);
  assert.ok(shrunk[0].window_over_seconds > 0);
  assert.equal(shrinkBudgets(over, texts)[0].seconds, undefined, "seconds only when the clips are known");

  assert.equal(measureRate(new Map([["a", "abcde"], ["b", "fghij"]]), new Map([["a", SAMPLE_RATE], ["b", SAMPLE_RATE]])), 5);
  assert.equal(measureRate(new Map([["a", "abc"]]), new Map()), null);
  assert.equal(estimatedLengths(new Map([["a", "x".repeat(15)]]), 15).get("a"), SAMPLE_RATE);

  // Before a dub is measured, its rate is the narration's own rate scaled per language.
  const anchor = narrationRate(doc, timeline);
  assert.ok(anchor > 0);
  assert.equal(defaultRate("en", doc, timeline), Math.round(anchor * RATE_RATIOS.en * 100) / 100);
  assert.equal(defaultRate("en", doc, null), DEFAULT_RATES.en, "without a timeline, the fixed starting value");
});

test("es, pt, id, vi and th start from the 種田娶妻打天下 rates and name their variety", () => {
  // tasks/open/2026-10-19-worker-video-languages-five.md, "Speaking rates": the pipeline's
  // count (every character) of what the 種田娶妻 dubs measured without spaces and punctuation.
  const pipeline = { es: 13.3, pt: 11.9, id: 13.3, vi: 17.4, th: 12.5 };
  for (const [locale, rate] of Object.entries(pipeline)) {
    assert.equal(DEFAULT_RATES[locale], rate, locale);
    // The ratio to the zh-TW narration's 5.8 lands within a twentieth of the fixed rate.
    assert.ok(Math.abs(RATE_RATIOS[locale] * DEFAULT_RATES["zh-TW"] - rate) < 0.7, locale);
  }
  // pt fits the least room per zh-TW character, vi the most.
  assert.ok(RATE_RATIOS.pt < RATE_RATIOS.th && RATE_RATIOS.th < RATE_RATIOS.es && RATE_RATIOS.es < RATE_RATIOS.vi);
  for (const [locale, variety] of Object.entries({ es: "Latin American Spanish (Mexican standard)", pt: "Brazilian Portuguese (São Paulo standard)", id: "Indonesian (Jakarta", vi: "Northern Vietnamese (Hanoi)", th: "Central Thai (Bangkok)" })) {
    assert.ok(DUB_STYLES[locale].includes(variety), locale);
    assert.ok(DUB_STYLES[locale].startsWith("Relaxed, conversational tech explainer talking to a friend"), `${locale} keeps the explainer manner`);
    assert.doesNotMatch(DUB_STYLES[locale], /voice actor|drama/, locale);
  }
  // The dub plan reads every one of them from a zh-TW video.
  for (const locale of ["es", "pt", "id", "vi", "th"]) assert.ok(dubLocales(fixture()).includes(locale), locale);
});

test("the track is the video's length with each clip at its frame", () => {
  const clip = Int16Array.from({ length: 2 * SAMPLES_PER_FRAME }, (_, index) => index % 100);
  const lines = [{ id: "a", start_frame: 10, end_frame: 12, audio_samples: clip.length }];
  const track = assembleTrack(100, lines, new Map([["a", clip]]));
  assert.equal(track.length, 100 * SAMPLES_PER_FRAME);
  assert.equal(track[10 * SAMPLES_PER_FRAME + 1], 1);
  assert.equal(track[10 * SAMPLES_PER_FRAME - 1], 0);
  assert.throws(() => assembleTrack(100, [{ id: "a", start_frame: 10, end_frame: 11 }], new Map([["a", clip]])), /its slot/);
  assert.throws(() => assembleTrack(11, lines, new Map([["a", clip]])), /past the end/);
});

test("ffmpeg arguments: pitch-kept tempo, then the video's loudness and the upload codec", () => {
  assert.ok(stretchArgs("in.wav", 1.1, "out.wav").includes("atempo=1.1"));
  const measured = { input_i: "-20.1", input_tp: "-3.2", input_lra: "5.5", input_thresh: "-30.4", target_offset: "0.3" };
  const m4a = encodeArgs("track.wav", measured, "en.m4a", "m4a");
  assert.ok(m4a.includes("aac") && m4a.includes("384k") && m4a.at(-1) === "en.m4a");
  assert.ok(m4a.find((arg) => String(arg).includes("loudnorm=I=-14:TP=-1:LRA=11:measured_I=-20.1")));
  assert.ok(encodeArgs("track.wav", measured, "en.mp3", "mp3").includes("libmp3lame"));
  assert.ok(encodeArgs("track.wav", measured, "en.wav", "wav").includes("pcm_s16le"));
  assert.throws(() => encodeArgs("track.wav", measured, "en.ogg", "ogg"), /unknown dub format/);
});

/** The narration server: status with a Gemini month, and 60 ms of tone a character plus the break. */
/** The speech server: 60 ms a character, times `stretch` (a test sets it to make a retake run long). */
function fakeServer() {
  const calls = [];
  const server = { calls, stretch: 1 };
  server.fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/api/video/speech/status")) {
      return Response.json({ configured: false, voices: [], monthly_limit: 0, used: 0, remaining: 0, gemini_configured: true, gemini_monthly_limit: 300000, gemini_used: 1000 });
    }
    const body = JSON.parse(init.body);
    const audio = concatSamples(body.segments.flatMap((segment) => [tone(segment.parts.reduce((sum, part) => sum + part.text.length, 0) * 60 * server.stretch), quiet(segment.break_after_ms)]));
    return new Response(encodeWav(audio), { status: 200, headers: { "Content-Type": "audio/wav", "X-Billable-Characters": "10" } });
  };
  return server;
}

/** ffmpeg as the dub sees it: a measurement, a shortened copy for atempo, a plain copy otherwise. */
function fakeFfmpeg() {
  const calls = [];
  return {
    calls,
    locate: async () => ({ ffmpeg: "ffmpeg", ffprobe: "ffprobe", version: "fake ffmpeg" }),
    run: async (file, args) => {
      calls.push(args);
      const input = args[args.indexOf("-i") + 1];
      if (args.includes("null")) return { stdout: "", stderr: 'Parsed_loudnorm {"input_i":"-20.0","input_tp":"-3.0","input_lra":"5.0","input_thresh":"-30.0","target_offset":"0.5"}\n' };
      const tempo = args.find((arg) => String(arg).startsWith("atempo="));
      if (tempo) {
        const wav = parseWav(readFileSync(input));
        writeFileSync(args.at(-1), encodeWav(wav.samples.slice(0, Math.round(wav.samples.length / Number(tempo.slice(7))))));
      } else {
        copyFileSync(input, args.at(-1));
      }
      return { stdout: "", stderr: "" };
    },
  };
}

/**
 * The narration the dubs are read against, made by tts. At this server's 60 ms a character the
 * fixtures' chapters run under the 10 s YouTube needs, which tts reports with exit 1 once every
 * file is written. A dub reads the timeline, not the chapters, and these tests size their
 * translations to the windows this pace makes, so the pace stays.
 */
async function narrate(box, server, ffmpeg, slug = box.slug) {
  const { ctx, out } = capture(box, server, ffmpeg);
  const code = await main(["tts", "--slug", slug], ctx);
  const chaptersOnly = code === EXIT.lint && /requests synthesized/.test(out.stdout) && /^chapters: /m.test(out.stdout);
  assert.ok(code === EXIT.ok || chaptersOnly, out.stdout + out.stderr);
}

function capture(box, server, ffmpeg, env = {}) {
  const out = { stdout: "", stderr: "" };
  const ctx = {
    root: box.root,
    env: { VIDEO_WORKDIR: box.work, MOKAAIR_VIDEO_TOKEN: TOKEN, ...env },
    home: box.base,
    stdout: { write: (text) => (out.stdout += text) },
    stderr: { write: (text) => (out.stderr += text) },
    now: () => new Date("2026-09-27T07:00:00Z"),
    fetch: server.fetchImpl,
    sleep: async () => {},
    ffmpeg,
  };
  return { ctx, out };
}

test("a dub of a cut whose intro follows the condensation puts the same intro at the same body frame", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), JSON.stringify(doc));
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(doc, (line) => `EN ${line.id}`)));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], capture(box, server, ffmpeg).ctx), EXIT.ok);
  const files = dubArtifacts(box.workdir, "en");
  const before = JSON.parse(readFileSync(files.timeline, "utf8"));
  const body = JSON.parse(readFileSync(path.join(box.workdir, "timeline.json"), "utf8"));
  const at = body.chapters[1].start_frame;
  const selection = { schema_version: 1, id: "channel-v1", intro_at: "after_first_chapter" };
  for (const [role, frames] of [["intro", 150], ["outro", 630]]) {
    const file = path.join(box.base, `${role}.mp4`);
    writeFileSync(file, role);
    selection[role] = { file, frames, sha256: await sha256File(file) };
  }
  pinBranding(box.workdir, selection);
  writeFileSync(path.join(box.workdir, "checks.json"), JSON.stringify({ speech_hash: before.speech_hash, branding: { hash: brandingHash(selection), intro_frames: 150, outro_frames: 630, body_frames: before.total_frames, intro_at_frame: at } }));
  const originalRun = ffmpeg.run;
  ffmpeg.run = async (tool, args) => {
    if (tool !== "ffprobe") return originalRun(tool, args);
    const frames = path.basename(args.at(-1)) === "intro.mp4" ? 150 : 630;
    return { stdout: JSON.stringify({ streams: [{ codec_type: "video", width: 1920, height: 1080, r_frame_rate: "30/1", nb_read_packets: String(frames) }, { codec_type: "audio", duration: frames / 30 }] }), stderr: "" };
  };
  const run = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], run.ctx), EXIT.ok, run.out.stderr);
  const after = JSON.parse(readFileSync(files.timeline, "utf8"));
  assert.equal(after.total_frames, before.total_frames + 780);
  assert.equal(after.content_end_frame, before.total_frames + 150);
  assert.equal(after.intro_at_frame, at);
  assert.deepEqual(after.lines.map((line) => line.start_frame), before.lines.map((line) => (line.start_frame >= at ? line.start_frame + 150 : line.start_frame)));
  assert.ok(after.lines.some((line) => line.start_frame < at), "the dubbed condensation keeps its time");
  const wrap = ffmpeg.calls.findLast((args) => args.some((arg) => String(arg).includes("concat=n=4:v=0:a=1")));
  assert.ok(wrap, "the dub's body is split around the intro");
  assert.match(wrap[wrap.indexOf("-filter_complex") + 1], new RegExp(`atrim=start_sample=${at * 1600}:end_sample=${before.total_frames * 1600}`));
});

test("adding branding reuses dubbed speech, wraps the upload audio and offsets only presentation timing", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), JSON.stringify(doc));
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(doc, (line) => `EN ${line.id}`)));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], capture(box, server, ffmpeg).ctx), EXIT.ok);
  const files = dubArtifacts(box.workdir, "en");
  const before = JSON.parse(readFileSync(files.timeline, "utf8"));
  const bodyNarrationHash = await sha256File(files.narration);
  const selection = { schema_version: 1, id: "channel-v1" };
  for (const [role, frames] of [["intro", 150], ["outro", 90]]) {
    const file = path.join(box.base, `${role}.mp4`);
    writeFileSync(file, role);
    selection[role] = { file, frames, sha256: await sha256File(file) };
  }
  pinBranding(box.workdir, selection);
  writeFileSync(path.join(box.workdir, "checks.json"), JSON.stringify({ speech_hash: before.speech_hash, branding: { hash: brandingHash(selection), intro_frames: 150, outro_frames: 90, body_frames: before.total_frames } }));
  const originalRun = ffmpeg.run;
  ffmpeg.run = async (tool, args) => {
    if (tool !== "ffprobe") return originalRun(tool, args);
    const frames = path.basename(args.at(-1)) === "intro.mp4" ? 150 : 90;
    return { stdout: JSON.stringify({ streams: [{ codec_type: "video", width: 1920, height: 1080, r_frame_rate: "30/1", nb_read_packets: String(frames) }, { codec_type: "audio", duration: frames / 30 }] }), stderr: "" };
  };
  const count = server.calls.length;
  const run = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], run.ctx), EXIT.ok, run.out.stderr);
  assert.equal(server.calls.length, count + 1, "only a status read; cached speech is not generated again");
  assert.equal(await sha256File(files.narration), bodyNarrationHash, "body narration is byte-identical");
  const after = JSON.parse(readFileSync(files.timeline, "utf8"));
  assert.equal(after.total_frames, before.total_frames + 240);
  assert.equal(after.content_end_frame, before.total_frames + 150);
  assert.deepEqual(after.lines.map((line) => line.start_frame), before.lines.map((line) => line.start_frame + 150));
  assert.deepEqual(after.windows.map((window) => window.start_frame), before.windows.map((window) => window.start_frame + 150));
  const wrap = ffmpeg.calls.findLast((args) => args.some((arg) => String(arg).includes("concat=n=3:v=0:a=1")));
  assert.ok(wrap, "the encoded body is joined to both bumper audio streams");
  assert.equal(wrap.at(-1), path.join(files.dir, "branded.partial.m4a"));
  assert.ok(existsSync(path.join(files.dir, "body.m4a")));
  const trackHash = await sha256File(files.track("m4a"));
  const timelineHash = await sha256File(files.timeline);
  const successRun = ffmpeg.run;
  ffmpeg.run = async (tool, args) => {
    if (tool === "ffmpeg" && args.some((arg) => String(arg).includes("concat=n=3:v=0:a=1"))) {
      writeFileSync(args.at(-1), "interrupted encoder output");
      throw new Error("wrapper interrupted");
    }
    return successRun(tool, args);
  };
  await assert.rejects(main(["dub", "--slug", box.slug, "--locale", "en"], capture(box, server, ffmpeg).ctx), /wrapper interrupted/);
  assert.equal(await sha256File(files.track("m4a")), trackHash, "an interrupted rerun preserves the finished track");
  assert.equal(await sha256File(files.timeline), timelineHash, "the finished track retains its matching timeline");
  const bodyFile = path.join(box.workdir, "timeline.json");
  const changedBody = JSON.parse(readFileSync(bodyFile, "utf8"));
  changedBody.total_frames += 30;
  writeFileSync(bodyFile, JSON.stringify(changedBody));
  const stale = capture(box, server, ffmpeg);
  assert.equal(await main(["status", "--slug", box.slug], stale.ctx), EXIT.ok);
  assert.match(stale.out.stdout, /en stale/);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], capture(box, server, ffmpeg).ctx), EXIT.usage, "re-timed TTS requires a new assembled cut first");
});

test("dub writes a track per locale, speeds up a tight window, and reports a window that cannot fit", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  // en fits with room; ko's opening two lines need a speed-up; ja's first line is far too long.
  const texts = {
    en: (line) => `EN ${line.id}`,
    ko: (line) => (line.id === "k7p2" ? "k".repeat(42) : line.id === "m4qa" ? "m".repeat(46) : `KO ${line.id}`),
    ja: (line) => (line.id === "k7p2" ? "j".repeat(200) : `JA ${line.id}`),
  };
  for (const [locale, textFor] of Object.entries(texts)) writeFileSync(path.join(box.dir, "i18n", `${locale}.json`), JSON.stringify(translationFor(doc, textFor)));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();

  await narrate(box, server, ffmpeg);
  const timeline = JSON.parse(readFileSync(path.join(box.workdir, "timeline.json"), "utf8"));

  const dry = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en", "--dry-run"], dry.ctx), EXIT.ok);
  assert.match(dry.out.stdout, /en: \d+ requests, \d+ to synthesize/);
  assert.match(dry.out.stdout, /0 would not fit/);
  assert.match(dry.out.stdout, /299000 characters left this month/);
  assert.equal(ffmpeg.calls.length, 0, "a dry run runs no ffmpeg");

  const unchosen = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--dry-run"], unchosen.ctx), EXIT.ok);
  // Every dub locale without a choice; zh-CN, once left out here, is no longer a video language (2026-10-09).
  for (const locale of ["en", "ja", "ko"]) assert.match(unchosen.out.stdout, new RegExp(`^${locale}: `, "m"));

  const sheet = capture(box, server, ffmpeg);
  assert.equal(await main(["i18n-sheet", "--slug", box.slug, "--locale", "en"], sheet.ctx), EXIT.ok);
  const worksheet = JSON.parse(readFileSync(path.join(box.workdir, "i18n", "en.todo.json"), "utf8"));
  assert.ok(worksheet.lines.every((line) => Number.isInteger(line.max_chars) && line.max_chars >= 1), "the sheet carries a dub budget once the narration is timed");
  assert.match(worksheet.note, /max_chars/);

  const run = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en,ko,ja"], run.ctx), EXIT.lint, "ja cannot fit, so the run reports it");
  const en = dubArtifacts(box.workdir, "en");
  assert.ok(existsSync(en.track("m4a")), "the English track was encoded");
  const enTimeline = JSON.parse(readFileSync(en.timeline, "utf8"));
  assert.equal(enTimeline.total_frames, timeline.total_frames);
  assert.equal(enTimeline.lines.length, timeline.lines.length);
  assert.ok(enTimeline.lines.every((line) => line.tempo === 1));
  assert.deepEqual(enTimeline.lines.map((line) => line.scene), timeline.lines.map((line) => line.scene), "each dubbed line names its scene, as the narration's does");
  assert.equal(enTimeline.translation_hash, translationHash(dubScript(doc, translationFor(doc, texts.en), "en").doc));
  const enTrack = parseWav(readFileSync(en.narration));
  assert.equal(enTrack.samples.length, timeline.total_frames * SAMPLES_PER_FRAME, "the track is exactly the video's length");
  const enFit = JSON.parse(readFileSync(en.fit, "utf8"));
  assert.deepEqual(enFit.over, []);
  assert.ok(enFit.rates.measured > 0);

  const ko = dubArtifacts(box.workdir, "ko");
  const koTimeline = JSON.parse(readFileSync(ko.timeline, "utf8"));
  const opening = koTimeline.windows[0];
  assert.ok(opening.tempo > 1 && opening.tempo <= MAX_TEMPO, `ko opening window tempo ${opening.tempo}`);
  assert.ok(existsSync(path.join(ko.audio, `k7p2.x${opening.tempo.toFixed(2)}.wav`)), "the sped-up take is kept beside the clip");
  assert.ok(koTimeline.windows.slice(1).every((window) => window.tempo === 1));
  assert.ok(existsSync(ko.track("m4a")));
  assert.match(run.out.stdout, /ko: .*1 of 5 windows sped up/);

  const ja = dubArtifacts(box.workdir, "ja");
  assert.ok(!existsSync(ja.track("m4a")), "no track for a locale that does not fit");
  assert.ok(!existsSync(ja.timeline));
  const jaFit = JSON.parse(readFileSync(ja.fit, "utf8"));
  assert.equal(jaFit.over.length, 2, "both lines of the overflowing window get a budget");
  const long = jaFit.over.find((line) => line.id === "k7p2");
  assert.equal(long.chars, 200);
  assert.ok(long.max_chars < 200 && long.max_chars >= 1);
  assert.match(run.out.stdout, /ja: .*1 windows do not fit even at 1.15x/);
  assert.match(run.out.stdout, /k7p2: \d+ characters \(now 200, spoken in [\d.]+ s; its window is [\d.]+ s over\)/);

  const again = capture(box, server, ffmpeg);
  const synthesized = server.calls.length;
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], again.ctx), EXIT.ok);
  assert.match(again.out.stdout, /en: 0 requests synthesized \(0 billable characters\), \d+ reused/);
  assert.equal(server.calls.length, synthesized + 1, "only the status call: every clip came from the cache");

  const status = capture(box, server, ffmpeg);
  await main(["status", "--slug", box.slug], status.ctx);
  assert.match(status.out.stdout, /dubs: en current \(en\.m4a\); ja over \(2 lines to shorten \(dubs\/ja\/fit\.json\)\); ko current \(ko\.m4a\)/);

  // A retake through the flags file re-records one line and drops its sped-up copy.
  const flags = path.join(box.workdir, "review", "check-flags.ko.json");
  mkdirSync(path.dirname(flags), { recursive: true });
  writeFileSync(flags, JSON.stringify({ flags: ["k7p2"] }));
  const redo = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "ko", "--redo", flags], redo.ctx), EXIT.ok);
  assert.match(redo.out.stdout, /ko: 1 requests synthesized/);
});

test("a window over by a few frames at 1.15x is let through: into the pause after it, else sped up alone; one over by 0.6 s still fails its locale", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  // At this server's 60 ms a character: en's "questions" window (x9fe) runs 0.17 s over at
  // 1.15x and the next window's line can wait; ko's opening window runs 0.23 s over and x9fe
  // after it is too full to wait; ja's x9fe runs 0.6 s over, past the tolerance.
  const texts = {
    en: (line) => (line.id === "x9fe" ? "x".repeat(26) : `EN ${line.id}`),
    ko: (line) => (line.id === "k7p2" ? "k".repeat(42) : line.id === "m4qa" ? "m".repeat(51) : line.id === "x9fe" ? "x".repeat(16) : `KO ${line.id}`),
    ja: (line) => (line.id === "x9fe" ? "x".repeat(34) : `JA ${line.id}`),
  };
  for (const [locale, textFor] of Object.entries(texts)) writeFileSync(path.join(box.dir, "i18n", `${locale}.json`), JSON.stringify(translationFor(doc, textFor)));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);
  const timeline = JSON.parse(readFileSync(path.join(box.workdir, "timeline.json"), "utf8"));
  const gap = framesFor(msToSamples(GAP_MS));

  const run = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en,ko,ja"], run.ctx), EXIT.lint, "ja alone is over");

  // en: the overrun passes the slide change; the next window's first line starts a gap after it.
  const en = dubArtifacts(box.workdir, "en");
  assert.ok(existsSync(en.track("m4a")), "the English track was written");
  const enFit = JSON.parse(readFileSync(en.fit, "utf8"));
  assert.deepEqual(enFit.over, []);
  const [, questions, next] = enFit.windows;
  assert.deepEqual([questions.lines, questions.tempo, questions.slack_frames, questions.over, questions.absorbed, questions.overrun_seconds], [["x9fe"], MAX_TEMPO, -5, false, "next-slack", 0.17]);
  assert.deepEqual([next.lines, next.tempo, next.shifted_frames, next.over], [["b3tn"], 1, 10, false]);
  assert.equal(enFit.windows.filter((window) => window.shifted_frames).length, 1, "only the window after the overrun moved");
  const enTimeline = JSON.parse(readFileSync(en.timeline, "utf8"));
  const spoke = enTimeline.lines.find((line) => line.id === "x9fe");
  const waited = enTimeline.lines.find((line) => line.id === "b3tn");
  assert.equal(spoke.end_frame, questions.end_frame - framesFor(msToSamples(GUARD_MS)) + 5);
  assert.equal(waited.start_frame, spoke.end_frame + gap, "the next line waits a gap after the overrun, so no two clips overlap");
  assert.equal(enTimeline.windows[1].absorbed, "next-slack", "the dub's timeline carries the window's record too");
  assert.equal(enTimeline.tempo_max, MAX_TEMPO);
  assert.equal(parseWav(readFileSync(en.narration)).samples.length, timeline.total_frames * SAMPLES_PER_FRAME);
  assert.match(run.out.stdout, /^en: .*1 of 5 windows sped up \(max 1\.15x\); 1 window ran 0\.17 s long: absorbed by the pause after it \(questions\); /m);

  // ko: no room after the window, so it alone goes past 1.15x, and the next window stays put.
  const ko = dubArtifacts(box.workdir, "ko");
  assert.ok(existsSync(ko.track("m4a")));
  const koFit = JSON.parse(readFileSync(ko.fit, "utf8"));
  assert.deepEqual(koFit.over, []);
  const [hook, after] = koFit.windows;
  assert.deepEqual([hook.lines, hook.tempo, hook.over, hook.absorbed, hook.overrun_seconds], [["k7p2", "m4qa"], 1.21, false, "tempo", 0.23]);
  assert.ok(hook.slack_frames >= 0, "at its own tempo the window fits again");
  assert.deepEqual([after.tempo, after.shifted_frames], [1, undefined]);
  assert.equal(koFit.tempo_max, 1.21);
  assert.ok(existsSync(path.join(ko.audio, "m4qa.x1.21.wav")), "the faster take is kept beside the clip");
  assert.ok(existsSync(path.join(ko.audio, "m4qa.x1.15.wav")), "after the 1.15x one that did not fit");
  assert.match(run.out.stdout, /^ko: .*1 of 5 windows sped up \(max 1\.21x\); 1 window ran 0\.23 s long: sped up to 1\.21x \(hook\); /m);

  // ja: 0.6 s is past the tolerance, so the window is over and the translator gets its budget.
  const ja = dubArtifacts(box.workdir, "ja");
  assert.ok(!existsSync(ja.track("m4a")));
  const jaFit = JSON.parse(readFileSync(ja.fit, "utf8"));
  assert.deepEqual(jaFit.over.map((line) => [line.id, line.chars, line.window_over_seconds]), [["x9fe", 34, 0.6]]);
  assert.deepEqual([jaFit.windows[1].over, jaFit.windows[1].absorbed, jaFit.windows[1].tempo], [true, undefined, MAX_TEMPO]);
  assert.match(run.out.stdout, /ja: .*1 windows do not fit even at 1.15x/);
  assert.doesNotMatch(run.out.stdout, /ja: .*ran .* long/);

  const status = capture(box, server, ffmpeg);
  await main(["status", "--slug", box.slug], status.ctx);
  assert.match(status.out.stdout, /dubs: en current \(en\.m4a\); ja over \(1 lines to shorten \(dubs\/ja\/fit\.json\)\); ko current \(ko\.m4a\)/);

  // The dry run plans with the same tolerance.
  const dry = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en", "--dry-run"], dry.ctx), EXIT.ok);
  assert.match(dry.out.stdout, /would not fit even at 1\.15x(; 1 window ran [\d.]+ s long: .*)?$/m);
});

test("--keep-fitting gives a retaken line its earlier take back when the retake no longer fits its window", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  // The opening window is tight already: its two lines fit only sped up.
  writeFileSync(path.join(box.dir, "i18n", "ko.json"), JSON.stringify(translationFor(doc, (line) => (line.id === "k7p2" ? "k".repeat(42) : line.id === "m4qa" ? "m".repeat(46) : `KO ${line.id}`))));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);
  const made = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "ko"], made.ctx), EXIT.ok, made.out.stdout + made.out.stderr);
  const ko = dubArtifacts(box.workdir, "ko");
  const take = path.join(ko.audio, "k7p2.wav");
  const earlier = readFileSync(take);
  const key = JSON.parse(readFileSync(ko.cache, "utf8")).lines.k7p2;
  const flags = path.join(box.workdir, "review", "check-flags.ko.json");
  mkdirSync(path.dirname(flags), { recursive: true });
  writeFileSync(flags, JSON.stringify({ flags: ["k7p2"] }));

  // The voice now reads the line three times as slowly: the retake cannot fit even at MAX_TEMPO.
  server.stretch = 3;
  const kept = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "ko", "--redo", flags, "--keep-fitting"], kept.ctx), EXIT.ok, kept.out.stdout + kept.out.stderr);
  assert.match(kept.out.stdout, /^ko: kept the earlier take of k7p2: the retake did not fit its window$/m);
  assert.match(kept.out.stdout, /^ko: 1 requests synthesized/m, "the retake was bought, then set aside");
  assert.ok(readFileSync(take).equals(earlier), "the earlier take is back on disk");
  const cache = JSON.parse(readFileSync(ko.cache, "utf8"));
  assert.equal(cache.lines.k7p2, key);
  assert.match(cache.stretched.k7p2, new RegExp(`^${key}@1\\.\\d\\d$`), "its sped-up copy was made again from the earlier take");
  const fit = JSON.parse(readFileSync(ko.fit, "utf8"));
  assert.deepEqual([fit.over, fit.kept], [[], ["k7p2"]]);
  assert.deepEqual(JSON.parse(readFileSync(ko.timeline, "utf8")).kept, ["k7p2"], "the track's record names the kept line for the languages batch");
  assert.ok(existsSync(ko.track("m4a")));

  // Without the flag the long retake stands and the window is reported over, as before.
  const plain = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "ko", "--redo", flags], plain.ctx), EXIT.lint);
  const over = JSON.parse(readFileSync(ko.fit, "utf8"));
  assert.ok(over.over.some((line) => line.id === "k7p2"), JSON.stringify(over.over));
  assert.equal(over.kept, undefined);
  assert.ok(!readFileSync(take).equals(earlier), "the long take stays");

  // --keep-fitting means nothing without a retake to keep from.
  const alone = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "ko", "--keep-fitting"], alone.ctx), EXIT.usage);
  assert.match(alone.out.stderr, /--keep-fitting goes with --redo/);
});

test("--line-by-line sends one request a line, so a scene is never paid for twice", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(doc, (line) => `EN ${line.id}`)));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);

  const before = server.calls.length;
  const run = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en", "--line-by-line"], run.ctx), EXIT.ok);
  const bodies = server.calls.slice(before).filter((call) => !call.url.endsWith("/status")).map((call) => JSON.parse(call.init.body));
  const lines = [...eachLine(doc)].length;
  assert.ok(lines > [...new Set([...eachLine(doc)].map(({ scene }) => scene.id))].length, "the fixture has scenes of more than one line");
  assert.equal(bodies.length, lines, "one request for each line");
  assert.ok(bodies.every((body) => body.segments.length === 1), "each request carries a single line");
  assert.doesNotMatch(run.out.stdout, /fallback/);
  assert.ok(existsSync(dubArtifacts(box.workdir, "en").track("m4a")));
});

test("a STOP file ends a dub as incomplete: the takes so far are kept, no fit report, timeline or track is written, and the rerun buys only the rest", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  for (const locale of ["en", "ja"]) writeFileSync(path.join(box.dir, "i18n", `${locale}.json`), JSON.stringify(translationFor(doc, (line) => `${locale} ${line.id}`)));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);
  const posts = () => server.calls.filter((call) => call.url.endsWith("/api/video/speech")).length;
  const narrated = posts();
  const stop = path.join(box.work, "STOP");
  // The owner drops a STOP file while the dub's request number `dropAt` is being answered.
  let dropAt = null;
  const owner = {
    calls: server.calls,
    fetchImpl: async (url, init) => {
      const response = await server.fetchImpl(url, init);
      if (url.endsWith("/api/video/speech") && posts() - narrated === dropAt) writeFileSync(stop, "");
      return response;
    },
  };
  const dub = async (...args) => {
    const { ctx, out } = capture(box, owner, ffmpeg);
    return { code: await main(["dub", "--slug", box.slug, ...args], ctx), ...out };
  };
  const en = dubArtifacts(box.workdir, "en");
  const made = () => [en.fit, en.timeline, en.narration, en.track("m4a")].filter((file) => existsSync(file));
  const { requests } = dubRequests(loadProject({ slug: box.slug, root: box.root }), "en");
  assert.equal(requests.length, 3, "a request a scene");

  // A STOP file already there: nothing is bought.
  writeFileSync(stop, "");
  const before = await dub("--locale", "en");
  assert.equal(before.code, EXIT.incomplete, before.stderr);
  assert.match(before.stdout, /^en: stopped by the STOP file; 0 of 3 requests done, rerun to continue$/m);
  assert.equal(posts(), narrated);
  assert.deepEqual(made(), []);

  // Dropped while the first request is answered: its takes are kept, and the next locale is not started.
  rmSync(stop);
  dropAt = 1;
  const stopped = await dub("--locale", "en,ja");
  assert.equal(stopped.code, EXIT.incomplete, stopped.stderr);
  assert.match(stopped.stdout, /^en: stopped by the STOP file; 1 of 3 requests done, rerun to continue$/m);
  assert.doesNotMatch(stopped.stdout, /^(ja|next)\b/m, "the STOP file stops the next locale too, and check-audio is not next");
  assert.equal(posts(), narrated + 1);
  const cache = JSON.parse(readFileSync(en.cache, "utf8"));
  assert.deepEqual(Object.keys(cache.lines), requests[0].lines.map((line) => line.id));
  for (const line of requests[0].lines) {
    assert.equal(cache.lines[line.id], line.key, `${line.id}'s take is kept`);
    assert.ok(existsSync(path.join(en.audio, `${line.id}.wav`)));
  }
  assert.deepEqual(made(), [], "no fit report, timeline or track");
  assert.equal(existsSync(dubArtifacts(box.workdir, "ja").dir), false);

  // With the STOP file still there, the next run stops before it pays for anything.
  const held = await dub("--locale", "en");
  assert.equal(held.code, EXIT.incomplete);
  assert.match(held.stdout, /^en: stopped by the STOP file; 0 of 2 requests done/m);
  assert.equal(posts(), narrated + 1);

  rmSync(stop);
  const resumed = await dub("--locale", "en");
  assert.equal(resumed.code, EXIT.ok, resumed.stderr);
  assert.equal(posts(), narrated + 3, "only the two requests left are synthesized");
  assert.match(resumed.stdout, /^en: 2 requests synthesized \(20 billable characters\), 1 reused;/m);
  assert.deepEqual(made(), [en.fit, en.timeline, en.narration, en.track("m4a")]);

  // A retake the STOP file ends leaves the made track as it was, and the next plain run lays the
  // takes out again without buying any (the worker's next run, automation/flow.mjs makeDub).
  const flags = path.join(box.workdir, "review", "check-flags.en.json");
  mkdirSync(path.dirname(flags), { recursive: true });
  writeFileSync(flags, JSON.stringify({ flags: [requests[0].lines[0].id, requests[2].lines[0].id] }));
  const hashes = () => Promise.all(made().map((file) => sha256File(file)));
  const kept = await hashes();
  dropAt = posts() - narrated + 1;
  const retake = await dub("--locale", "en", "--redo", flags);
  assert.equal(retake.code, EXIT.incomplete, retake.stderr);
  assert.match(retake.stdout, /^en: stopped by the STOP file; 1 of 2 requests done, rerun to continue$/m);
  assert.deepEqual(await hashes(), kept, "the fit report, timeline and track are the last made ones");
  rmSync(stop);
  const paid = posts();
  const remade = await dub("--locale", "en");
  assert.equal(remade.code, EXIT.ok, remade.stderr);
  assert.equal(posts(), paid, "every take is in the cache");
  assert.match(remade.stdout, /^en: 0 requests synthesized \(0 billable characters\), 3 reused;/m);
});

test("dub refuses what it cannot do: an Azure voice, a missing timeline, a bad locale or format", async () => {
  const box = sandbox();
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  const azure = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], azure.ctx), EXIT.owner);
  assert.match(azure.out.stderr, /Gemini voice/);

  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(geminiDoc(fixture()), null, 2)}\n`);
  const untimed = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], untimed.ctx), EXIT.usage);
  assert.match(untimed.out.stderr, /run tts first/);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "fr"], capture(box, server, ffmpeg).ctx), EXIT.usage);
  assert.equal(await main(["dub", "--slug", box.slug, "--format", "ogg"], capture(box, server, ffmpeg).ctx), EXIT.usage);

  await narrate(box, server, ffmpeg);
  const missing = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], missing.ctx), EXIT.lint, "no translation yet");
  assert.match(missing.out.stdout, /en: no track; 7 lines have no current translation/);
});

test("dub refuses a drama whose characters speak with exit 3, so the worker skips that locale, and dubs a drama the narrator tells alone, cast or not", async () => {
  const { dramaFixture, explainerFixture } = await import("../core/fixtures/load.mjs");
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  const box = sandbox("fixture-drama", "drama");
  const doc = dramaFixture();
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  const spoken = capture(box, server, ffmpeg);
  // Exit 3 is the owner's, which the worker's makeDub records as a skipped dub (giveUpDub) and the
  // video goes on; a usage error (exit 2) would block the video instead.
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], spoken.ctx), EXIT.owner);
  assert.match(spoken.out.stderr, /^a drama whose characters speak cannot be dubbed yet: line x9fe in scene farewell is spoken by jingwei \(精衛\)/m);
  assert.equal(server.calls.length, 0, "a refused drama asks nothing of the speech server");

  // The same drama with every line the narrator's: its cast stays, drawn and never heard, the way
  // a brand story's recurring figures are (core/story.mjs).
  const narrated = { ...doc, scenes: doc.scenes.map((scene) => ({ ...scene, lines: scene.lines.map(({ speaker, ...line }) => line) })) };
  assert.ok(narrated.characters.length > 0);
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(narrated, null, 2)}\n`);
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(narrated, (line) => `EN ${line.id}`)));
  await narrate(box, server, ffmpeg);
  const told = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en", "--dry-run"], told.ctx), EXIT.ok, told.out.stdout + told.out.stderr);
  assert.match(told.out.stdout, /^en: \d+ requests, \d+ to synthesize/m);

  // A cute explainer has no cast at all.
  const explainer = sandbox("fixture-explainer", "explainer");
  const plain = explainerFixture();
  assert.deepEqual(plain.characters ?? [], []);
  mkdirSync(path.join(explainer.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(explainer.dir, "i18n", "en.json"), JSON.stringify(translationFor(plain, (line) => `EN ${line.id}`)));
  await narrate(explainer, server, ffmpeg);
  const card = capture(explainer, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", explainer.slug, "--locale", "en", "--dry-run"], card.ctx), EXIT.ok, card.out.stdout + card.out.stderr);
  assert.match(card.out.stdout, /^en: \d+ requests, \d+ to synthesize/m);
});

test("a dub of an illustrated video carries the music bed and the cut's effects track in its own format, and status marks it stale when they change", async () => {
  const { illustratedFixture, illustratedBrief } = await import("../core/fixtures/load.mjs");
  const { mixHash, sfxHash } = await import("../core/drama.mjs");
  const { speechHash } = await import("../core/timeline.mjs");
  const { readJson } = await import("../core/paths.mjs");
  const slug = "ranking-first";
  const box = sandbox(slug, "illustrated");
  const doc = { ...illustratedFixture(), slug, voice: { provider: "gemini", name: "Sulafat", style: "說書人" } };
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  writeFileSync(path.join(box.dir, "brief.md"), illustratedBrief());
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(doc, (line) => `EN ${line.id}`)));
  // The owner's licensed bed and effect set, as assemble reads them (docs/videos/ILLUSTRATED.md).
  mkdirSync(path.join(box.work, "_music"), { recursive: true });
  writeFileSync(path.join(box.work, "_music", "bed.mp3"), "bed bytes");
  const sfxDir = path.join(box.work, "_sfx", "studio-a");
  mkdirSync(sfxDir, { recursive: true });
  const sounds = {};
  for (const name of ["stamp", "whoosh", "pop"]) {
    writeFileSync(path.join(sfxDir, `${name}.wav`), `${name} bytes`);
    sounds[name] = { file: `${name}.wav` };
  }
  writeFileSync(path.join(sfxDir, "manifest.json"), JSON.stringify({ source: "test", license: "test", sounds }));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg, slug);
  const timeline = readJson(path.join(box.workdir, "timeline.json"));

  // Before the cut is assembled: the bed is mixed, the effects wait for assemble.
  const early = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", slug, "--locale", "en", "--format", "mp3"], early.ctx), EXIT.ok);
  assert.match(early.out.stdout, /en: .*; with the music bed; .*en\.mp3/);
  assert.match(early.out.stdout, /no effects track yet: run assemble first/);
  const en = dubArtifacts(box.workdir, "en");
  const mixed = ffmpeg.calls.filter((args) => args.includes("-filter_complex"));
  assert.ok(mixed.length >= 2, "a measurement pass and an encoding pass through the mix graph");
  const encode = mixed.at(-1);
  assert.ok(encode.includes(path.join(box.work, "_music", "bed.mp3")), "the bed is an input");
  assert.equal(encode.filter((arg) => arg === "-i").length, 2, "voice and bed, no effects yet");
  assert.deepEqual(encode.slice(encode.indexOf("-c:a"), encode.indexOf("-c:a") + 4), ["-c:a", "libmp3lame", "-b:a", "320k"], "the dub's upload format, not the cut's AAC");
  assert.match(encode.join(" "), /sidechaincompress|amix/);
  let record = readJson(en.timeline);
  assert.equal(record.mix_hash, mixHash(doc));
  assert.equal(record.sfx_hash, null, "no effects were carried");
  const waiting = capture(box, server, ffmpeg);
  await main(["status", "--slug", slug], waiting.ctx);
  assert.match(waiting.out.stdout, /dubs: en stale \(made without the video's music or sound effects; run dub again\)/);

  // The cut exists: its effects track is reused under the dub.
  mkdirSync(path.join(box.workdir, "build"), { recursive: true });
  writeFileSync(path.join(box.workdir, "build", "sfx.wav"), "effects bytes");
  writeFileSync(path.join(box.workdir, "checks.json"), JSON.stringify({ ok: true, speech_hash: speechHash(doc, readJson(path.join(box.videos, "lexicon.json"))), sfx_hash: sfxHash(doc) }));
  const calls = ffmpeg.calls.length;
  const full = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", slug, "--locale", "en", "--format", "mp3"], full.ctx), EXIT.ok);
  assert.match(full.out.stdout, /with the music bed and sound effects/);
  const withEffects = ffmpeg.calls.slice(calls).filter((args) => args.includes("-filter_complex")).at(-1);
  assert.ok(withEffects.includes(path.join(box.workdir, "build", "sfx.wav")));
  assert.equal(withEffects.filter((arg) => arg === "-i").length, 3, "voice, bed and effects");
  record = readJson(en.timeline);
  assert.equal(record.sfx_hash, sfxHash(doc));
  const current = capture(box, server, ffmpeg);
  await main(["status", "--slug", slug], current.ctx);
  assert.match(current.out.stdout, /dubs: en current \(en\.mp3\)/);

  // A louder bed in the script is a different mix: the dub is stale until made again.
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify({ ...doc, music: { ...doc.music, gain_db: -16 } }, null, 2)}\n`);
  const louder = capture(box, server, ffmpeg);
  await main(["status", "--slug", slug], louder.ctx);
  assert.match(louder.out.stdout, /dubs: en stale/);

  // A missing bed file is the owner's to put back, not a dry track.
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify({ ...doc, music: { track: "gone.mp3" } }, null, 2)}\n`);
  const gone = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", slug, "--locale", "en", "--format", "mp3"], gone.ctx), EXIT.usage);
  assert.match(gone.out.stderr, /cannot carry the music bed: music.track gone.mp3 is not in/);
});

test("a dub holds a scored track to the cut's length, sets it under its own voice, and says where its lines speak over loud music", async () => {
  const { illustratedFixture, illustratedBrief } = await import("../core/fixtures/load.mjs");
  const { readJson } = await import("../core/paths.mjs");
  const slug = "ranking-first";
  const box = sandbox(slug, "illustrated");
  const { sfx: _sfx, ...plain } = illustratedFixture();
  const doc = { ...plain, slug, voice: { provider: "gemini", name: "Sulafat", style: "說書人" }, music: { track: "score.wav", scored: true } };
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  writeFileSync(path.join(box.dir, "brief.md"), illustratedBrief());
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(doc, (line) => `EN ${line.id}`)));
  mkdirSync(path.join(box.work, "_music"), { recursive: true });
  writeFileSync(path.join(box.work, "_music", "score.wav"), "score bytes");
  const server = fakeServer();
  // ffmpeg that also answers the two questions a scored track asks: how many samples the track
  // decodes to (astats) and how loud it is every 100 ms as it enters the mix (ebur128).
  const plainFfmpeg = fakeFfmpeg();
  const score = { samples: 0, lufs: -40 };
  const ffmpeg = {
    ...plainFfmpeg,
    run: async (file, args) => {
      const joined = args.join(" ");
      if (joined.includes("astats=")) {
        plainFfmpeg.calls.push(args);
        return { stdout: "", stderr: `Number of samples: ${score.samples}\n` };
      }
      if (joined.includes("ebur128")) {
        plainFfmpeg.calls.push(args);
        const windows = Array.from({ length: Math.floor(score.samples / 4800) }, (_, index) => `[Parsed_ebur128_0 @ 0x0] t: ${((index + 1) / 10).toFixed(1)}  TARGET:-23 LUFS    M: ${score.lufs.toFixed(1)} S:-120.7     I: ${score.lufs.toFixed(1)} LUFS       LRA:   0.0 LU  FTPK: -30.0 -30.0 dBFS  TPK: -30.0 -30.0 dBFS`);
        return { stdout: "", stderr: `${windows.join("\n")}\nSummary:\n  Integrated loudness:\n    I: ${score.lufs.toFixed(1)} LUFS\n  True peak:\n    Peak: -30.0 dBFS\n` };
      }
      return plainFfmpeg.run(file, args);
    },
  };
  await narrate(box, server, ffmpeg, slug);
  const timeline = readJson(path.join(box.workdir, "timeline.json"));
  const cut = timeline.total_frames * SAMPLES_PER_FRAME;
  const dub = async () => {
    const run = capture(box, server, ffmpeg);
    const code = await main(["dub", "--slug", slug, "--locale", "en", "--format", "mp3"], run.ctx);
    return { code, ...run.out };
  };

  // A track three seconds short was built for another cut: nothing is mixed.
  score.samples = cut - 3 * SAMPLE_RATE;
  const short = await dub();
  assert.equal(short.code, EXIT.usage, short.stdout + short.stderr);
  assert.match(short.stderr, /the dub cannot carry the music: music\.track score\.wav is a scored track of \d+\.\d{3} s, 3\.000 s shorter than the \d+\.\d{3} s cut/);
  assert.equal(existsSync(dubArtifacts(box.workdir, "en").timeline), false);

  // The right length and quiet under every line: mixed once through, no loop, no compressor.
  // The fake's mix reads -20 LUFS with peaks that make the normalization dynamic (0.5 dB), so
  // the track is mixed 6.5 dB down and sits at its own -40 LUFS in the finished dub.
  score.samples = cut;
  const calls = plainFfmpeg.calls.length;
  const quiet = await dub();
  assert.equal(quiet.code, EXIT.ok, quiet.stdout + quiet.stderr);
  assert.doesNotMatch(quiet.stdout, /WARNING/);
  const encode = plainFfmpeg.calls.slice(calls).filter((args) => args.includes("-filter_complex") && args.includes("libmp3lame")).at(-1);
  assert.ok(encode.includes(path.join(box.work, "_music", "score.wav")), "the score is an input");
  assert.equal(encode.includes("-stream_loop"), false, "a score is not looped");
  const graph = encode[encode.indexOf("-filter_complex") + 1];
  assert.doesNotMatch(graph, /sidechaincompress|afade/);
  assert.match(graph, /apad=whole_dur=\d+\.\d{6},volume=-6\.5dB\[ducked\];/);
  let record = readJson(dubArtifacts(box.workdir, "en").timeline);
  assert.equal(record.music_score.gain_db, -6.5);
  assert.equal(record.music_score.normalization, "dynamic");
  assert.equal(record.music_score.loudest_under_speech.lufs, -33.5);
  assert.deepEqual(record.music_score.problems, []);
  assert.ok(record.music_score.speech_stretches > 0);

  // The same track loud where this dub speaks: the dub is written, and says where.
  score.lufs = -28;
  const loud = await dub();
  assert.equal(loud.code, EXIT.ok, loud.stdout + loud.stderr);
  assert.match(loud.stdout, /^ {2}WARNING the score is at -21\.5 LUFS under speech from \d+\.\d{2} to \d+\.\d{2} s \(lines? [^)]+\), above -26 ± 2/m);
  assert.match(loud.stdout, /the score was built around the zh-TW lines .* set music\.duck_db .* the track was written all the same/);
  record = readJson(dubArtifacts(box.workdir, "en").timeline);
  assert.ok(record.music_score.problems.length >= 1);
  assert.match(record.music_score.problems[0], /^the score is at -21\.5 LUFS under speech/);
  assert.ok(existsSync(dubArtifacts(box.workdir, "en").track("mp3")), "the track is there");
});

test("a dub run by hand while another producer holds the project asks for no speech and writes no track", async () => {
  const box = sandbox();
  const doc = geminiDoc(fixture());
  writeFileSync(path.join(box.dir, "video.json"), JSON.stringify(doc));
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(doc, (line) => `EN ${line.id}`)));
  const server = fakeServer();
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);
  writeFileSync(path.join(box.workdir, LEASE_FILE), JSON.stringify({ schema_version: 1, token: "11111111-2222-3333-4444-555555555555", owner: "auto", pid: 4242, host: "video-worker-elsewhere", boot_id: null, start_ticks: null, acquired_at: "2026-10-07T00:00:00.000Z" }));
  const calls = server.calls.length;
  const run = capture(box, server, ffmpeg);
  assert.equal(await main(["dub", "--slug", box.slug, "--locale", "en"], run.ctx), EXIT.owner);
  assert.match(run.out.stderr, /auto \(pid 4242 on video-worker-elsewhere.*nothing was sent or written/);
  assert.equal(server.calls.length, calls, "no speech request, not even the status");
  assert.equal(existsSync(dubArtifacts(box.workdir, "en").timeline), false);
});

// --- several syntheses at once (VIDEO_SPEECH_CONCURRENCY, tts/concurrency.mjs) ------------------

const SPEECH_POST = /\/api\/video\/speech$/;

/**
 * A server whose syntheses are held a few turns of the event loop, the later ones fewer, so
 * answers come back out of order (a refusal comes back at once). It counts how many are out at
 * once, in all and per body; `answer(index)` may answer a synthesis in the server's place.
 */
function overlappingServer({ answer = () => null } = {}) {
  const server = fakeServer();
  const seen = { out: 0, most: 0, posts: 0, mostPerBody: 0, bodies: new Map(), log: [] };
  const inner = server.fetchImpl;
  server.seen = seen;
  server.fetchImpl = async (url, init) => {
    if (!SPEECH_POST.test(url)) return inner(url, init);
    const order = seen.posts++;
    seen.out += 1;
    seen.most = Math.max(seen.most, seen.out);
    seen.bodies.set(init.body, (seen.bodies.get(init.body) ?? 0) + 1);
    seen.mostPerBody = Math.max(seen.mostPerBody, seen.bodies.get(init.body));
    seen.log.push(seen.out);
    try {
      const response = answer(order) ?? (await inner(url, init));
      if (response.ok) for (let tick = 0; tick < 8 - (order % 8); tick++) await new Promise((resolve) => setImmediate(resolve));
      return response;
    } finally {
      seen.out -= 1;
      seen.bodies.set(init.body, seen.bodies.get(init.body) - 1);
      seen.log.push(-seen.out);
    }
  };
  return server;
}

/**
 * The fixture with each scene told twice, so a dub has six requests: enough for several to be
 * out while more wait, after the first goes alone.
 */
function twiceTold(doc) {
  const again = doc.scenes.map((scene) => ({
    ...scene,
    id: `${scene.id}-again`,
    chapter: `${scene.chapter}（再談）`,
    lines: scene.lines.map((line) => ({ ...line, id: `${line.id.slice(0, 3)}${line.id.endsWith("z") ? "y" : "z"}` })),
  }));
  return { ...doc, scenes: [...doc.scenes, ...again] };
}

/** A Gemini-voiced fixture told twice with an en translation, narrated, ready to dub. */
async function dubbable(server, textFor = (line) => `EN ${line.id}`) {
  const box = sandbox();
  const doc = twiceTold(geminiDoc(fixture()));
  writeFileSync(path.join(box.dir, "video.json"), `${JSON.stringify(doc, null, 2)}\n`);
  mkdirSync(path.join(box.dir, "i18n"), { recursive: true });
  writeFileSync(path.join(box.dir, "i18n", "en.json"), JSON.stringify(translationFor(doc, textFor)));
  const ffmpeg = fakeFfmpeg();
  await narrate(box, server, ffmpeg);
  const posts = () => server.calls.filter((call) => SPEECH_POST.test(call.url)).length;
  const dub = async (env, ...args) => {
    const { ctx, out } = capture(box, server, ffmpeg, env);
    return { code: await main(["dub", "--slug", box.slug, "--locale", "en", ...args], ctx), ...out };
  };
  const lines = [...eachLine(doc)].map(({ line }) => line.id);
  const requests = () => dubRequests(loadProject({ slug: box.slug, root: box.root }), "en").requests;
  return { box, doc, lines, requests, posts, dub, en: dubArtifacts(box.workdir, "en"), journal: path.join(box.workdir, "audio", "speech-journal") };
}

test("dub sends several syntheses at once and leaves the cache, layout, track and report one at a time leaves", async () => {
  const server = overlappingServer();
  const { dub, en, lines, posts, journal } = await dubbable(server);
  const outcome = async (env, ...args) => {
    rmSync(en.dir, { recursive: true, force: true });
    const run = await dub(env, ...args);
    assert.equal(run.code, EXIT.ok, run.stdout + run.stderr);
    return { ...run, files: [en.cache, en.fit, en.timeline, en.narration].map((file) => readFileSync(file, "utf8")) };
  };
  for (const mode of [[], ["--line-by-line"]]) {
    const before = posts();
    const one = await outcome({ VIDEO_SPEECH_CONCURRENCY: "1" }, ...mode);
    const sequential = posts() - before;
    server.seen.most = 0;
    const four = await outcome({ VIDEO_SPEECH_CONCURRENCY: "4" }, ...mode);
    assert.equal(posts() - before, sequential * 2, `${mode} each run buys the same requests`);
    assert.ok(server.seen.most > 1 && server.seen.most <= 4, `${mode} several out at once, at most four (${server.seen.most})`);
    assert.deepEqual(four, one, `${mode} the same cache.json, fit.json, timeline, narration, report and exit code`);
  }
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(en.cache, "utf8")).lines), lines, "cache.json in the script's order");
  assert.deepEqual(readdirSync(journal), [], "every entry released once its takes are saved");
});

test("dub with several out stops on a STOP file after those finish, and the rerun buys only the requests left", async () => {
  const server = overlappingServer();
  const { box, dub, en, posts, requests, journal } = await dubbable(server);
  const planned = requests();
  const stop = path.join(box.work, "STOP");
  const narrated = posts();
  // The owner drops a STOP file while the second request is answered, with more already out.
  const inner = server.fetchImpl;
  server.fetchImpl = async (url, init) => {
    const response = await inner(url, init);
    if (SPEECH_POST.test(url) && posts() - narrated >= 2) writeFileSync(stop, "");
    return response;
  };
  const stopped = await dub({ VIDEO_SPEECH_CONCURRENCY: "4" });
  server.fetchImpl = inner;
  assert.equal(stopped.code, EXIT.incomplete, stopped.stderr);
  const bought = posts() - narrated;
  assert.ok(bought > 2 && bought < planned.length, `the requests already out finished (${bought})`);
  assert.match(stopped.stdout, new RegExp(`^en: stopped by the STOP file; ${bought} of ${planned.length} requests done, rerun to continue$`, "m"));
  const done = planned.slice(0, bought);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(en.cache, "utf8")).lines), done.flatMap((request) => request.lines.map((line) => line.id)), "every take paid for is kept, in the script's order");
  assert.deepEqual(stopped.stdout.split("\n").filter((line) => /^en [^:]+: \d+ lines$/.test(line)), done.map((request) => `en ${request.id}: ${request.lines.length} lines`), "reported in the requests' order");
  assert.ok(!existsSync(en.fit) && !existsSync(en.timeline), "no fit report or timeline");
  assert.deepEqual(readdirSync(journal), [], "nothing is left out or unsaved");

  rmSync(stop);
  const resumed = await dub({ VIDEO_SPEECH_CONCURRENCY: "4" });
  assert.equal(resumed.code, EXIT.ok, resumed.stderr);
  assert.equal(posts() - narrated, planned.length, "no request is bought twice");
  assert.match(resumed.stdout, new RegExp(`^en: ${planned.length - bought} requests synthesized \\(\\d+ billable characters\\), ${bought} reused;`, "m"));
});

test("a busy or rate-limited answer drops dub to one synthesis at a time for the rest of the run", async () => {
  // The second synthesis, the first of several out together, meets the routes' rate limit once.
  let refuse = null;
  const server = overlappingServer({
    answer: (order) => (order === refuse ? Response.json({ code: "rate_limit_exceeded", detail: "too many requests" }, { status: 429, headers: { "Retry-After": "1" } }) : null),
  });
  const { dub, posts, requests } = await dubbable(server);
  refuse = server.seen.posts + 1;
  const before = posts();
  server.seen.log = [];
  const run = await dub({ VIDEO_SPEECH_CONCURRENCY: "4" });
  assert.equal(run.code, EXIT.ok, run.stdout + run.stderr);
  assert.match(run.stdout, /^en: the speech service answered HTTP 429 rate_limit_exceeded: one request at a time for the rest of the run$/m);
  // The log holds how many are out after each start (positive) and each end (negative or -0).
  const log = server.seen.log;
  assert.ok(Math.max(...log) > 1, `several were out before the refusal (${log})`);
  const peak = log.indexOf(Math.max(...log));
  const drained = log.findIndex((value, index) => index > peak && Object.is(value, -0));
  assert.ok(drained > 0 && drained < log.length - 1, `requests were left after the refusal (${log})`);
  assert.ok(log.slice(drained + 1).every((value) => value === 1 || Object.is(value, -0)), `one at a time afterwards (${log})`);
  assert.equal(posts() - before, requests().length, "every request answered once: the refused one was sent again by the client");
  assert.equal(server.seen.posts - refuse + 1, requests().length + 1, "and nothing else was sent twice");
});

test("dub never has the same synthesis out twice, and takes one an earlier run bought from the journal", async () => {
  // Every line says the same words, so --line-by-line sends one body for all of them.
  const server = overlappingServer();
  const { box, dub, posts, journal } = await dubbable(server, () => "Same words.");
  const before = posts();
  const calls = server.calls.length;
  server.seen.mostPerBody = 0;
  const run = await dub({ VIDEO_SPEECH_CONCURRENCY: "4" }, "--line-by-line");
  assert.equal(run.code, EXIT.ok, run.stdout + run.stderr);
  const bodies = server.calls.slice(calls).filter((call) => SPEECH_POST.test(call.url)).map((call) => call.init.body);
  assert.equal(new Set(bodies).size, 1, "one body for every line");
  assert.equal(server.seen.mostPerBody, 1, "a body is never out twice at once, so the journal never holds this run's own request");
  // Within a request the same body comes from the journal, as it always did; the next request
  // buys a take of its own only once the one before is saved and released, as one at a time does.
  const { requests } = dubRequests(loadProject({ slug: box.slug, root: box.root }), "en");
  assert.equal(posts() - before, requests.length, "one synthesis a request");
  assert.deepEqual(readdirSync(journal), []);

  // A run that stopped after an answer came back, before cache.json had it: the journal holds it.
  const other = overlappingServer();
  const { dub: dubOther, posts: postsOther, journal: journalOther, box: otherBox } = await dubbable(other);
  const planned = dubRequests(loadProject({ slug: otherBox.slug, root: otherBox.root }), "en").requests;
  const kept = planned[1];
  const { openSpeechJournal } = await import("../tts/speech-journal.mjs");
  const take = await other.fetchImpl("https://example.test/api/video/speech", { method: "POST", body: JSON.stringify(kept.body) });
  await openSpeechJournal(journalOther).wrap(async () => ({ wav: Buffer.from(await take.arrayBuffer()), billable: 10 }))(kept.body);
  const paid = postsOther();
  const resumed = await dubOther({ VIDEO_SPEECH_CONCURRENCY: "4" });
  assert.equal(resumed.code, EXIT.ok, resumed.stdout + resumed.stderr);
  assert.equal(postsOther() - paid, planned.length - 1, "the kept answer is not bought again");
  assert.match(resumed.stdout, /^ {2}1 answers paid for by an earlier run came from the speech journal, not bought again$/m);
  assert.deepEqual(readdirSync(journalOther), []);
});
