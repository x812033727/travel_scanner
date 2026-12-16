// How a drama's clips, subtitle strips and music become final.mp4 (docs/videos/DRAMA.md), as pure
// functions beside plan.mjs: the layout of clip, still and card scenes, how a clip is fitted to
// its scene's frames, how a still shot's keyframe is animated, the subtitle overlay track, every
// ffmpeg argument for a clip or motion segment and for the music mix, and the drama's own checks.
//
// A clip segment is encoded with the slides' settings apart from the tune, so the segments still
// join with `-c copy`; it has its own encoder version, so a change here never invalidates a
// slides video's cached segments. A motion segment (a shot marked visual "still", docs/videos/
// BINGE.md) is the keyframe under a slow zoompan move, encoded like a clip segment under a
// bitrate cap, with its own version again. Nothing here needs a GPU or minterpolate: the worker
// has 3 GB and no GPU, and xfade would force the join to re-encode.
import { createHash } from "node:crypto";

import { isShot, shotVisual } from "../core/drama.mjs";
import { FPS } from "../core/timeline.mjs";
import { HEIGHT, layoutScenes, LOUDNESS, PlanError, WIDTH } from "./plan.mjs";

// Part of every clip segment's cache key: change a setting below and every clip is re-encoded.
export const CLIP_ENCODER_VERSION = "x264-high-crf18-film-g60-bf2-bt709-clip-v1";
// The same for a motion segment: the zoompan expressions and the rate cap below are part of
// what it versions.
export const MOTION_ENCODER_VERSION = "x264-high-crf18-film-max8m-g60-bf2-bt709-motion-v4";
// A still under a camera move is resampled on every frame, and CRF 18 alone spends whatever
// that takes: the halftone prints of an illustrated slides video averaged 15 Mbit/s and peaked
// at 24, three times what YouTube asks of a 1080p30 upload (8 Mbit/s), and a 13-minute cut
// weighed 895 MB (docs/videos/ILLUSTRATED.md §成片大小). A motion segment is held to that
// bitrate, with two seconds of buffer so the frames where the picture steps still get their
// bits; a picture that needs less is encoded as before. A clip segment is not capped.
export const MOTION_MAX_RATE = "8M";
export const MOTION_RATE_BUFFER = "16M";
// A card of an illustrated slides video (docs/videos/ILLUSTRATED.md) may drift like a still: its
// segment key carries this too, so a change to how cards move never touches a drama's keys.
export const MOTION_CARD_VERSION = "card-motion-v1";
// The moves single-state cards take, in turn, so two cards in a row never move the same way.
export const CARD_MOVES = ["drift", "push-in"];
// How far a push-in or pull-out travels over the shot, as a share of the picture; a pan or tilt
// sits at a fixed zoom and slides the window; a drift barely moves at all. Small on purpose: a
// still is meant to read as a held shot with life in it, not as a camera move.
export const MOTION_ZOOM = 0.10;
export const MOTION_PAN_ZOOM = 1.08;
export const MOTION_DRIFT_ZOOM = 0.04;
// The keyframe is upscaled this much before zoompan crops it, so the crop window is never
// smaller than the output and no frame is enlarged from fewer pixels than it shows.
export const MOTION_SOURCE_SCALE = 1.25;
// A move's travel grows with the shot up to this many seconds, so the picture moves at about
// one speed in a short shot and a long one instead of hurrying through a short one; a shorter
// shot keeps at least MOTION_TRAVEL_MIN of the travel. The long video's stills ease their move
// (smoothstep) and scale it; a Short (shorts/motion.mjs) asks for the plain linear expressions.
export const MOTION_TRAVEL_SECONDS = 6;
export const MOTION_TRAVEL_MIN = 0.5;
// How far a drift slides the window sideways, as a share of the zoom's margin.
const MOTION_DRIFT_SHARE = 0.15;
// The sticker drama (the manga tier, docs/videos/BINGE.md §畫面等級) is the other way round. The
// two 100k-view 動態漫畫 compilations measured on 2026-10-24 (ticket
// 2026-10-24-manga-sticker-drama-pace-visible-camera: 96×54 grey frames four times a second,
// the median difference between neighbours inside a shot) keep the whole picture moving, 8 to
// 12 on that scale against 1.2 for the held-shot move above, with 0 to 15% of frames still
// against 80%. So a manga still takes a move the viewer sees: push and pull a fifth of the
// picture, pan and tilt at 1.12, drift 10% with twice the sideways travel, and the whole move
// inside a typical shot (the full travel from travelSeconds up, never below travelMin of it)
// rather than over six seconds. Measured on a softened 1080p picture over a three-second shot
// with the ticket's scale, these land every move at 10 to 29 (push 13.5, tilt 16, drift 10,
// pan 29) against 1.7 to 11 for the held shot; the ticket's first guess (0.25 / 1.25 / 0.12)
// pushed a pan to 45, where the same scale reads a cut. These amounts are read only from a move that carries
// `profile: "manga"` (layoutDrama's `tier`), and MOTION_MANGA_VERSION joins that segment's key,
// so every other tier and the illustrated slides keep their expressions and their cached
// segments byte for byte, and a manga cut never collides with a segment made before.
export const MOTION_MANGA_VERSION = "manga-motion-v1";
export const MANGA_MOTION = Object.freeze({ zoom: 0.2, panZoom: 1.12, driftZoom: 0.1, driftShare: 0.3, travelSeconds: 3, travelMin: 0.6 });
const STILL_MOTION = Object.freeze({ zoom: MOTION_ZOOM, panZoom: MOTION_PAN_ZOOM, driftZoom: MOTION_DRIFT_ZOOM, driftShare: MOTION_DRIFT_SHARE, travelSeconds: MOTION_TRAVEL_SECONDS, travelMin: MOTION_TRAVEL_MIN });
// The beat move (video.json `still_motion: "beat"`, owner 2026-11-05; upgraded to hold +
// punch-in on 2026-11-18 after measuring 黑貓研究院's pace-targets.md): instead of gliding at one
// uniform smoothstep across the whole shot (v4 measured slow_share 0.58 on 6 s stills), each
// still holds its framing for holdFrames (~0.8 s = 24 frames, capped at 30% of short shots) so
// the viewer reads the picture, then executes a crisp punchFrames (~2.2 s = 66 frames) move
// (push in, pan right, pull out, pan left, tilt up in turn) and holds the landed detail before
// dissolving into the next picture (beatTransition). Measured on 1080p illustrations with
// 15-frame dissolves: slow_share drops from 0.58 to 0.059 (target <= 0.30), high_motion_share
// 0.084 (reference 0.079-0.095), mean_difference 5.78 (reference 5.0-5.9;
// .agents/skills/producer/references/pace-targets.md).
export const MOTION_BEAT_VERSION = "beat-motion-v5";
export const BEAT_MOTION = Object.freeze({ zoom: 0.22, panZoom: 1.2, driftZoom: 0.12, driftShare: 0.34, travelSeconds: 3.5, travelMin: 1, holdFrames: 24, punchFrames: 66 });
/** The moves beat stills take in turn. */
export const BEAT_MOVES = Object.freeze(["push-in", "pan-right", "pull-out", "pan-left", "tilt-up"]);
export const MOTION_PROFILES = Object.freeze({ manga: MANGA_MOTION, beat: BEAT_MOTION });
/** The motion profiles a video may ask for by name in `still_motion`. */
export const STILL_MOTIONS = Object.freeze(["beat"]);
/** The amounts a move's expressions use: the manga tier's when the move carries `profile: "manga"`, else the held shot's. */
export const motionProfile = (move) => (move && typeof move === "object" && move.profile ? MOTION_PROFILES[move.profile] : undefined) ?? STILL_MOTION;
// Where a drifting picture goes: its shot id decides, so two drifts in a row rarely go one way.
export const DRIFT_DIRECTIONS = ["right", "left"];
// A scene change of an illustrated slides video is a cut, like an editor's, except after a
// pause beat at least this long on the line before (the register's beats: 900 ms after the cold
// open, 600 before an 其實), where the picture dissolves (docs/videos/ILLUSTRATED.md).
export const DISSOLVE_BEAT_MS = 600;
// A clip shorter than its narration is slowed no further than this before its last frame holds.
export const MIN_AUTO_SPEED = 0.85;
export const MIN_SLOW_SPEED = 0.5;
// A held last frame longer than this reads as a frozen video; fit "freeze" says it is meant.
export const MAX_FREEZE_FRAMES = 60;
// The first frame of a clip is its keyframe, scaled and encoded twice: it scores well above this.
export const KEYFRAME_MIN_PSNR = 22;
// The music bed under the -14 LUFS mix, without ducking, at most this loud.
export const MAX_BED_LUFS = -24;
// A scored track (`music.scored`, docs/videos/DRAMA.md §配樂軌) is as long as the cut and already
// moves on purpose, so one integrated ceiling cannot judge it. Its levels are read as levels in the
// finished -14 LUFS mix and checked where they matter: under speech the music stays this low, so
// the lines stay clear (a score's `under` is -30, its loudest under a line -26), and between
// lines it may rise this far (a score's `peak`). Both are measured as the loudest
// SCORE_WINDOW_SECONDS, EBU short-term's length, so one loud passage under a long line is not
// averaged away. A score is built from whole tracks set to a level by their own average, and its
// loudest three seconds run over that; a hit is louder still for a moment. SCORE_TOLERANCE_LU is
// the room for both: a `peak` passage with a hit on it (half a second at -10) reads about -14.
export const SCORE_MAX_SPEECH_LUFS = -26;
export const SCORE_MAX_LUFS = -16;
export const SCORE_TOLERANCE_LU = 2;
export const SCORE_WINDOW_SECONDS = 3;
// Under speech the loudest third of every stretch is left out: one second of three. A hit or a
// sting placed between two lines rings on under the next one, and that is the score's design
// (it is over in a moment and masks no word for long); what must stay down under a voice is the
// music that keeps playing. The hit itself still answers to SCORE_MAX_LUFS, like any passage.
export const SCORE_HIT_SHARE = 1 / 3;
// ebur128's momentary window: speech closer together than this is one stretch of speech.
export const SCORE_MOMENTARY_SECONDS = 0.4;
// A score is built for one cut. The cut may come out a few frames longer or shorter when it is
// assembled again; further apart than this, its stops and hits no longer sit where they were put.
export const SCORE_LENGTH_TOLERANCE_SECONDS = 0.5;
// loudnorm keeps its gain steady inside half this range around the programme loudness and pulls
// what lies outside toward it. 11 LU would lift a quiet passage between lines; 20, the widest
// every ffmpeg takes, leaves a score from -24 to -4 LUFS as it was built.
export const SCORE_LOUDNESS_RANGE = 20;
// Setting a score against the mix changes the mix's loudness a little, so it is measured again
// until the normalization's move changes less than this, at most this many times (sound.mjs placeScore).
export const SCORE_PLACING_STEP_DB = 0.1;
export const SCORE_PLACING_PASSES = 5;
// How many loud stretches under speech a failed cut lists before it counts the rest.
export const SCORE_PROBLEMS_LISTED = 8;
export const DISSOLVE_FRAMES = 15;
// The sidechain compressor: the voice sits about this far above the threshold, which is what
// turns the owner's duck_db into a ratio.
export const DUCK_THRESHOLD = 0.03;
export const VOICE_OVER_THRESHOLD_DB = 20;
export const DUCK_ATTACK_MS = 30;
export const DUCK_RELEASE_MS = 500;
const STEREO = "pan=stereo|c0=c0|c1=c0";

const hash16 = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
const seconds = (frames) => (frames / FPS).toFixed(6);

/**
 * How a clip of `available` frames fills a scene of `needed` frames. Longer clips are cut at the
 * end (frame 0 is the keyframe, which the checks compare). Shorter ones are slowed, no further
 * than the mode allows, and their last frame is then held: "auto" slows to 0.85x, "slow" to
 * 0.5x, "freeze" and "trim" never slow.
 */
export function fitPlan(available, needed, mode = "auto") {
  if (!Number.isInteger(available) || available <= 0) throw new PlanError(`a clip must have frames, not ${available}`);
  if (!Number.isInteger(needed) || needed <= 0) throw new PlanError(`a scene must have frames, not ${needed}`);
  if (available >= needed) return { mode, speed: 1, source_frames: needed, stretched: needed, pad: 0, trim: available - needed };
  const floor = mode === "slow" ? MIN_SLOW_SPEED : mode === "auto" ? MIN_AUTO_SPEED : 1;
  const speed = Number(Math.max(floor, available / needed).toFixed(4));
  const stretched = Math.min(needed, Math.floor(available / speed));
  return { mode, speed, source_frames: available, stretched, pad: needed - stretched, trim: 0 };
}

/** Why a fitted clip would look frozen, or null. */
export function freezeProblem(scene, fit) {
  if (fit.mode === "freeze" || fit.pad <= MAX_FREEZE_FRAMES) return null;
  return `shot ${scene.id} holds its last frame for ${fit.pad} frames (${(fit.pad / FPS).toFixed(1)} s): the clip is too short for its lines; ask for a longer clip, cut the lines, or set fit "freeze"`;
}

/**
 * Pair the timeline's scenes with the rendered frames and the generated clips: a card scene lays
 * out its stills like a slides video, a shot carries its clip, its fit mode and its transition.
 */
/**
 * The transition into a scene of an illustrated slides video (docs/videos/ILLUSTRATED.md): the
 * writer's word when the scene carries one; else a hard cut into the first scene and into every
 * chapter opener (the chapter card is the beat), a dissolve after a pause beat on the line
 * before (`previous` is that scene), and a cut everywhere else: an editor cuts, and dissolves
 * where the story breathes, while a dissolve into every picture is the slideshow a viewer
 * reads as automated.
 */
export function illustratedTransition(source, index, previous = null) {
  if (index === 0) return "cut";
  if (source.data?.transition) return source.data.transition;
  if (source.chapter) return "cut";
  const beat = previous?.lines?.at(-1)?.pause_after_ms ?? 0;
  return beat >= DISSOLVE_BEAT_MS ? "dissolve" : "cut";
}

/**
 * Pair the timeline's scenes with the rendered frames and the generated clips. `options` are for
 * illustrated slides: `transitionRule(source, index)` decides how a shot or a moving card is
 * entered (a drama takes the shot's own word, else a cut), and `cardMotion` lays a single-state
 * card out as a motion scene, its still drifting like a keyframe, so a title or a big number is
 * never a frozen picture; a card with reveals keeps its entrances as its motion. `tier` is the
 * series' visual_tier: a still shot of the manga tier carries the manga motion profile.
 */
/**
 * How a beat video's pictures change (still_motion "beat"): the first shot and every chapter's
 * first scene cut in, a shot's own `transition` is kept, and every other picture dissolves in.
 */
export function beatTransition(source, index) {
  if (index === 0 || source.chapter) return "cut";
  return source.data?.transition ?? "dissolve";
}

export function layoutDrama(doc, timeline, frames, clips, keyframes = null, { transitionRule = null, cardMotion = false, tier = null } = {}) {
  let stillTurn = 0;
  if (timeline.scenes.length !== frames.scenes.length) {
    throw new PlanError(`the frames were rendered for ${frames.scenes.length} scenes, the timeline has ${timeline.scenes.length}; run render again`);
  }
  let moved = 0;
  return timeline.scenes.map((scene, index) => {
    const rendered = frames.scenes[index];
    const source = doc.scenes.find((each) => each.id === scene.id);
    if (!source || rendered.id !== scene.id) throw new PlanError(`scene ${scene.id} does not match the rendered frames; run render again`);
    const base = { id: scene.id, frames: scene.end_frame - scene.start_frame, start_frame: scene.start_frame };
    const previous = index > 0 ? (doc.scenes.find((each) => each.id === timeline.scenes[index - 1].id) ?? null) : null;
    if (!isShot(source)) {
      if (cardMotion && rendered.states.length === 1 && rendered.states[0].still) {
        const move = CARD_MOVES[moved % CARD_MOVES.length];
        // Drifting cards take turns going right and left, as the shots' drifts do.
        const direction = move === "drift" ? { direction: DRIFT_DIRECTIONS[Math.floor(moved / CARD_MOVES.length) % DRIFT_DIRECTIONS.length] } : {};
        moved += 1;
        const transition = transitionRule ? transitionRule(source, index, previous) : "cut";
        // `marked` is render's word on whether the card's own frame carries the channel mark
        // (render/plan.mjs): a moving card's does not, and assemble lays the mark over it.
        return { ...base, kind: "motion", card: true, ...(rendered.marked === undefined ? {} : { marked: rendered.marked }), keyframe: { file: rendered.states[0].still, sha256: null }, move: { name: move, startsAtIdentity: IDENTITY_START.has(move), ...direction }, transition, fit: null };
      }
      const [laid] = layoutScenes({ scenes: [scene] }, { scenes: [rendered] });
      return { ...laid, kind: "stills" };
    }
    const transition = transitionRule ? transitionRule(source, index, previous) : tier === "beat" ? beatTransition(source, index) : index > 0 ? (source.data?.transition ?? "cut") : "cut";
    if (shotVisual(source) === "still") {
      // The keyframes manifest is the source; the clips manifest carries the same file and hash
      // for every still, so a work directory missing one still assembles from the other.
      const keyframe = keyframes?.shots?.[scene.id] ?? (clips?.shots?.[scene.id]?.still ? clips.shots[scene.id] : null);
      if (!keyframe?.file) throw new PlanError(`shot ${scene.id} is a still with no keyframe; run keyframes first`);
      if (keyframe.needs_review) throw new PlanError(`shot ${scene.id} is a still whose keyframe failed its checks (needs_review in keyframes/manifest.json); fix the prompt and run keyframes again`);
      return { ...base, kind: "motion", keyframe: { file: keyframe.file, sha256: keyframe.sha256 ?? null }, move: motionMove(source.data, scene.id, tier, stillTurn++), transition, fit: null };
    }
    const clip = clips?.shots?.[scene.id];
    if (!clip?.file || clip.still) throw new PlanError(`shot ${scene.id} has no clip; run clips first`);
    if (clip.needs_review) throw new PlanError(`shot ${scene.id} failed the clip checks (needs_review in clips/manifest.json); fix the prompt and run clips again`);
    // A shot cut from another shot's clip plays that clip from from_s; it has no keyframe of its
    // own, so its first frame is checked against the source clip's frame there instead.
    const cut = clip.source ? { source: { shot: clip.source.shot, from_s: clip.source.from_s }, from_frame: Math.round(clip.source.from_s * FPS) } : {};
    return {
      ...base,
      kind: "clip",
      clip: { file: clip.file, sha256: clip.sha256 ?? null },
      fit: source.data?.fit ?? "auto",
      transition,
      keyframe: clip.source ? null : keyframes?.shots?.[scene.id]?.file ?? null,
      ...cut,
    };
  });
}

// The camera words a writer uses, in the order they are tried; the first that matches wins, and
// a shot that names none drifts. Only the shot's `camera` line is read, on whole words: a
// person who "pushes the box back" or "rises" in the motion prompt is not a camera move, and
// "surprised" holds no "rise". A move is named for what the viewer sees the picture do, which
// for a pan is the opposite of the camera's word: a camera panning left sends the picture to the
// right, so "pan left" (and "left to right", the picture's own direction) is pan-right. Tilts
// keep the camera's word, as the writers use it: "tilt up", "crane up" and "rise" are tilt-up.
// "locked" (static, fixed, tripod) is the absence of a move: the keyframe holds still.
const MOVES = [
  ["drift", /\bdrift(?:s|ing)?\b/],
  ["locked", /\blocked\b|\bstatic\b|\bfixed\b|\btripod\b|\bno camera move\b|\bstill camera\b/],
  ["push-in", /\bpush(?:es|ing)?\b|\bdolly(?:ing)? in\b|\bzoom(?:s|ing)? in\b|\bcloser\b|\bmov(?:e|es|ing) in\b/],
  ["pull-out", /\bpull(?:s|ing)?\b|\bzoom(?:s|ing)? out\b|\bwiden(?:s|ing)?\b|\bback(?:s|ing)? away\b/],
  ["pan-right", /\bpan(?:s|ning)? (?:to the )?left\b|\bleft to right\b/],
  ["pan-left", /\bpan(?:s|ning)? (?:to the )?right\b|\bright to left\b/],
  ["tilt-up", /\btilt(?:s|ing)? up\b|\bcrane(?:s|ing)? up\b|\brises?\b|\brising\b/],
  ["tilt-down", /\btilt(?:s|ing)? down\b|\bcrane(?:s|ing)? down\b|\bdescend(?:s|ing)?\b/],
];
// Moves whose first frame is the whole keyframe at zoom 1.0, so frame 0 can be checked against it.
const IDENTITY_START = new Set(["push-in", "drift", "locked"]);

/** Which way a shot drifts: its id decides, so a run of drifting pictures does not all go one way. */
export const driftDirection = (id) => DRIFT_DIRECTIONS[[...String(id ?? "")].reduce((sum, char) => sum + char.charCodeAt(0), 0) % DRIFT_DIRECTIONS.length];

/**
 * Which camera move animates a still shot, read from the shot's camera direction alone:
 * { name, startsAtIdentity }, a drift adding the direction its shot id gives it. The motion
 * prompt is what happens in the picture, never the camera. `profile` names a motion profile
 * (MOTION_PROFILES: the manga tier's); any other tier adds nothing, so its moves are unchanged.
 */
export function motionMove(data, id = null, profile = null, turn = null) {
  const lower = typeof data?.camera === "string" ? data.camera.toLowerCase() : "";
  const found = MOVES.find(([, pattern]) => pattern.test(lower));
  const profiled = profile && MOTION_PROFILES[profile] ? { profile } : {};
  if (found && found[0] !== "drift") return { name: found[0], startsAtIdentity: IDENTITY_START.has(found[0]), ...profiled };
  // A beat still with no move of its own takes the next one in turn (`turn`, its place among the stills).
  if (profile === "beat" && Number.isInteger(turn)) {
    const name = BEAT_MOVES[turn % BEAT_MOVES.length];
    return { name, startsAtIdentity: IDENTITY_START.has(name), ...profiled };
  }
  return { name: "drift", startsAtIdentity: true, direction: driftDirection(id), ...profiled };
}

const round4 = (value) => Number(value.toFixed(4));

/**
 * zoompan's zoom, x and y expressions for a move over `frames` output frames, in terms of `on`
 * (the output frame number) so the move ends exactly on the last frame. x and y are the crop
 * window's top-left corner in the upscaled keyframe: a window sliding right shows what lies to
 * the right, so the picture travels left. pan-right therefore slides the window from the right
 * edge to the left edge, and tilt-up (the camera tilting up) slides it from the bottom to the top.
 * The move's progress is linear unless `eased` (smoothstep, 3t² − 2t³: it starts and settles
 * like a hand on a tripod head rather than a motor), and `travel` scales how far it goes. The
 * amounts are the move's profile's (motionProfile): a move carrying `profile: "manga"` takes
 * MANGA_MOTION, every other move the held shot's constants.
 */
export function zoompanExpr(move, frames, { eased = false, travel = 1 } = {}) {
  const name = typeof move === "string" ? move : move?.name;
  const direction = typeof move === "string" ? undefined : move?.direction;
  const amounts = motionProfile(move);
  const n = Math.max(frames - 1, 1);
  const t = `on/${n}`;
  let u = t;
  if (eased && amounts.holdFrames > 0) {
    const hold = Math.min(amounts.holdFrames, Math.floor(n * 0.3));
    const span = Math.max(1, Math.min(amounts.punchFrames ?? (n - hold), n - hold));
    if (hold > 0 || span < n) u = `clip((on-${hold})/${span},0,1)`;
  }
  const p = eased ? `((${u})*(${u})*(3-2*(${u})))` : t;
  const run = travel === 1 ? p : `${round4(travel)}*${p}`;
  const zoom = round4(amounts.zoom * travel);
  const drift = round4(amounts.driftZoom * travel);
  const centreX = "iw/2-(iw/zoom/2)";
  const centreY = "ih/2-(ih/zoom/2)";
  const midX = "(iw-iw/zoom)/2";
  const midY = "(ih-ih/zoom)/2";
  const forward = (size) => `(${size}-${size}/zoom)*${run}`;
  const backward = (size) => `(${size}-${size}/zoom)*(1-${run})`;
  switch (name) {
    case "locked":
      // The whole keyframe on every frame: a held picture, cut like the locked shots around it.
      return { z: "1", x: "0", y: "0" };
    case "push-in":
      return { z: `1+${zoom}*${p}`, x: centreX, y: centreY };
    case "pull-out":
      return { z: `${round4(1 + zoom)}-${zoom}*${p}`, x: centreX, y: centreY };
    case "pan-right":
      return { z: `${amounts.panZoom}`, x: backward("iw"), y: midY };
    case "pan-left":
      return { z: `${amounts.panZoom}`, x: forward("iw"), y: midY };
    case "tilt-up":
      return { z: `${amounts.panZoom}`, x: midX, y: backward("ih") };
    case "tilt-down":
      return { z: `${amounts.panZoom}`, x: midX, y: forward("ih") };
    default:
      return { z: `1+${drift}*${p}`, x: `${midX}${direction === "left" ? "-" : "+"}(iw-iw/zoom)*${amounts.driftShare}*${run}`, y: centreY };
  }
}

/**
 * How far a still of `frames` travels: the full move from its profile's travelSeconds up, at
 * least travelMin of it below (MOTION_TRAVEL_SECONDS and MOTION_TRAVEL_MIN for the held shot;
 * MANGA_MOTION's, which finish the move inside a typical shot, for a manga move).
 */
export const motionTravel = (frames, move = null) => {
  const { travelSeconds, travelMin } = motionProfile(move);
  return Math.max(travelMin, Math.min(1, frames / (travelSeconds * FPS)));
};

/**
 * The subtitle overlay for one scene: the strips shown for its frames, in order, with the blank
 * strip wherever nobody speaks, adding up to exactly the scene's frames.
 */
export function subtitleTrack(scene, cues, blank) {
  const start = scene.start_frame;
  const end = start + scene.frames;
  const inside = cues.filter((cue) => cue.end_frame > start && cue.start_frame < end).sort((a, b) => a.start_frame - b.start_frame);
  const entries = [];
  let at = start;
  const push = (file, frames) => {
    if (frames <= 0) return;
    const last = entries.at(-1);
    if (last && last.file === file) last.frames += frames;
    else entries.push({ file, frames });
  };
  for (const cue of inside) {
    const from = Math.max(cue.start_frame, at);
    const to = Math.min(cue.end_frame, end);
    if (to <= from) continue;
    push(blank, from - at);
    push(cue.file, to - from);
    at = to;
  }
  push(blank, end - at);
  return entries;
}

/** The frames a probed clip holds on the 30 fps grid. */
export function clipFrames(probe) {
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  if (!video) throw new PlanError("the clip has no video stream");
  if (video.r_frame_rate === `${FPS}/1` && Number(video.nb_read_packets) > 0) return Number(video.nb_read_packets);
  const duration = Number(video.duration);
  if (!(duration > 0)) throw new PlanError("the clip has no duration");
  return Math.max(1, Math.round(duration * FPS));
}

// The channel mark laid over a segment (core/watermark.mjs) is part of its key, by its bytes and
// its place; a segment without one keeps the key it always had.
const markKey = (mark) => (mark ? [`mark:${mark.id}`, mark.sha256, mark.box.x, mark.box.y] : []);

export function clipSegmentKey(scene, fit, subtitles = null, previous = null, mark = null) {
  return hash16([CLIP_ENCODER_VERSION, scene.frames, scene.clip.file, scene.clip.sha256, fit, subtitles, scene.transition, previous, ...(scene.from_frame ? [scene.from_frame] : []), ...markKey(mark)]);
}

export function motionSegmentKey(scene, move, subtitles = null, previous = null, mark = null) {
  // A move under a motion profile (the manga tier's) adds the profile's version, so a profile
  // change re-renders only its own segments and a move without one keeps the key it always had.
  const profile = motionProfile(move);
  const profiled = profile === STILL_MOTION ? [] : [profile === BEAT_MOTION ? MOTION_BEAT_VERSION : MOTION_MANGA_VERSION, move.profile];
  return hash16([MOTION_ENCODER_VERSION, scene.frames, scene.keyframe.file, scene.keyframe.sha256, move.name, move.direction ?? null, subtitles, scene.transition, previous, ...(scene.card ? [MOTION_CARD_VERSION] : []), ...profiled, ...markKey(mark)]);
}

const COLOUR = `format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`;

/**
 * The inputs after the picture (input 0): the subtitle strips as input 1 when there are any,
 * then the previous scene's last frame, looped, for a dissolve, then the channel mark's PNG
 * (`mark`, core/watermark.mjs) when the segment carries one: one frame, which overlay holds for
 * as long as the picture lasts.
 */
export function overlayInputs(subtitlesList, dissolveFrom, mark = null) {
  const inputs = [];
  if (subtitlesList) inputs.push("-f", "concat", "-safe", "0", "-i", subtitlesList);
  if (dissolveFrom) inputs.push("-loop", "1", "-framerate", String(FPS), "-t", seconds(DISSOLVE_FRAMES + 2), "-i", dissolveFrom);
  if (mark) inputs.push("-i", mark.file);
  const dissolveInput = dissolveFrom ? (subtitlesList ? 2 : 1) : null;
  return { inputs, subtitlesInput: subtitlesList ? 1 : null, dissolveInput, ...(mark ? { markInput: 1 + (subtitlesList ? 1 : 0) + (dissolveFrom ? 1 : 0), mark } : {}) };
}

/**
 * The rest of the graph once [pic] holds the scene's frames: the channel mark in its corner when
 * the segment carries one, the previous scene's last frame dissolving away over it when asked,
 * the subtitle strips laid over the bottom, then the colour tags. Shared by clip and motion
 * segments so the two encode identically.
 *
 * The mark goes on first, under the dissolve: the previous scene's last frame already carries
 * it, and two pictures that each carry it once blend into a picture that carries it once, where
 * a mark laid over the blend would sit twice on the dissolve's frames. Its PNG is converted with
 * the BT.709 matrix, as the slides' frames are (plan.mjs segmentArgs), so the mark a slide drew
 * and the mark laid here are the same colours.
 */
export function overlayGraph(picChain, { subtitlesInput, dissolveInput, markInput = null, mark = null }) {
  const graph = [`[0:v]${picChain.join(",")}[pic]`];
  let last = "pic";
  if (markInput !== null) {
    graph.push(`[${markInput}:v]scale=${mark.box.width}:${mark.box.height}:out_color_matrix=bt709:out_range=tv,format=yuva420p[mark]`);
    graph.push(`[${last}][mark]overlay=${mark.box.x}:${mark.box.y}[marked]`);
    last = "marked";
  }
  if (dissolveInput !== null) {
    graph.push(`[${dissolveInput}:v]scale=${WIDTH}:${HEIGHT},format=yuva420p,fade=t=out:st=0:d=${seconds(DISSOLVE_FRAMES)}:alpha=1[prev]`);
    graph.push(`[${last}][prev]overlay=0:0:eof_action=pass[dissolved]`);
    last = "dissolved";
  }
  if (subtitlesInput !== null) {
    graph.push(`[${subtitlesInput}:v]format=rgba[strips]`);
    graph.push(`[${last}][strips]overlay=0:main_h-overlay_h:eof_action=pass[captioned]`);
    last = "captioned";
  }
  graph.push(`[${last}]${COLOUR}[out]`);
  return graph.join(";");
}

/**
 * Same H.264 settings as a slide segment but tuned for film, so the segments still join without
 * re-encoding. `rate` is a motion segment's cap (`-maxrate`, `-bufsize`): CRF 18 up to it.
 */
export function encodeArgs(inputs, graph, frames, outFile, rate = []) {
  return [
    "-hide_banner", "-y", "-loglevel", "error",
    ...inputs,
    "-filter_complex", graph,
    "-map", "[out]",
    "-frames:v", String(frames),
    "-c:v", "libx264", "-profile:v", "high", "-preset", "medium", "-crf", "18", ...rate, "-tune", "film",
    "-bf", "2", "-g", String(FPS * 2), "-keyint_min", String(FPS),
    "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
    "-r", String(FPS), "-fps_mode", "cfr", "-an", outFile,
  ];
}

/**
 * Encode one shot: the clip scaled and padded to 1920x1080, slowed and held as its fit says, cut
 * to the scene's frames, the previous scene's last frame dissolving away over it when asked, and
 * the subtitle strips laid over the bottom. Same H.264 settings as a slide segment but tuned for
 * film, so the segments still join without re-encoding.
 */
export function clipSegmentArgs({ clip, frames, fit, fromFrame = 0, subtitlesList = null, dissolveFrom = null, mark = null, outFile }) {
  const overlays = overlayInputs(subtitlesList, dissolveFrom, mark);
  const chain = [
    // A cut from another shot's clip starts at that frame; by number, as the checks pick frames.
    ...(fromFrame > 0 ? [`trim=start_frame=${fromFrame}`, "setpts=PTS-STARTPTS"] : []),
    `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`,
    ...(fit.speed !== 1 ? [`setpts=PTS/${fit.speed}`] : []),
    `fps=${FPS}`,
    ...(fit.pad > 0 ? [`tpad=stop_mode=clone:stop_duration=${seconds(fit.pad)}`] : []),
    `trim=end_frame=${frames}`,
    "setpts=PTS-STARTPTS",
  ];
  return encodeArgs(["-i", clip, ...overlays.inputs], overlayGraph(chain, overlays), frames, outFile);
}

/** The keyframe upscaled, then zoompan's crop window travelling as the move says, eased and scaled to the shot: one output frame per input frame. */
function motionChain(move, frames) {
  const { z, x, y } = zoompanExpr(move, frames, { eased: true, travel: motionTravel(frames, move) });
  return [
    `scale=${WIDTH * MOTION_SOURCE_SCALE}:${HEIGHT * MOTION_SOURCE_SCALE}:flags=lanczos`,
    `zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${WIDTH}x${HEIGHT}:fps=${FPS}`,
  ];
}

/**
 * Encode one still shot: its keyframe looped for the scene's length, upscaled and animated by
 * zoompan (d=1, so every looped input frame becomes one output frame and the -t on the input,
 * the trim and -frames:v all agree on exactly `frames`), then the same dissolve, strips and
 * colour chain and the same encoder flags as a clip segment, so the join still copies, with
 * the bitrate capped at MOTION_MAX_RATE.
 */
export function motionSegmentArgs({ keyframe, frames, move, subtitlesList = null, dissolveFrom = null, mark = null, outFile }) {
  const overlays = overlayInputs(subtitlesList, dissolveFrom, mark);
  // The keyframe is RGB and carries no colour description: converted here with the BT.709 matrix
  // (as the slides path does), or format=yuv420p in COLOUR would use swscale's default BT.601
  // and setparams would label the result BT.709, off-colour against the neighbouring clips.
  const chain = [...motionChain(move, frames), `scale=${WIDTH}:${HEIGHT}:out_color_matrix=bt709:out_range=tv`, "format=yuv420p", `trim=end_frame=${frames}`, "setpts=PTS-STARTPTS"];
  const inputs = ["-loop", "1", "-framerate", String(FPS), "-t", seconds(frames), "-i", keyframe, ...overlays.inputs];
  return encodeArgs(inputs, overlayGraph(chain, overlays), frames, outFile, ["-maxrate", MOTION_MAX_RATE, "-bufsize", MOTION_RATE_BUFFER]);
}

/**
 * Compare the first frame a motion segment would show with the keyframe itself, straight from
 * the picture chain: the strips carry the first line's text from frame 0 and a dissolve opens
 * on the previous scene, so the encoded segment's frame 0 is not the picture to measure. For a
 * move that starts at identity, this is the keyframe upscaled and scaled back, and a low score
 * means the zoompan expressions no longer open on the whole picture.
 */
export function motionFramePsnrArgs(keyframe, move, frames) {
  return [
    "-hide_banner", "-nostats", "-i", keyframe, "-i", keyframe,
    "-lavfi", `[0:v]${motionChain(move, frames).join(",")},select=eq(n\\,0),format=rgb24[a];[1:v]scale=${WIDTH}:${HEIGHT},format=rgb24[b];[a][b]psnr`,
    "-frames:v", "1", "-f", "null", "-",
  ];
}

/** Frame `n` of a video as a PNG, picked by number rather than by seeking. */
export function frameArgs(video, n, outFile) {
  return ["-hide_banner", "-y", "-loglevel", "error", "-i", video, "-vf", `select=eq(n\\,${n})`, "-fps_mode", "passthrough", "-frames:v", "1", outFile];
}

/** The last frame of a segment as a PNG, for the dissolve into the next scene. */
export function lastFrameArgs(segment, frames, outFile) {
  return frameArgs(segment, frames - 1, outFile);
}

/** The compressor ratio that takes about duck_db off the music while the voice speaks. */
export function duckRatio(duckDb) {
  const duck = Math.min(Math.abs(duckDb), VOICE_OVER_THRESHOLD_DB - 1);
  if (duck <= 0) return 1;
  return Number((VOICE_OVER_THRESHOLD_DB / (VOICE_OVER_THRESHOLD_DB - duck)).toFixed(3));
}

/** Whether the music is a scored track (core/drama.mjs resolveMusic): one file as long as the cut, played as it is. */
export const isScored = (music) => music?.scored === true;

/**
 * Whether the voice drives a compressor on the music. A bed always has one, as before scored
 * tracks existed (duck_db 0 makes its ratio 1); a scored track is already lowered under its
 * lines, so it has one only when the script asks for more with duck_db.
 */
export const ducksUnderVoice = (music) => !(isScored(music) && duckRatio(music.duck_db) === 1);

/**
 * A scored track alone, as it sits under the voice: cut or padded with silence to the video
 * (its length is checked first, scoreLengthProblem), at gain_db, with the fades the script
 * asks for. afade with a zero duration would fade over a default second, so a zero fade is left out.
 */
function scoreFilter(music, totalSeconds, label) {
  const total = totalSeconds.toFixed(6);
  const fadeIn = Math.max(0, music.fade_in_ms) / 1000;
  const fadeOut = Math.min(Math.max(0, music.fade_out_ms) / 1000, totalSeconds);
  return [
    "[1:a]aformat=sample_rates=48000:channel_layouts=stereo",
    `atrim=0:${total}`,
    "asetpts=PTS-STARTPTS",
    `apad=whole_dur=${total}`,
    ...(fadeIn > 0 ? [`afade=t=in:st=0:d=${fadeIn.toFixed(3)}`] : []),
    ...(fadeOut > 0 ? [`afade=t=out:st=${Math.max(0, totalSeconds - fadeOut).toFixed(6)}:d=${fadeOut.toFixed(3)}`] : []),
    `volume=${music.gain_db}dB[${label}]`,
  ].join(",");
}

/**
 * The music bed alone, as it sits under the voice: cut to the video, faded in and out, at
 * gain_db. Input 1 is the music, looped by the caller so a short track covers a long video.
 * A scored track is neither looped nor faded on its own (scoreFilter). A fade of 0 ms is no
 * filter at all: ffmpeg reads afade's d=0 as "not set" and fades over its default of 44,100
 * samples, so a bed asked to start at full level used to take a second to get there.
 */
export function bedFilter(music, totalSeconds, label = "bed") {
  if (isScored(music)) return scoreFilter(music, totalSeconds, label);
  const fadeIn = Math.max(0, music.fade_in_ms) / 1000;
  const fadeOut = Math.min(Math.max(0, music.fade_out_ms) / 1000, totalSeconds);
  return [
    "[1:a]aformat=sample_rates=48000:channel_layouts=stereo",
    `atrim=0:${totalSeconds.toFixed(6)}`,
    "asetpts=PTS-STARTPTS",
    ...(fadeIn > 0 ? [`afade=t=in:st=0:d=${fadeIn.toFixed(3)}`] : []),
    ...(fadeOut > 0 ? [`afade=t=out:st=${Math.max(0, totalSeconds - fadeOut).toFixed(6)}:d=${fadeOut.toFixed(3)}`] : []),
    `volume=${music.gain_db}dB[${label}]`,
  ].join(",");
}

/** The compressor that takes about duck_db off the music while the voice speaks: `[bed][side]` in, `[ducked]` out. */
export const duckFilter = (music) => `[bed][side]sidechaincompress=threshold=${DUCK_THRESHOLD}:ratio=${duckRatio(music.duck_db)}:attack=${DUCK_ATTACK_MS}:release=${DUCK_RELEASE_MS}:makeup=1:level_sc=1[ducked]`;

/**
 * Voice and music into one stereo mix: the voice (input 0) is copied to both channels and also
 * drives a compressor on the bed, so the music drops by about duck_db under speech and comes
 * back between lines; amix keeps the voice's length exactly, so the video's checks still hold.
 * A scored track with no duck_db joins the mix as it is, with no compressor on it.
 */
export function mixFilter(music, totalSeconds, sfxInput = null) {
  // With sound effects (docs/videos/ILLUSTRATED.md) a third stereo track joins the mix as it is:
  // it is placed on the frame grid and gained already, and the voice is not ducked under it.
  const effects = sfxInput === null ? [] : [`[${sfxInput}:a]aformat=sample_rates=48000:channel_layouts=stereo[effects]`];
  const mixed = sfxInput === null ? "[voice][ducked]amix=inputs=2" : "[voice][ducked][effects]amix=inputs=3";
  const ducks = ducksUnderVoice(music);
  return [
    bedFilter(music, totalSeconds, ducks ? "bed" : "ducked"),
    ducks ? `[0:a]aformat=sample_rates=48000:channel_layouts=mono,${STEREO},asplit=2[voice][side]` : `[0:a]aformat=sample_rates=48000:channel_layouts=mono,${STEREO}[voice]`,
    ...(ducks ? [duckFilter(music)] : []),
    ...effects,
    `${mixed}:duration=first:dropout_transition=0:normalize=0[mix]`,
  ].join(";");
}

/** Voice and sound effects with no music bed: the voice to stereo, the effects laid over it. */
export function effectsFilter() {
  return [`[0:a]aformat=sample_rates=48000:channel_layouts=mono,${STEREO}[voice]`, "[1:a]aformat=sample_rates=48000:channel_layouts=stereo[effects]", "[voice][effects]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]"].join(";");
}

const loudnorm = (extra = "", range = LOUDNESS.range) => `loudnorm=I=${LOUDNESS.integrated}:TP=${LOUDNESS.truePeak}:LRA=${range}${extra}`;
/** The loudness range the normalization keeps: the channel's, or a scored track's wider one. */
const mixRange = (music) => (isScored(music) ? SCORE_LOUDNESS_RANGE : LOUDNESS.range);

// A bed is looped to the video's length; a scored track is as long as the video and plays once.
const musicInput = (file, totalSeconds, music = null) => [...(isScored(music) ? [] : ["-stream_loop", "-1"]), "-t", totalSeconds.toFixed(6), "-i", file];

/**
 * The inputs and the filter of the sound: the narration, the music bed when there is a track
 * (looped to the video's length, unless it is scored), the effects track when there is one. `{ inputs, filter }`.
 */
export function soundGraph(narration, { musicFile = null, music = null, sfxFile = null }, totalSeconds) {
  if (musicFile) {
    return { inputs: ["-i", narration, ...musicInput(musicFile, totalSeconds, music), ...(sfxFile ? ["-i", sfxFile] : [])], filter: mixFilter(music, totalSeconds, sfxFile ? 2 : null) };
  }
  if (sfxFile) return { inputs: ["-i", narration, "-i", sfxFile], filter: effectsFilter() };
  throw new PlanError("soundGraph needs a music track or an effects track; plain narration uses plan.mjs normalizeArgs");
}

/** First loudnorm pass over the mix. `sound` is `{ musicFile, music, sfxFile }` or, as before, the music file alone. */
export function measureMixArgs(narration, musicFile, music, totalSeconds, sfxFile = null) {
  const { inputs, filter } = soundGraph(narration, { musicFile, music, sfxFile }, totalSeconds);
  return ["-hide_banner", "-nostats", ...inputs, "-filter_complex", `${filter};[mix]${loudnorm(":print_format=json", mixRange(music))}[out]`, "-map", "[out]", "-f", "null", "-"];
}

/** The codec of the cut's own audio: AAC-LC at 384 kb/s; a dub (dubs/encode.mjs) may ask for its upload format instead. */
export const MIX_CODEC = ["-c:a", "aac", "-b:a", "384k"];

/** Second loudnorm pass over the mix with the first pass's measurement, linear, to stereo 48 kHz in `codec`. */
export function mixArgs(narration, musicFile, music, totalSeconds, measured, outFile, sfxFile = null, codec = MIX_CODEC) {
  const second = `:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`;
  const { inputs, filter } = soundGraph(narration, { musicFile, music, sfxFile }, totalSeconds);
  return ["-hide_banner", "-y", "-loglevel", "error", ...inputs, "-filter_complex", `${filter};[mix]${loudnorm(second, mixRange(music))},aresample=48000[out]`, "-map", "[out]", ...codec, "-ar", "48000", outFile];
}

/** The bed alone through ebur128, to know how loud the music sits before the voice is added. */
export function bedLoudnessArgs(narration, musicFile, music, totalSeconds) {
  return [
    "-hide_banner", "-nostats", "-i", narration, ...musicInput(musicFile, totalSeconds, music),
    "-filter_complex", `${bedFilter(music, totalSeconds)};[bed]ebur128=peak=true[out]`,
    "-map", "[out]", "-f", "null", "-",
  ];
}

/**
 * Where the bed ends up in the final mix: loudnorm's linear pass moves the whole mix from the
 * measured loudness to the target, and the bed with it.
 */
export function bedLevel(bedIntegrated, measured) {
  return Number((bedIntegrated + (LOUDNESS.integrated - Number(measured.input_i))).toFixed(1));
}

export function checkBed(level) {
  return level > MAX_BED_LUFS ? [`music bed at ${level} LUFS in the mix, above ${MAX_BED_LUFS}; lower music.gain_db`] : [];
}

const tenth = (value) => (Number.isFinite(value) ? Number(value.toFixed(1)) : null);
const hundredth = (value) => Number(value.toFixed(2));

/**
 * Decode a whole audio file and count its samples at 48 kHz: a header's duration is not the
 * audio the file holds, and ffmpeg's progress clock stops at the start of the last packet.
 */
export function decodedLengthArgs(file) {
  return ["-hide_banner", "-nostats", "-i", file, "-map", "0:a:0", "-af", "aresample=48000,astats=measure_perchannel=none:measure_overall=Number_of_samples", "-f", "null", "-"];
}

/** The seconds of audio astats counted (decodedLengthArgs' stderr), or null when it printed no count. */
export function parseDecodedSeconds(stderr) {
  const match = /Number of samples:\s*(\d+)/.exec(String(stderr));
  return match && Number(match[1]) > 0 ? Number(match[1]) / 48_000 : null;
}

/** Why a scored track of `trackSeconds` cannot go under a cut of `totalSeconds`, or null. */
export function scoreLengthProblem(track, trackSeconds, totalSeconds) {
  if (!(Number.isFinite(trackSeconds) && trackSeconds > 0)) return `music.track ${track} could not be decoded to measure its length`;
  const apart = trackSeconds - totalSeconds;
  if (Math.abs(apart) <= SCORE_LENGTH_TOLERANCE_SECONDS) return null;
  return `music.track ${track} is a scored track of ${trackSeconds.toFixed(3)} s, ${Math.abs(apart).toFixed(3)} s ${apart > 0 ? "longer" : "shorter"} than the ${totalSeconds.toFixed(3)} s cut: a score is built for one cut and is neither looped nor trimmed past ${SCORE_LENGTH_TOLERANCE_SECONDS} s; build it again for this cut (or drop music.scored to loop it as a bed)`;
}

/**
 * What the two-pass normalization will do to a mix it measured (`measured` is loudnorm's first
 * pass), which is loudnorm's own rule: it adds one gain to everything while the loudest peak
 * stays under the ceiling and the range inside the one it was given; else it works dynamically,
 * holding the peaks down with its limiter and adding `target_offset` to make up for what that
 * takes off. A voice with sharp peaks is held down; music between the lines has no such peaks,
 * so it comes out that much higher. `move_db` is what the music between lines gains in all.
 * `{ gain_db, linear, offset_db, move_db, peak_dbtp, range_lu }`.
 */
export function normalizationOf(measured, music = null) {
  const loudness = Number(measured.input_i);
  const peak = Number(measured.input_tp);
  const range = Number(measured.input_lra);
  const gain = LOUDNESS.integrated - loudness;
  const linear = peak !== 99 && Number(measured.input_thresh) !== -70 && range !== 0 && loudness !== 0 && peak + gain <= LOUDNESS.truePeak && range <= mixRange(music);
  const offset = linear ? 0 : Number(measured.target_offset) || 0;
  return { gain_db: hundredth(gain), linear, offset_db: hundredth(offset), move_db: hundredth(gain + offset), peak_dbtp: tenth(peak + gain), range_lu: tenth(range) };
}

/**
 * A scored track's levels are levels in the finished -14 LUFS mix (`under` -30, `peak` -16), but
 * the narration it is mixed with is as loud as the voices made it, and the normalization then
 * moves voice and music together. So the track is mixed at the opposite of that move
 * (normalizationOf's `move_db`, which sound.mjs placeScore finds by measuring), and the script's
 * gain_db trims on top. Returns the music with the gain to mix at.
 */
export function scoreAgainst(music, move) {
  if (!Number.isFinite(move)) throw new PlanError("the narration is silent: a scored track has no voice to be set against");
  return { ...music, gain_db: hundredth(music.gain_db - move) };
}

/**
 * When somebody speaks: each line from its first sample to its last (the pause after it is not
 * speech), as `{ start, end, lines }` in seconds, lines closer together than one momentary
 * window joined into one stretch, since no measurement tells them apart. `lines` keeps each
 * line's id and its own seconds, so a loud passage can name the lines it lies under.
 */
export function speechIntervals(timeline) {
  const rate = timeline.sample_rate;
  const intervals = [];
  for (const line of timeline.lines ?? []) {
    const start = line.start_frame / FPS;
    const end = start + line.audio_samples / rate;
    const last = intervals.at(-1);
    if (last && start - last.end < SCORE_MOMENTARY_SECONDS) {
      last.end = Math.max(last.end, end);
      last.lines.push({ id: line.id, start, end });
    } else {
      intervals.push({ start, end, lines: [{ id: line.id, start, end }] });
    }
  }
  return intervals;
}

const power = (lufs) => (Number.isFinite(lufs) ? 10 ** (lufs / 10) : 0);
const EDGE = 1e-6;
// ebur128 prints a window every 100 ms, at times that are not exact tenths (0.399979): a
// stretch's length is compared with half a step of slack.
const STEP_SLACK = 0.05;
// Two stretches whose energies differ by less than this (0.0004 dB) are as loud as each other.
const LEVEL = 1e-4;

/**
 * The loudest stretch of at most SCORE_WINDOW_SECONDS between `start` and `end`, from ebur128's
 * momentary windows (`{ t, m }`, the window ending at t; sfx.mjs parseEbur128Windows): the mean
 * energy of the windows lying wholly inside, which is the stretch's loudness. A span shorter
 * than one window takes the window centred on it. `{ lufs, from, to }`, or null with no window.
 * `leaveOut` (0 to 1) drops that share of each stretch's windows, the loudest first, before the
 * mean: the level the music holds, with a hit taken out of it.
 */
export function loudestStretch(windows, start, end, { leaveOut = 0 } = {}) {
  const inside = windows.filter((window) => window.t - SCORE_MOMENTARY_SECONDS >= start - EDGE && window.t <= end + EDGE);
  if (!inside.length) {
    const centre = (start + end) / 2 + SCORE_MOMENTARY_SECONDS / 2;
    const nearest = windows.reduce((best, window) => (best === null || Math.abs(window.t - centre) < Math.abs(best.t - centre) ? window : best), null);
    if (!nearest || Math.abs(nearest.t - centre) > SCORE_MOMENTARY_SECONDS) return null;
    return { lufs: Number.isFinite(nearest.m) ? nearest.m : -Infinity, from: Math.max(0, nearest.t - SCORE_MOMENTARY_SECONDS), to: nearest.t };
  }
  // A stretch is the full three seconds wherever the span holds one; only a shorter span is
  // judged on all of itself. Without this the first windows of a span were stretches of their
  // own, and a hit's tail under the first syllable was held to a momentary level, not a short-term one.
  const whole = Math.min(SCORE_WINDOW_SECONDS, inside.at(-1).t - inside[0].t + SCORE_MOMENTARY_SECONDS);
  let best = null;
  let sum = 0;
  let first = 0;
  for (let last = 0; last < inside.length; last += 1) {
    sum += power(inside[last].m);
    while (inside[last].t - inside[first].t + SCORE_MOMENTARY_SECONDS > SCORE_WINDOW_SECONDS + STEP_SLACK) {
      sum -= power(inside[first].m);
      first += 1;
    }
    if (inside[last].t - inside[first].t + SCORE_MOMENTARY_SECONDS < whole - STEP_SLACK) continue;
    const count = last - first + 1;
    const dropped = Math.floor(count * leaveOut);
    const held = dropped ? inside.slice(first, last + 1).map((window) => power(window.m)).sort((a, b) => a - b).slice(0, count - dropped) : null;
    const mean = held ? held.reduce((total, each) => total + each, 0) / held.length : Math.max(sum, 0) / count;
    // Of stretches as loud as each other (a steady passage), the longest and then the first is named.
    const louder = best === null || mean > best.mean * (1 + LEVEL) || (mean >= best.mean * (1 - LEVEL) && count > best.count);
    if (louder) best = { mean, count, from: inside[first].t - SCORE_MOMENTARY_SECONDS, to: inside[last].t };
  }
  return { lufs: best.mean > 0 ? 10 * Math.log10(best.mean) : -Infinity, from: Math.max(0, best.from), to: best.to };
}

/**
 * Where a scored track sits in the finished mix. `windows` are the music alone as it enters the
 * mix (gained, ducked when the script asks), `intervals` are speechIntervals, `move` is what
 * the normalization adds to music between lines (normalizationOf's `move_db`; under a voice it
 * holds down, the music is held down with it, so a level under speech is never understated).
 * `speech` has the loudest stretch under every stretch of speech, its loudest third left out
 * (SCORE_HIT_SHARE), `loudest` the loudest stretch of the whole track with nothing left out;
 * every level in LUFS in the finished mix, null where the music is silent.
 */
export function scoreLevels(windows, intervals, totalSeconds, move = 0) {
  const placed = (stretch) => (stretch ? { lufs: tenth(stretch.lufs + move), from: hundredth(stretch.from), to: hundredth(stretch.to) } : null);
  return {
    speech: intervals.map((interval) => {
      const stretch = loudestStretch(windows, interval.start, interval.end, { leaveOut: SCORE_HIT_SHARE });
      // The lines the loudest stretch lies under; every line of the stretch when it was not measured.
      const under = stretch ? interval.lines.filter((line) => line.end > stretch.from && line.start < stretch.to) : [];
      return { start: hundredth(interval.start), end: hundredth(interval.end), lines: (under.length ? under : interval.lines).map((line) => line.id), measured: placed(stretch) };
    }),
    loudest: placed(loudestStretch(windows, 0, totalSeconds)),
  };
}

const linesOf = (lines) => (lines.length > 1 ? `lines ${lines[0]} to ${lines.at(-1)}` : `line ${lines[0]}`);

/**
 * What is wrong with a scored track's levels (scoreLevels): music above SCORE_MAX_SPEECH_LUFS
 * under a stretch of speech, each named by its seconds and lines, or above SCORE_MAX_LUFS
 * anywhere; a stretch of speech no window measured fails too, since nothing proves it clear.
 */
export function checkScore(levels) {
  const problems = [];
  const speechLimit = SCORE_MAX_SPEECH_LUFS + SCORE_TOLERANCE_LU;
  const unmeasured = levels.speech.filter((each) => each.measured === null);
  if (unmeasured.length) problems.push(`the score was not measured under ${unmeasured.length} of ${levels.speech.length} stretches of speech (first at ${unmeasured[0].start.toFixed(2)} s): no ebur128 window covers them`);
  const loud = levels.speech.filter((each) => each.measured && each.measured.lufs !== null && each.measured.lufs > speechLimit);
  for (const each of loud.slice(0, SCORE_PROBLEMS_LISTED)) {
    problems.push(`the score is at ${each.measured.lufs} LUFS under speech from ${each.measured.from.toFixed(2)} to ${each.measured.to.toFixed(2)} s (${linesOf(each.lines)}), above ${SCORE_MAX_SPEECH_LUFS} ± ${SCORE_TOLERANCE_LU} with its loudest second left out; lower the music that keeps playing under those lines, or music.gain_db`);
  }
  if (loud.length > SCORE_PROBLEMS_LISTED) problems.push(`the score is above ${SCORE_MAX_SPEECH_LUFS} ± ${SCORE_TOLERANCE_LU} LUFS under ${loud.length - SCORE_PROBLEMS_LISTED} more stretches of speech`);
  const loudest = levels.loudest;
  if (loudest && loudest.lufs !== null && loudest.lufs > SCORE_MAX_LUFS + SCORE_TOLERANCE_LU) {
    problems.push(`the score reaches ${loudest.lufs} LUFS from ${loudest.from.toFixed(2)} to ${loudest.to.toFixed(2)} s, above ${SCORE_MAX_LUFS} ± ${SCORE_TOLERANCE_LU} for music between lines; lower that passage, or music.gain_db`);
  }
  return problems;
}

/** What checks.json keeps of a scored track: how it was set against the voice and its loudest places. */
export function scoreRecord(levels, { voiceIntegrated, gainDb, trackSeconds, normalization }) {
  const underSpeech = levels.speech.map((each) => each.measured).filter((measured) => measured && measured.lufs !== null);
  const loudestSpeech = underSpeech.reduce((best, measured) => (best === null || measured.lufs > best.lufs ? measured : best), null);
  return {
    track_seconds: Number(trackSeconds.toFixed(3)),
    voice_lufs: tenth(voiceIntegrated),
    gain_db: gainDb,
    normalization: normalization.linear ? "linear" : "dynamic",
    normalization_offset_db: normalization.offset_db,
    speech_stretches: levels.speech.length,
    loudest_under_speech: loudestSpeech,
    loudest: levels.loudest,
    limits: { under_speech_lufs: SCORE_MAX_SPEECH_LUFS, lufs: SCORE_MAX_LUFS, tolerance_lu: SCORE_TOLERANCE_LU, window_seconds: SCORE_WINDOW_SECONDS, under_speech_left_out_seconds: Number((SCORE_WINDOW_SECONDS * SCORE_HIT_SHARE).toFixed(1)) },
  };
}

/** Why a shot's first frame does not look like its keyframe, or null. */
export function keyframeProblem(scene, psnr) {
  if (psnr >= KEYFRAME_MIN_PSNR) return null;
  return `shot ${scene.id} frame 0 does not look like its keyframe (PSNR ${psnr.toFixed(1)} dB, below ${KEYFRAME_MIN_PSNR})`;
}

/** Why a shot cut from another shot's clip does not open on that clip's frame at from_s, or null. */
export function sourceFrameProblem(scene, psnr) {
  if (psnr >= KEYFRAME_MIN_PSNR) return null;
  return `shot ${scene.id} frame 0 does not match ${scene.source.shot}'s clip at ${scene.source.from_s} s (PSNR ${psnr.toFixed(1)} dB, below ${KEYFRAME_MIN_PSNR})`;
}
