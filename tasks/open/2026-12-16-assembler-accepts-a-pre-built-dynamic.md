---
id: 2026-12-16-assembler-accepts-a-pre-built-dynamic
title: Assembler accepts a pre-built dynamic music score (music.scored)
status: in-progress
priority: P1
area: tools
owner: claude-cloud-adoring-newton
claimed_at: 2026-12-16T00:47:38Z
created_at: 2026-12-16T00:46:55Z
completed_at:
branch: claude/adoring-newton-xoivbu
depends_on: []
scope:
  - tools/video/core/drama.mjs
  - tools/video/core/drama.test.mjs
  - tools/video/assemble/drama.mjs
  - tools/video/assemble/drama.test.mjs
  - tools/video/assemble/score.test.mjs
  - tools/video/assemble/cli.mjs
  - tools/video/assemble/sfx.mjs
  - tools/video/assemble/sound.mjs
  - tools/video/dubs/cli.mjs
  - docs/videos/DRAMA.md
  - .agents/skills/youtube-video/references/drama.md
  - docs/videos/long-form/review.md
  - docs/videos/long-form/review.json
---

# Assembler accepts a pre-built dynamic music score (music.scored)

## Why

`tools/video/assemble/drama.mjs` knew one kind of music: a bed. It looped the track to the
length of the cut, set it 20 dB down, ducked it under the voice and failed the cut when the
track's integrated loudness in the mix was above -24 LUFS (`MAX_BED_LUFS`). That is right for a
bed and is why every episode sounded the same from the first second to the last.

The owner's sound rules (Drive `_規則/短劇與漫劇/配樂與音效設計.md`) and the shared library's
`工具/score.py` now build a score instead: one WAV as long as the episode, whose level is
planned (`under` -30, `bed` -26, `lead` -20, `peak` -16 LUFS in a -14 mix; a hard stop before a
reveal; a hit on the frame). The assembler rejected such a track on the integrated gate, and
would also have looped, re-gained, ducked and faded it. The only way through was to build the
score so quiet that its dynamics were gone.

## Definition of done

- [x] A script with `"music": { "track": "score.wav", "scored": true }` assembles with the
      score's dynamics intact: what was built at -20 LUFS between lines is at about -20 in
      `final.mp4`, a hard stop is silent, and the track reaches the end of the cut.
- [x] Dialogue is protected by a check that names where it failed:
      `CHECK the score is at -20.3 LUFS under speech from 8.50 to 11.50 s (line k7p2), above -26 ± 2; ...`.
- [x] A script without `music.scored` validates, hashes (`mixHash`) and builds the same ffmpeg
      arguments as before, and passes or fails the -24 LUFS ceiling exactly as before.

## Steps

- [x] `tools/video/core/drama.mjs`: `music.scored` (only `true`), `DEFAULT_SCORED_MUSIC`
      (gain 0, duck 0, no fades), gain range -40..12 for a scored track, not with `music.prompt`.
- [x] `tools/video/assemble/drama.mjs`: no loop, `apad=whole_dur`, no compressor unless
      `duck_db` < 0, fades only when asked, loudnorm LRA 20, length rule, `normalizationOf`,
      `scoreAgainst`, `speechIntervals`, `loudestStretch`, `scoreLevels`, `checkScore`, `scoreRecord`.
- [x] `tools/video/assemble/sound.mjs` `placeScore`, wired into `assemble/cli.mjs` and `dubs/cli.mjs`;
      `sfx.mjs` `duckedBedArgs` measures the score without a compressor when the mix has none.
- [x] Tests: `tools/video/assemble/score.test.mjs` (graph strings, pure checks, and ffmpeg runs
      of a good score, a score loud under a line, a flat bed under and over the ceiling, and the
      CLI refusing a score of another length), plus the validation test in `core/drama.test.mjs`.
- [x] Docs: `docs/videos/DRAMA.md` 「配樂軌」 and the `music` bullet in
      `.agents/skills/youtube-video/references/drama.md`.
- [x] Duration review receipt rebound for the three bound files this touches
      (`docs/videos/long-form/review.{md,json}`), by an independent reviewer.

## How to verify

```bash
node --test tools/video/assemble/score.test.mjs tools/video/assemble/drama.test.mjs \
  tools/video/assemble/sfx.test.mjs tools/video/core/drama.test.mjs   # needs ffmpeg
npm run test:tools && npm run check:tasks
```

By hand: take a drama workdir that has been through `tts`, put a `score.py` track in
`<VIDEO_WORKDIR>/_music/`, set `"music": { "track": "score.wav", "scored": true }` and run
`node tools/video/cli.mjs assemble <slug>`. The last line reads
`music bed -27.4 LUFS (scored: at most -33.3 under speech, -19.8 at its loudest)` and
`checks.json` holds `metrics.music_score`. Make one passage under a line 10 dB louder and the
same command exits 1 with the `CHECK the score is at ...` line; cut 3 s off the track and it
exits 2 before encoding anything.

## Notes

- **The claim was forced.** `claim` refused over eight tasks whose scope overlaps these files:
  `2026-10-04-fault-checks-for-the-drama-judges`, `2026-10-16-bind-story-audits-and-narration-to`,
  `2026-10-20-tutorial-flow-and-hooks-rules-learned`, `2026-10-25-record-the-english-card-eight-language`,
  `2026-11-04-dub-dramas-whose-characters-speak-one`, `2026-11-04-send-check-audio-transcriptions-and-dub`,
  `2026-11-12-dubs-in-the-eight-languages-use` and `2026-12-06-video-skills-and-board-follow-drive`.
  All eight claims are 10 to 60 days old (stale after 24 hours) and their pull requests are merged
  (#1791, #1548, #1643, #2015, #2013, #2085, #2257); the one open pull request found (#2062)
  touches none of the scoped files. They were left as they are: closing them is their owners' call.
- **The track's levels are levels in the finished mix.** Raw narration is not normalized (about
  -23 LUFS from TTS, -16 in the fixture) and the two-pass loudnorm lifts the whole mix to -14, so
  a track built at -20 would land near -11 if it were mixed as it is. `placeScore` measures the
  voice, then the mix of voice and track, and mixes the track the opposite number of dB until the
  measurement agrees with the placement (at most 5 passes; 1 or 2 in practice). `gain_db` trims
  on top of that, which is why it may be positive.
- **Dynamic normalization.** When the voice's peaks would pass -1 dBTP after the lift, loudnorm
  leaves linear mode: its limiter holds the peaks and `target_offset` makes the loss up, so music
  between lines, which has no peaks to hold, comes out that much louder. Measured twice with a
  clicky voice: offsets of 2.55 and 1.70 dB matched the shift within 0.3 dB. `normalizationOf`
  applies loudnorm's own rule and both the placement and the check allow for it;
  `metrics.music_score.normalization` says which mode the cut got.
- **LRA 20 for a scored mix.** With 11, loudnorm rides gain outside the programme's range and
  pulls the quiet passages between lines up. 20 and 50 are both accepted by ffmpeg 6.1.1; 20 is
  the documented maximum of older builds.
- **Limits and tolerance.** -26 under speech and -16 anywhere are the task's numbers (and
  `score.py`'s `bed` and `peak`). Each is judged on the loudest 3 s (EBU short-term), with 2 LU
  of tolerance: 1 LU rejected scores the rules sanction, because the builder places a passage by
  its average and its loudest 3 s runs over, and a -10 hit on a `peak` passage reads about -14.3.
- **Speech intervals** come from `timeline.json`: a line from its first sample to its last
  (`start_frame`, `audio_samples`), the pause after it not counted; lines less than 0.4 s apart
  are one stretch. The message names only the lines under the loud 3 s.
- **Length** is decoded and counted (`astats`), not read from the header: `-progress
  out_time_us` reported 1.984 s for a 2.000 s WAV. A mismatch over 0.5 s exits 2 (usage) before
  any segment is encoded; padding or trimming more than that would put every cue on the wrong frame.
- **Shorts** validate `music` on their own (`tools/video/shorts/core.mjs`) and refuse `scored`;
  nothing was changed there.
- **Not fixed, seen on the way:** a bed with `fade_in_ms: 0` still gets `afade ... d=0`, and
  ffmpeg reads a zero duration as its default, about a second. A scored track omits the filter
  instead. Changing the bed would change existing episodes' audio, so it is its own task:
  `2026-12-16-a-music-bed-with-fade-in`.
- **Dubs place the score but do not check it.** `dub` sets the track against each dub's own
  narration, but runs neither the length rule nor `checkScore`; the zh-TW `assemble` is the
  gate. Filed as `2026-12-16-dubs-check-a-scored-music-track` (the duration reviewer's remark).
- **A cut with no voice at all** cannot take a scored track: `placeScore` stops with
  `the narration is silent: a scored track has no voice to be set against`, after the segments
  are encoded. loudnorm would lift music alone to -14 LUFS whatever was built.
- **Duration receipt.** `docs/videos/long-form/review.md` has the increment
  `Scored music track increment: 3 files (2026-12-16)`, written by a separate reviewer agent that
  read the diff and measured that tracks 0.4 s short or long still mix to the narration's exact
  sample count. Any later edit to `assemble/cli.mjs`, `core/drama.mjs` or `core/drama.test.mjs`
  needs another increment.
- **Unrelated red in this container:** 16 tests in `tools/deploy-host-verify.test.mjs` fail on
  `mawk 1.3.4` (`REcompile() - panic`), the same on an untouched checkout of `main`.
- **Drive still describes the workaround.** `工具/score.py` carries an `assembler_note` and
  `_接手/STATE.md` a to-do about the -24 gate; they can go once this is deployed (`vdrive push-rule`).
