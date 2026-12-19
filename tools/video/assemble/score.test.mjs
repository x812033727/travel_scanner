// A scored track (music.scored, docs/videos/DRAMA.md §配樂軌): one file as long as the cut whose
// level already moves on purpose. The pure parts are tested on their arguments; the mix itself is
// made and measured with ffmpeg, as the cut's is, and skipped where ffmpeg is not installed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { DEFAULT_MUSIC, resolveMusic } from "../core/drama.mjs";
import { encodeWav } from "../tts/wav.mjs";
import { fixture, fixtureLexicon, sandbox, writeAudioFixture } from "../core/fixtures/load.mjs";
import { estimateTimeline, FPS, speechHash, visualHash } from "../core/timeline.mjs";
import { EXIT } from "../cli.mjs";
import { run as assemble } from "./cli.mjs";
import {
  bedLevel,
  bedLoudnessArgs,
  checkBed,
  checkScore,
  decodedLengthArgs,
  loudestStretch,
  measureMixArgs,
  mixArgs,
  mixFilter,
  parseDecodedSeconds,
  SCORE_LENGTH_TOLERANCE_SECONDS,
  SCORE_MAX_LUFS,
  SCORE_MAX_SPEECH_LUFS,
  SCORE_PROBLEMS_LISTED,
  SCORE_TOLERANCE_LU,
  normalizationOf,
  scoreAgainst,
  scoreLengthProblem,
  scoreLevels,
  soundGraph,
  speechIntervals,
} from "./drama.mjs";
import { locateFfmpeg, runTool, ToolMissing } from "./ffmpeg.mjs";
import { ebur128Args, LOUDNESS, parseEbur128, parseLoudnorm } from "./plan.mjs";
import { duckedBedArgs, parseEbur128Windows } from "./sfx.mjs";
import { placeScore } from "./sound.mjs";

process.env.VIDEO_MIN_EPISODE_MINUTES ??= "0";

const SCORED = resolveMusic({ music: { track: "score.wav", scored: true } });
const filterOf = (args) => args[args.indexOf("-filter_complex") + 1];

async function ffmpegOr(t) {
  try { return await locateFfmpeg(); }
  catch (error) { if (error instanceof ToolMissing) { t.skip(error.message); return null; } throw error; }
}

test("a scored track plays once, as it was built: no loop, no fades, no compressor, and a wider range kept", () => {
  assert.deepEqual(SCORED, { gain_db: 0, duck_db: 0, fade_in_ms: 0, fade_out_ms: 0, track: "score.wav", scored: true });
  const graph = soundGraph("n.wav", { musicFile: "score.wav", music: SCORED }, 92);
  assert.deepEqual(graph.inputs, ["-i", "n.wav", "-t", "92.000000", "-i", "score.wav"], "not looped");
  assert.equal(graph.filter, [
    "[1:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:92.000000,asetpts=PTS-STARTPTS,apad=whole_dur=92.000000,volume=0dB[ducked]",
    "[0:a]aformat=sample_rates=48000:channel_layouts=mono,pan=stereo|c0=c0|c1=c0[voice]",
    "[voice][ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]",
  ].join(";"));
  assert.match(filterOf(measureMixArgs("n.wav", "score.wav", SCORED, 92)), /\[mix\]loudnorm=I=-14:TP=-1:LRA=20:print_format=json\[out\]$/);
  const measured = { input_i: "-23.1", input_tp: "-5.0", input_lra: "14.0", input_thresh: "-33.5", target_offset: "0.1" };
  assert.match(filterOf(mixArgs("n.wav", "score.wav", SCORED, 92, measured, "a.m4a")), /loudnorm=I=-14:TP=-1:LRA=20:measured_I=-23\.1/);
  // With effects the track is still input 1 and the effects input 2.
  assert.match(mixFilter(SCORED, 92, 2), /\[voice\]\[ducked\]\[effects\]amix=inputs=3/);
  // The script may still ask for ducking and fades on top; then they are in the graph.
  const more = mixFilter({ ...SCORED, duck_db: -6, fade_in_ms: 500, fade_out_ms: 2000, gain_db: -3 }, 92);
  assert.match(more, /apad=whole_dur=92\.000000,afade=t=in:st=0:d=0\.500,afade=t=out:st=90\.000000:d=2\.000,volume=-3dB\[bed\];/);
  assert.match(more, /asplit=2\[voice\]\[side\];\[bed\]\[side\]sidechaincompress=threshold=0\.03:ratio=1\.429:/);
  // The measurement of the track alone has no compressor either, and no narration in its graph.
  assert.equal(filterOf(duckedBedArgs("n.wav", "score.wav", SCORED, 92)), "[1:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:92.000000,asetpts=PTS-STARTPTS,apad=whole_dur=92.000000,volume=0dB[ducked];[ducked]ebur128=peak=true[out]");
});

test("a bed without music.scored is mixed exactly as before the field existed", () => {
  const bed = resolveMusic({ music: { track: "bed.mp3" } });
  assert.deepEqual(bed, { ...DEFAULT_MUSIC, track: "bed.mp3" });
  const graph = soundGraph("n.wav", { musicFile: "bed.mp3", music: bed }, 92);
  assert.deepEqual(graph.inputs, ["-i", "n.wav", "-stream_loop", "-1", "-t", "92.000000", "-i", "bed.mp3"]);
  assert.equal(graph.filter, [
    "[1:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:92.000000,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=1.500,afade=t=out:st=89.000000:d=3.000,volume=-20dB[bed]",
    "[0:a]aformat=sample_rates=48000:channel_layouts=mono,pan=stereo|c0=c0|c1=c0,asplit=2[voice][side]",
    "[bed][side]sidechaincompress=threshold=0.03:ratio=2:attack=30:release=500:makeup=1:level_sc=1[ducked]",
    "[voice][ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]",
  ].join(";"));
  // duck_db 0 on a bed keeps its compressor at ratio 1, as it always did. A fade of 0 ms is no
  // afade (ffmpeg would read d=0 as its default second); one fade set keeps the other out.
  const flat = mixFilter({ ...bed, duck_db: 0, fade_in_ms: 0, fade_out_ms: 0 }, 92);
  assert.match(flat, /^\[1:a\]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:92\.000000,asetpts=PTS-STARTPTS,volume=-20dB\[bed\];/);
  assert.match(flat, /sidechaincompress=threshold=0\.03:ratio=1:/);
  assert.match(mixFilter({ ...bed, fade_in_ms: 0 }, 92), /asetpts=PTS-STARTPTS,afade=t=out:st=89\.000000:d=3\.000,volume=-20dB\[bed\];/);
  assert.match(mixFilter({ ...bed, fade_out_ms: 0 }, 92), /asetpts=PTS-STARTPTS,afade=t=in:st=0:d=1\.500,volume=-20dB\[bed\];/);
  assert.match(filterOf(measureMixArgs("n.wav", "bed.mp3", bed, 92)), /loudnorm=I=-14:TP=-1:LRA=11:print_format=json\[out\]$/);
  assert.match(filterOf(duckedBedArgs("n.wav", "bed.mp3", bed, 92)), /\[bed\];\[0:a\]aformat=sample_rates=48000:channel_layouts=mono,pan=stereo\|c0=c0\|c1=c0\[side\];\[bed\]\[side\]sidechaincompress=threshold=0\.03:ratio=2:attack=30:release=500:makeup=1:level_sc=1\[ducked\];\[ducked\]ebur128=peak=true\[out\]$/);
});

test("a score is built for one cut: its decoded length must be the cut's, within half a second", () => {
  assert.equal(scoreLengthProblem("score.wav", 92.0, 92.0), null);
  assert.equal(scoreLengthProblem("score.wav", 92.0 + SCORE_LENGTH_TOLERANCE_SECONDS, 92.0), null);
  assert.equal(scoreLengthProblem("score.wav", 91.6, 92.0), null);
  assert.match(scoreLengthProblem("score.wav", 60, 92.033333), /music\.track score\.wav is a scored track of 60\.000 s, 32\.033 s shorter than the 92\.033 s cut: .*neither looped nor trimmed/);
  assert.match(scoreLengthProblem("score.wav", 95.2, 92), /3\.200 s longer than the 92\.000 s cut/);
  assert.match(scoreLengthProblem("score.wav", null, 92), /could not be decoded/);
  assert.deepEqual(decodedLengthArgs("x.wav").slice(2, 6), ["-i", "x.wav", "-map", "0:a:0"]);
  assert.equal(parseDecodedSeconds("[Parsed_astats_1 @ 0x55] Overall\n[Parsed_astats_1 @ 0x55] Number of samples: 4417600\n"), 92.033333333333333);
  assert.equal(parseDecodedSeconds("x.wav: Invalid data found when processing input\n"), null, "a file that did not decode");
});

test("the track is mixed at the opposite of the move the normalization will make", () => {
  // A mix at -23 LUFS is lifted 9 dB to -14: the track goes in 9 dB down, so its own levels are the finished mix's.
  const calm = { input_i: "-23.00", input_tp: "-11.00", input_lra: "6.00", input_thresh: "-33.50", target_offset: "0.30" };
  assert.deepEqual(normalizationOf(calm, SCORED), { gain_db: 9, linear: true, offset_db: 0, move_db: 9, peak_dbtp: -2, range_lu: 6 });
  assert.equal(scoreAgainst(SCORED, 9).gain_db, -9);
  assert.equal(scoreAgainst({ ...SCORED, gain_db: 2 }, 9.14).gain_db, -7.14, "the script's gain_db trims on top");
  assert.equal(scoreAgainst(SCORED, -2).gain_db, 2, "a hot narration raises it");
  assert.equal(scoreAgainst(SCORED, 9).scored, true);
  assert.throws(() => scoreAgainst(SCORED, NaN), /narration is silent/);
  // A voice whose peaks would pass the ceiling makes loudnorm work dynamically: it holds the
  // voice's peaks down and adds its offset, which music between lines gets in full.
  const peaky = { ...calm, input_tp: "-5.00", target_offset: "1.70" };
  assert.deepEqual(normalizationOf(peaky, SCORED), { gain_db: 9, linear: false, offset_db: 1.7, move_db: 10.7, peak_dbtp: 4, range_lu: 6 });
  // So does a range wider than the one loudnorm was given: 11 LU for a bed, 20 for a scored track.
  const wide = { ...calm, input_lra: "14.00" };
  assert.equal(normalizationOf(wide, SCORED).linear, true);
  assert.equal(normalizationOf(wide, { gain_db: -20, duck_db: -10 }).linear, false);
  assert.equal(normalizationOf({ ...calm, input_lra: "0.00" }, SCORED).linear, false, "loudnorm's own rule: no measured range, no linear pass");
});

test("speech is each line from its first sample to its last; lines a momentary window apart are one stretch", () => {
  const timeline = { fps: FPS, sample_rate: 48_000, total_frames: 600, lines: [
    { id: "a1", start_frame: 30, end_frame: 150, audio_samples: 3 * 48_000 }, // 1.0 to 4.0, then a pause to 5.0
    { id: "a2", start_frame: 150, end_frame: 240, audio_samples: 2 * 48_000 }, // 5.0 to 7.0
    { id: "a3", start_frame: 216, end_frame: 300, audio_samples: 48_000 }, // 7.2 to 8.2: 0.2 s after a2
    { id: "b1", start_frame: 450, end_frame: 600, audio_samples: 24_000 }, // 15.0 to 15.5
  ] };
  assert.deepEqual(speechIntervals(timeline), [
    { start: 1, end: 4, lines: [{ id: "a1", start: 1, end: 4 }] },
    { start: 5, end: 8.2, lines: [{ id: "a2", start: 5, end: 7 }, { id: "a3", start: 7.2, end: 8.2 }] },
    { start: 15, end: 15.5, lines: [{ id: "b1", start: 15, end: 15.5 }] },
  ]);
  assert.deepEqual(speechIntervals({ sample_rate: 48_000, lines: [] }), []);
});

/** Momentary windows every 100 ms, as ebur128 prints them, from a level for each time. */
const windowsOf = (seconds, levelAt) => Array.from({ length: Math.round(seconds * 10) }, (_, index) => {
  const t = Number(((index + 1) / 10).toFixed(1));
  return { t, m: t < 0.4 ? -120.7 : levelAt(t), tp: -20 };
});

test("the loudest three seconds of a stretch is its loudness; a stretch shorter than a window takes the one over it", () => {
  const flat = windowsOf(20, () => -30);
  const near = (stretch, expected) => {
    for (const key of ["lufs", "from", "to"]) assert.ok(Math.abs(stretch[key] - expected[key]) < 1e-6, `${key}: ${stretch[key]} is not ${expected[key]}`);
  };
  near(loudestStretch(flat, 1, 4), { lufs: -30, from: 1, to: 4 });
  near(loudestStretch(flat, 1, 12), { lufs: -30, from: 1, to: 4 }, "of equal stretches, the first full one");
  // One loud second inside ten quiet ones: the loudest three seconds hold it, the ten do not hide it.
  const patch = windowsOf(20, (t) => (t > 6.4 && t <= 7.4 ? -16 : -30));
  const found = loudestStretch(patch, 2, 12);
  assert.ok(found.lufs > -21 && found.lufs < -20, `${found.lufs}`);
  assert.ok(found.from <= 6 && found.to >= 7.4 && found.to - found.from <= 3.000001, JSON.stringify(found));
  // Only windows lying wholly inside count: music that is loud until the line starts does not.
  const before = windowsOf(20, (t) => (t <= 5 ? -18 : -30));
  near(loudestStretch(before, 5, 9), { lufs: -30, from: 5, to: 8 });
  assert.ok(loudestStretch(before, 4.9, 9).lufs > -30);
  // A quarter-second line has no window inside it: the window centred on it stands for it.
  near(loudestStretch(flat, 10, 10.25), { lufs: -30, from: 9.9, to: 10.3 });
  assert.equal(loudestStretch([], 1, 4), null);
  // A span that holds three seconds is judged on whole three-second stretches: its first loud
  // window is not a stretch of its own (it once was, and read as a momentary level).
  const opening = windowsOf(20, (t) => (t <= 5.4 ? -10 : -30));
  const whole = loudestStretch(opening, 5, 12);
  near(whole, { lufs: 10 * Math.log10((10 ** -1 + 26 * 10 ** -3) / 27), from: 5, to: 8 });
  // Left out, the loudest third of a stretch: a hit is gone from the level, music that holds is not.
  const hit = windowsOf(20, (t) => (t > 6 && t <= 6.6 ? -12 : -30));
  assert.ok(loudestStretch(hit, 2, 12).lufs > -24, "the plain three seconds hold the hit");
  near(loudestStretch(hit, 2, 12, { leaveOut: 1 / 3 }), { lufs: -30, from: 2, to: 5 });
  const held = windowsOf(20, (t) => (t > 6 && t <= 8 ? -20 : -30));
  const sustained = loudestStretch(held, 2, 12, { leaveOut: 1 / 3 });
  assert.ok(sustained.lufs > -22.5 && sustained.lufs < -21, `two loud seconds are still there with one left out: ${sustained.lufs}`);
  assert.equal(loudestStretch(windowsOf(20, () => -Infinity), 1, 4).lufs, -Infinity, "silence");
});

test("a score loud between lines and quiet under them passes; loud under a line fails and names the seconds", () => {
  const intervals = [
    { start: 1, end: 4, lines: [{ id: "s01-l1", start: 1, end: 4 }] },
    { start: 8, end: 12, lines: [{ id: "s02-l1", start: 8, end: 9.8 }, { id: "s02-l2", start: 10, end: 11.5 }, { id: "s02-l3", start: 11.7, end: 12 }] },
    { start: 16, end: 18.5, lines: [{ id: "s03-l1", start: 16, end: 18.5 }] },
  ];
  const speaking = (t) => intervals.some((each) => t > each.start && t <= each.end + 0.4);
  // Raw levels 9 dB under the finished mix's: -39 under speech and -29 between lines are -30 and -20 once normalized.
  const good = scoreLevels(windowsOf(20, (t) => (speaking(t) ? -39 : -29)), intervals, 20, 9);
  assert.deepEqual(good.speech.map((each) => each.measured.lufs), [-30, -30, -30]);
  assert.equal(good.loudest.lufs, -20);
  assert.deepEqual(checkScore(good), []);
  // The limits themselves: -26 under speech and -16 anywhere pass, as does the tolerance above them.
  const atLimit = scoreLevels(windowsOf(20, (t) => (speaking(t) ? SCORE_MAX_SPEECH_LUFS + SCORE_TOLERANCE_LU : SCORE_MAX_LUFS + SCORE_TOLERANCE_LU)), intervals, 20);
  assert.deepEqual(checkScore(atLimit), []);

  // The same score, but it stays up under the second stretch of speech.
  const loud = scoreLevels(windowsOf(20, (t) => (speaking(t) && !(t > 8 && t <= 12.4) ? -39 : -29)), intervals, 20, 9);
  const problems = checkScore(loud);
  assert.equal(problems.length, 1);
  // The loudest three seconds lie under the first two of that stretch's three lines, which are the ones named.
  assert.equal(problems[0], "the score is at -20 LUFS under speech from 8.00 to 11.00 s (lines s02-l1 to s02-l2), above -26 ± 2 with its loudest second left out; lower the music that keeps playing under those lines, or music.gain_db");
  assert.deepEqual(loud.speech.map((each) => each.lines), [["s01-l1"], ["s02-l1", "s02-l2"], ["s03-l1"]]);

  // A hit in the breath between two lines of one stretch, ringing on under the next: the level
  // under speech is the music that keeps playing, so it passes; the hit answers to the other limit.
  const struck = scoreLevels(windowsOf(20, (t) => (t > 9.8 && t <= 10.5 ? -12 : speaking(t) ? -30 : -20)), intervals, 20);
  assert.deepEqual(struck.speech.map((each) => each.measured.lufs), [-30, -30, -30]);
  assert.deepEqual(checkScore(struck), []);
  // Music held at -18 for two seconds there is not a hit: it is under the line, and fails.
  const ringing = checkScore(scoreLevels(windowsOf(20, (t) => (t > 9.8 && t <= 11.8 ? -18 : speaking(t) ? -30 : -20)), intervals, 20));
  assert.equal(ringing.length, 1);
  assert.match(ringing[0], /^the score is at -(1\d|2[0-3])(\.\d)? LUFS under speech from \d+\.\d\d to \d+\.\d\d s \(lines? [^)]+\), above -26 ± 2 with its loudest second left out/);

  // Too loud between lines: the loudest three seconds are named.
  const hot = scoreLevels(windowsOf(20, (t) => (speaking(t) ? -30 : t > 12.4 && t <= 16 ? -12 : -20)), intervals, 20);
  assert.deepEqual(checkScore(hot), ["the score reaches -12 LUFS from 12.10 to 15.10 s, above -16 ± 2 for music between lines; lower that passage, or music.gain_db"]);

  // A hit is louder than that for a moment and passes: half a second at -10 after a hard stop,
  // and even on a `peak` passage at -16, which is what the tolerance is for.
  const hit = scoreLevels(windowsOf(20, (t) => (speaking(t) ? -30 : t > 13.4 && t <= 13.9 ? -10 : t > 12.4 && t <= 13.4 ? -Infinity : -20)), intervals, 20);
  assert.deepEqual(checkScore(hit), []);
  assert.ok(hit.loudest.lufs > -19 && hit.loudest.lufs < -15, `${hit.loudest.lufs}`);
  const hitOnPeak = scoreLevels(windowsOf(20, (t) => (speaking(t) ? -30 : t > 13.4 && t <= 13.9 ? -10 : t > 12.4 ? -16 : -20)), intervals, 20);
  assert.deepEqual(checkScore(hitOnPeak), [], `${hitOnPeak.loudest.lufs}`);

  // A silent track has nothing above anything; a stretch of speech nothing measured fails.
  assert.deepEqual(checkScore(scoreLevels(windowsOf(20, () => -Infinity), intervals, 20)), []);
  assert.match(checkScore(scoreLevels(windowsOf(10, () => -30), intervals, 20))[0], /not measured under 1 of 3 stretches of speech \(first at 16\.00 s\)/);

  // Many loud lines: the first few are listed and the rest counted.
  const many = Array.from({ length: SCORE_PROBLEMS_LISTED + 3 }, (_, index) => ({ start: index * 5 + 1, end: index * 5 + 4, lines: [{ id: `l${index}`, start: index * 5 + 1, end: index * 5 + 4 }] }));
  const listed = checkScore(scoreLevels(windowsOf(60, () => -22), many, 60));
  assert.equal(listed.length, SCORE_PROBLEMS_LISTED + 1);
  assert.equal(listed.at(-1), "the score is above -26 ± 2 LUFS under 3 more stretches of speech");
});

// ---- The mix itself, made and measured with ffmpeg as assemble makes it ----

const RATE = 48_000;
const LINES = [
  { id: "s01-l1", start_frame: 30, audio_samples: 3 * RATE }, // 1.0 to 4.0
  { id: "s02-l1", start_frame: 240, audio_samples: 4 * RATE }, // 8.0 to 12.0
  { id: "s03-l1", start_frame: 480, audio_samples: 2.5 * RATE }, // 16.0 to 18.5
];
const TIMELINE = { fps: FPS, sample_rate: RATE, total_frames: 600, lines: LINES.map((line) => ({ ...line, end_frame: line.start_frame + Math.ceil((line.audio_samples / RATE) * FPS) + 15 })) };
const TOTAL = TIMELINE.total_frames / FPS;

/**
 * A stand-in narration, far quieter than the finished mix will be: while each line speaks, three
 * partials in a syllable rhythm. `clicks` adds a sharp consonant five times a second, the kind
 * of peak that would pass the ceiling once the voice is brought up to -14 LUFS.
 */
function narrationWav({ clicks = false } = {}) {
  const samples = new Int16Array(TOTAL * RATE);
  for (const line of LINES) {
    const start = (line.start_frame / FPS) * RATE;
    for (let n = 0; n < line.audio_samples; n += 1) {
      const envelope = Math.min(1, n / 2400, (line.audio_samples - n) / 2400) * (0.4 + 0.6 * Math.sin((Math.PI * 3.7 * n) / RATE) ** 2);
      const vowel = 1300 * Math.sin((2 * Math.PI * 180 * n) / RATE) + 900 * Math.sin((2 * Math.PI * 540 * n) / RATE) + 500 * Math.sin((2 * Math.PI * 2300 * n) / RATE);
      const click = clicks && n % 9600 < 40 ? 12000 * Math.exp(-(n % 9600) / 8) : 0;
      samples[start + n] = Math.round(envelope * vowel + click);
    }
  }
  return encodeWav(samples);
}

/** A 16-bit stereo WAV from one channel's samples. */
function stereoWav(mono) {
  const data = Buffer.alloc(mono.length * 4);
  for (let n = 0; n < mono.length; n += 1) {
    data.writeInt16LE(mono[n], n * 4);
    data.writeInt16LE(mono[n], n * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/**
 * A score as score.py builds one, from the level it should have in the finished mix at each
 * second (null is silence): a 1 kHz tone on both channels, which reads its amplitude in dBFS
 * as LUFS, moving between levels over a fifth of a second.
 */
function scoreWav(levelAt, seconds = TOTAL) {
  const samples = new Int16Array(Math.round(seconds * RATE));
  let gain = 0;
  for (let n = 0; n < samples.length; n += 1) {
    const level = levelAt(n / RATE);
    const target = level === null ? 0 : 10 ** (level / 20);
    gain += (target - gain) / (0.05 * RATE);
    samples[n] = Math.round(32767 * gain * Math.sin((2 * Math.PI * 1000 * n) / RATE));
  }
  return stereoWav(samples);
}

// Lowered a fifth of a second before each line and held a tenth after it, as score.py does.
const underLine = (t, lines = LINES) => lines.some((line) => t >= line.start_frame / FPS - 0.3 && t <= line.start_frame / FPS + line.audio_samples / RATE + 0.1);
// `under` beneath the lines, `lead` between them, a hard stop from 12.2 s and a hit at 13.5 s.
const designed = (t) => (underLine(t) ? -30 : t >= 12.2 && t < 13.5 ? null : t >= 13.5 && t < 14 ? -12 : -20);
// The same, but it stays at `lead` under the second line.
const loudUnderSecondLine = (t) => (underLine(t, [LINES[0], LINES[2]]) ? -30 : t >= 12.2 && t < 13.5 ? null : t >= 13.5 && t < 14 ? -12 : -20);

/** What assemble does with a scored track (cli.mjs): place it, mix it, measure it where it sits. */
async function assembleScore(ffmpeg, dir, music, out = null) {
  const narration = path.join(dir, "narration.wav");
  const musicFile = path.join(dir, music.track);
  const measure = async (args) => (await runTool(ffmpeg, args)).stderr;
  const placed = await placeScore(music, { narration, musicFile, totalSeconds: TOTAL }, measure);
  const measured = parseLoudnorm(await measure(measureMixArgs(narration, musicFile, placed.music, TOTAL)));
  if (out) await runTool(ffmpeg, mixArgs(narration, musicFile, placed.music, TOTAL, measured, out));
  const sits = parseEbur128Windows(await measure(duckedBedArgs(narration, musicFile, placed.music, TOTAL)));
  const normalization = normalizationOf(measured, placed.music);
  const levels = scoreLevels(sits.windows, speechIntervals(TIMELINE), TOTAL, normalization.move_db);
  return { placed, measured, normalization, levels, problems: checkScore(levels) };
}

/** The momentary loudness of a finished audio file in the windows lying inside `from` to `to`. */
async function cutLevels(ffmpeg, file) {
  const cut = parseEbur128Windows((await runTool(ffmpeg, ebur128Args(file))).stderr);
  return { integrated: cut.integrated, truePeak: cut.truePeak, momentary: (from, to) => cut.windows.filter((window) => window.t - 0.4 >= from && window.t <= to).map((window) => window.m) };
}

test("ffmpeg: a scored track loud between lines and quiet under them passes, and reaches the cut with its dynamics", async (t) => {
  const tools = await ffmpegOr(t);
  if (!tools) return;
  const dir = mkdtempSync(path.join(tmpdir(), "score-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "narration.wav"), narrationWav());
  writeFileSync(path.join(dir, "score.wav"), scoreWav(designed));
  assert.equal(scoreLengthProblem("score.wav", parseDecodedSeconds((await runTool(tools.ffmpeg, decodedLengthArgs(path.join(dir, "score.wav")))).stderr), TOTAL), null);

  const out = path.join(dir, "audio.m4a");
  const { placed, normalization, levels, problems } = await assembleScore(tools.ffmpeg, dir, SCORED, out);
  assert.deepEqual(problems, []);
  assert.equal(normalization.linear, true, JSON.stringify(normalization));
  // The narration is some 12 dB under the finished mix, so the track went in that far down...
  assert.ok(placed.voice_lufs < -22 && placed.music.gain_db < -8, JSON.stringify(placed));
  // ...and sits in the finished mix where it was built to: -30 under every line, -20 between them.
  for (const each of levels.speech) assert.ok(Math.abs(each.measured.lufs - -30) <= 1, JSON.stringify(each));
  assert.ok(levels.loudest.lufs > -21.5 && levels.loudest.lufs < -16, JSON.stringify(levels.loudest));

  // The cut's audio itself: -14 LUFS, the lead passage between the first two lines still 10 dB
  // over the music under them, and the hard stop still silent.
  const cut = await cutLevels(tools.ffmpeg, out);
  assert.ok(Math.abs(cut.integrated - LOUDNESS.integrated) <= 1, `${cut.integrated}`);
  for (const level of cut.momentary(4.8, 7.4)) assert.ok(Math.abs(level - -20) <= 1, `lead between lines at ${level}`);
  for (const level of cut.momentary(12.6, 13.4)) assert.ok(level < -50, `the hard stop at ${level}`);
  assert.ok(Math.max(...cut.momentary(13.5, 14.2)) > -15, "the hit lands");
});

test("ffmpeg: under a voice whose peaks make the normalization dynamic, the score still lands where it was built", async (t) => {
  const tools = await ffmpegOr(t);
  if (!tools) return;
  const dir = mkdtempSync(path.join(tmpdir(), "score-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "narration.wav"), narrationWav({ clicks: true }));
  writeFileSync(path.join(dir, "score.wav"), scoreWav(designed));
  const out = path.join(dir, "audio.m4a");
  const { normalization, levels, problems } = await assembleScore(tools.ffmpeg, dir, SCORED, out);
  // loudnorm cannot add one gain to this voice: its limiter holds the consonants down and its
  // offset makes up for them, which the music between lines would get on top...
  assert.equal(normalization.linear, false, JSON.stringify(normalization));
  assert.ok(normalization.peak_dbtp > LOUDNESS.truePeak && normalization.offset_db > 0.5, JSON.stringify(normalization));
  // ...so the track was placed that much lower, and the check reads it where the cut has it.
  assert.deepEqual(problems, []);
  const cut = await cutLevels(tools.ffmpeg, out);
  assert.ok(Math.abs(cut.integrated - LOUDNESS.integrated) <= 1, `${cut.integrated}`);
  const lead = cut.momentary(4.8, 7.4);
  for (const level of lead) assert.ok(Math.abs(level - -20) <= 1, `lead between lines at ${level}, built at -20`);
  assert.ok(Math.abs(levels.loudest.lufs - -20) <= 4 && levels.loudest.lufs < -15);
  for (const level of cut.momentary(12.6, 13.4)) assert.ok(level < -50, `the hard stop at ${level}`);
});

test("ffmpeg: a scored track that stays loud under a line fails, naming the seconds and the line", async (t) => {
  const tools = await ffmpegOr(t);
  if (!tools) return;
  const dir = mkdtempSync(path.join(tmpdir(), "score-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "narration.wav"), narrationWav());
  writeFileSync(path.join(dir, "score.wav"), scoreWav(loudUnderSecondLine));
  const { problems, levels } = await assembleScore(tools.ffmpeg, dir, SCORED);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^the score is at -(19|20|21)(\.\d)? LUFS under speech from 8\.\d\d to 11\.\d\d s \(line s02-l1\), above -26 ± 2 with its loudest second left out; lower the music that keeps playing under those lines, or music\.gain_db$/);
  assert.ok(Math.abs(levels.speech[0].measured.lufs - -30) <= 1 && Math.abs(levels.speech[2].measured.lufs - -30) <= 1, "the other lines are clear");
  // duck_db on a scored track puts the voice's compressor back on it: lower under that line, as measured.
  const ducked = await assembleScore(tools.ffmpeg, dir, { ...SCORED, duck_db: -12 });
  assert.ok(ducked.levels.speech[1].measured.lufs < levels.speech[1].measured.lufs - 1, JSON.stringify(ducked.levels.speech[1]));
});

test("ffmpeg: a hit that lands just before a line and rings on under it passes; the same level held under the line does not", async (t) => {
  const tools = await ffmpegOr(t);
  if (!tools) return;
  const dir = mkdtempSync(path.join(tmpdir(), "score-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "narration.wav"), narrationWav());
  // The second line starts at 8.0 s. A hit at -12 from 7.85 s, 0.45 s long, so most of it is on the line's first words.
  const struck = (t) => (t >= 7.85 && t < 8.3 ? -12 : designed(t));
  writeFileSync(path.join(dir, "score.wav"), scoreWav(struck));
  const hit = await assembleScore(tools.ffmpeg, dir, SCORED);
  assert.deepEqual(hit.problems, [], JSON.stringify(hit.levels.speech[1]));
  assert.ok(hit.levels.speech[1].measured.lufs < -27, `the music under the line is still about -30: ${hit.levels.speech[1].measured.lufs}`);
  // Music held at -18 for two and a half seconds there is not a hit.
  writeFileSync(path.join(dir, "score.wav"), scoreWav((t) => (t >= 7.85 && t < 10.35 ? -18 : designed(t))));
  const held = await assembleScore(tools.ffmpeg, dir, SCORED);
  assert.equal(held.problems.length, 1, held.problems.join("\n"));
  assert.match(held.problems[0], /^the score is at -(1\d|2[0-3])(\.\d)? LUFS under speech from 8\.\d\d to 1[01]\.\d\d s \(line s02-l1\), above -26 ± 2 with its loudest second left out/);
});

test("ffmpeg: a flat bed passes and fails its one ceiling exactly as before", async (t) => {
  const tools = await ffmpegOr(t);
  if (!tools) return;
  const dir = mkdtempSync(path.join(tmpdir(), "score-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const narration = path.join(dir, "narration.wav");
  const bedFile = path.join(dir, "bed.wav");
  writeFileSync(narration, narrationWav());
  // Five seconds at -14 LUFS, looped under the twenty-second cut as a bed is.
  writeFileSync(bedFile, scoreWav(() => -14, 5));
  const bedIn = async (music) => {
    const measured = parseLoudnorm((await runTool(tools.ffmpeg, measureMixArgs(narration, bedFile, music, TOTAL))).stderr);
    return bedLevel(parseEbur128((await runTool(tools.ffmpeg, bedLoudnessArgs(narration, bedFile, music, TOTAL))).stderr).integrated, measured);
  };
  const quiet = await bedIn(resolveMusic({ music: { track: "bed.wav", gain_db: -30 } }));
  assert.ok(quiet <= -24, `${quiet}`);
  assert.deepEqual(checkBed(quiet), []);
  const loud = await bedIn(resolveMusic({ music: { track: "bed.wav", gain_db: -12 } }));
  assert.deepEqual(checkBed(loud), [`music bed at ${loud} LUFS in the mix, above -24; lower music.gain_db`]);
  // The very score that passes as a scored track is refused as a bed: its one number is too high.
  writeFileSync(path.join(dir, "score.wav"), scoreWav(designed));
  const asBed = resolveMusic({ music: { track: "score.wav", gain_db: -9 } });
  const measured = parseLoudnorm((await runTool(tools.ffmpeg, measureMixArgs(narration, path.join(dir, "score.wav"), asBed, TOTAL))).stderr);
  const level = bedLevel(parseEbur128((await runTool(tools.ffmpeg, bedLoudnessArgs(narration, path.join(dir, "score.wav"), asBed, TOTAL))).stderr).integrated, measured);
  assert.match(checkBed(level)[0], /music bed at .* LUFS in the mix, above -24/);
});

test("ffmpeg: a bed with fade_in_ms 0 starts at full level, and one with a fade still rises", async (t) => {
  const tools = await ffmpegOr(t);
  if (!tools) return;
  const dir = mkdtempSync(path.join(tmpdir(), "score-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const narration = path.join(dir, "narration.wav");
  const bedFile = path.join(dir, "bed.wav");
  // No voice, so the compressor leaves the bed alone and only the fade moves its level.
  writeFileSync(narration, encodeWav(new Int16Array(TOTAL * RATE), RATE));
  writeFileSync(bedFile, scoreWav(() => -20, 5));
  // The bed's first full momentary window (0 to 0.4 s) against one from the middle of the cut.
  const opening = async (music) => {
    const { windows } = parseEbur128Windows((await runTool(tools.ffmpeg, duckedBedArgs(narration, bedFile, music, TOTAL))).stderr);
    const at = (seconds) => windows.find((window) => Math.abs(window.t - seconds) < 0.05).m;
    return at(10) - at(0.4);
  };
  const plain = resolveMusic({ music: { track: "bed.wav", gain_db: -6, fade_in_ms: 0, fade_out_ms: 0 } });
  assert.ok(Math.abs(await opening(plain)) < 1, `no fade: the first 0.4 s is ${await opening(plain)} dB under the middle`);
  const faded = resolveMusic({ music: { track: "bed.wav", gain_db: -6 } });
  assert.ok(await opening(faded) > 6, `the default 1.5 s fade: ${await opening(faded)} dB under the middle`);
});

test("assemble refuses a scored track of another length before it encodes a segment", async (t) => {
  const tools = await ffmpegOr(t);
  if (!tools) return;
  const box = sandbox("fixture-minimal", "minimal");
  t.after(() => rmSync(box.base, { recursive: true, force: true }));
  const doc = fixture();
  doc.music = { track: "score.wav", scored: true };
  writeFileSync(path.join(box.dir, "video.json"), JSON.stringify(doc));
  const timeline = { ...estimateTimeline(doc), speech_hash: speechHash(doc, fixtureLexicon()) };
  writeAudioFixture(timeline, box.workdir);
  mkdirSync(path.join(box.workdir, "frames"), { recursive: true });
  writeFileSync(path.join(box.workdir, "frames", "manifest.json"), JSON.stringify({ visual_hash: visualHash(doc) }));
  mkdirSync(path.join(box.work, "_music"), { recursive: true });
  writeFileSync(path.join(box.work, "_music", "score.wav"), scoreWav(() => -20, 2));
  let stderr = "";
  const ctx = { root: box.root, home: box.base, EXIT, env: { VIDEO_WORKDIR: box.work }, stdout: { write() {} }, stderr: { write(value) { stderr += value; } } };
  assert.equal(await assemble("assemble", ["--slug", box.slug], ctx), EXIT.usage);
  assert.match(stderr, /music\.track score\.wav is a scored track of 2\.000 s, \d+\.\d{3} s shorter than the \d+\.\d{3} s cut/);
  assert.equal(existsSync(path.join(box.workdir, "segments")), false);
});
