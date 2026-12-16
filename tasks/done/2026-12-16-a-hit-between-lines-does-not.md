---
id: 2026-12-16-a-hit-between-lines-does-not
title: A hit between lines does not fail a scored track
status: done
priority: P2
area: tools
owner: claude-cloud-adoring-newton
claimed_at: 2026-12-16T03:57:07Z
created_at: 2026-12-16T03:56:43Z
completed_at: 2026-12-16T04:03:06Z
branch: claude/adoring-newton-xoivbu
depends_on: []
scope:
  - .agents/skills/youtube-video/references/drama.md
---

# A hit between lines does not fail a scored track

## Why

The check a scored music track answers to (`music.scored`, `docs/videos/DRAMA.md` 「配樂軌」) held
the music under every stretch of speech to -26 ± 2 LUFS over its loudest three seconds. Run on
the owner's own example score (Drive `_共用音樂音效庫/工具/範例/配樂軌範例-種田第1集-配婚令.json`, built
by `score.py` from the library's tracks, with a voice in the cue sheet's dialogue spans), it
failed in two of thirteen stretches, both on a device the sound rules prescribe:

- the hit at 7.8 s lands in the 0.39 s between two lines and rings on under the second: -19.9;
- the sting at 67.7 s ends under the first words of the next line: -22.8.

The rules put hits "between sentences or at the end of one", and a hit is over in a moment. The
owner chose (2026-12-16, asked in the session) to let short hits through.

The same run showed a plain bug: the first windows of a stretch of speech were treated as
stretches of their own, so a hit's tail under a line's first syllable was held to a momentary
level (0.4 s) and not to three seconds (-18.2 where the three seconds read -22.8).

## Definition of done

- [x] Under speech the level is the music that keeps playing: of every three seconds the
      loudest one is left out. The owner's example passes (-25.0 at most; the limit is -24).
- [x] Music that stays loud under a line still fails, and the message says what was left out.
- [x] A span that holds three seconds is judged on whole three-second stretches only.
- [x] The overall limit (-16 ± 2 over any three seconds, nothing left out) is unchanged, so the
      hit itself is still bounded.

## Steps

- [x] `loudestStretch(windows, start, end, { leaveOut })` drops that share of each stretch's
      windows, loudest first; `scoreLevels` asks for `SCORE_HIT_SHARE` (a third) under speech.
- [x] The whole-stretch rule, with half a step of slack: ebur128's window times are not exact
      tenths (0.399979), which made every candidate a hair short.
- [x] Tests in `tools/video/assemble/score.test.mjs`: the pure cases, and ffmpeg runs of a hit
      just before a line (passes) and music held there (fails).
- [x] `docs/videos/DRAMA.md` and the skill reference.

## How to verify

```bash
node --test tools/video/assemble/score.test.mjs tools/video/dubs/dubs.test.mjs
```

The real example: pull the seven files the cue sheet names from `videobackup:AI劇/_共用音樂音效庫`,
run `score.py` with `"length": 81.5` in place of `video`/`mix_out`, and put the track through
`placeScore`, `duckedBedArgs`, `scoreLevels` and `checkScore` with a voice in the `dialogue` spans.
Before: two `CHECK` lines. After: none; under speech -25.0, -29.5, -33.4, -31.2, -36.1, -30.3,
-31.1, -30.8, silent, -25.4, -25.1.

## Notes

- Measures tried on the example (per line, in the finished mix): the plain three-second mean
  read -22.0 and -22.8 on the two stretches; with the loudest third left out, -30.6 and -25.4;
  with the loudest half left out, -33.4 and -26.1. A third was enough and keeps two seconds of
  every three in the reading.
- A hit whose windows span more than a second is not wholly left out (a 0.4 s window smears a
  0.6 s hit over ten 100 ms steps); its tail counts as music, which is the intent.
- The message keeps its opening (`the score is at … LUFS under speech from … (line …), above -26 ± 2`)
  so `tools/video/dubs/dubs.test.mjs`, which is bound by the duration review receipt, did not
  have to change. No bound file is touched.
- `checks.json` `metrics.music_score.limits` gains `under_speech_left_out_seconds: 1`.
- `talk_level: "bed"` (-26) in a cue sheet sits 2 dB under the limit: the example's last line
  reads -25.1. A busier track there can trip the check; the message names the seconds.
- The claim was forced over the same three stale claims as the task before it
  (`2026-10-20-tutorial-flow-and-hooks-rules-learned`, `2026-10-25-record-the-english-card-eight-language`,
  `2026-12-06-video-skills-and-board-follow-drive`).
