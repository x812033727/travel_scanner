---
id: 2026-12-16-dubs-check-a-scored-music-track
title: Dubs check a scored music track under their own lines
status: open
priority: P2
area: tools
owner:
claimed_at:
created_at: 2026-12-16T01:23:20Z
completed_at:
branch:
depends_on: []
scope:
  - tools/video/dubs/dubs.test.mjs
---

# Dubs check a scored music track under their own lines

## Why

`assemble` checks a scored music track (`music.scored`, `docs/videos/DRAMA.md` 「配樂軌」) where it
sits in the finished mix: no louder than -26 ± 2 LUFS under any stretch of speech, and its length
within 0.5 s of the cut. `tools/video/dubs/cli.mjs` carries the same track under each dub and
places it against that dub's own narration (`placeScore`), but runs neither check. A dub's lines
sit in the zh-TW slots yet are not the same audio: a line that overruns its slot can speak over
music that had already come back up, and nothing says so. And when `music.sha256` is not set, a
track swapped for one of another length after `assemble` is padded or trimmed in the dub without
a word.

Found by the duration reviewer of `2026-12-16-assembler-accepts-a-pre-built-dynamic`.

## Definition of done

- [ ] A dub whose voice runs over a loud passage of the scored track says so, naming the seconds
      and the line, the way `assemble` does. Decide with the owner whether that stops the dub or
      warns: a dub cannot move the score, only the zh-TW cut can.
- [ ] A dub refuses a scored track whose length is not the cut's.

## Steps

- [ ] Work out where each dubbed line really sounds (the dub's own timing, not `timeline.json`'s
      zh-TW samples) and feed that to `speechIntervals`-shaped data.
- [ ] Reuse `scoreLengthProblem`, `scoreLevels` and `checkScore` from `tools/video/assemble/drama.mjs`
      and `duckedBedArgs` from `sfx.mjs`; do not copy them.
- [ ] Tests beside `tools/video/dubs/dubs.test.mjs`.

## How to verify

`node --test tools/video/dubs/dubs.test.mjs tools/video/assemble/score.test.mjs`

## Notes

`tools/video/dubs/cli.mjs` is not bound by the duration review receipt
(`docs/videos/long-form/review.json`) today; run `node tools/video/long-form/cli.mjs check`
after editing all the same.
