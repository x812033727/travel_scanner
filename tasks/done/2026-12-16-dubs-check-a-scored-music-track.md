---
id: 2026-12-16-dubs-check-a-scored-music-track
title: Dubs check a scored music track under their own lines
status: done
priority: P2
area: tools
owner: claude-cloud-adoring-newton
claimed_at: 2026-12-16T01:29:54Z
created_at: 2026-12-16T01:23:20Z
completed_at: 2026-12-16T02:17:33Z
branch: claude/adoring-newton-xoivbu
depends_on: []
scope:
  - tools/video/dubs/dubs.test.mjs
  - docs/videos/DRAMA.md
  - docs/videos/long-form/review.md
  - docs/videos/long-form/review.json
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

- [x] A dub whose voice runs over a loud passage of the scored track says so, naming the seconds
      and the line, the way `assemble` does. It **warns and still writes the track** (decided
      here, see the notes): `  WARNING the score is at -21.5 LUFS under speech from ... (line ...)`
      on stdout and `music_score.problems` in the dub's `timeline.json`.
- [x] A dub refuses a scored track whose length is not the cut's (exit 2,
      `the dub cannot carry the music: music.track score.wav is a scored track of ...`).

## Steps

- [x] Speech is each dubbed line where it was laid in its window: `start_frame` and the placed
      clip's own sample count (the sped-up copy when the window was sped up), fed to
      `speechIntervals`.
- [x] `scoreLengthProblem`, `scoreLevels`, `checkScore`, `scoreRecord` and `duckedBedArgs` are
      reused from `tools/video/assemble/`, not copied.
- [x] Test in `tools/video/dubs/dubs.test.mjs`: a short track is refused, a quiet one is mixed
      once through with no compressor, a loud one is written with its warning.
- [x] `docs/videos/DRAMA.md` 「配樂軌」 says what a dub does.

## How to verify

`node --test tools/video/dubs/dubs.test.mjs tools/video/assemble/score.test.mjs`

## Notes

- **Warn, not refuse.** The score is built around the zh-TW lines (`score.py` lowers it from
  0.2 s before a line to 0.1 s after). A translation that takes longer to say speaks into the
  half second in which the music comes back, so a refusal would stop most dubs of a lively
  score, and nothing in the dub can fix it: the remedies are a shorter translation, more room
  in the score, or `music.duck_db`, and the last two belong to the zh-TW cut. If the owner
  wants it to stop the dub, return `EXIT.lint` where `problems.length` is checked in
  `dubLocale`; the record is already written by then.
- The length rule runs when the track is mixed, after the lines are synthesized, where the
  existing "cannot carry the music bed" refusal already is. Clips are cached, so the run after
  the fix buys no speech again.
- `status` does not show the warning yet, and the worker (`automation/flow.mjs`) reads only the
  exit code: an automated dub with a loud score goes out with the warning unread. It is in the
  dub's `timeline.json` (`music_score.problems`, in body seconds, before any intro) for whoever
  wires it up. A stretch `checkScore` could not measure is a warning here too.
- A refused re-run leaves an earlier dub's record in place: with the same hashes `status` still
  calls it current. `mixHash` covers the track's bytes only when `music.sha256` is set, so set it.
- Not covered by the dub test: a longer or undecodable track (the shared `scoreLengthProblem`
  has both in `score.test.mjs`), a dub with channel branding or with an effects track beside the score.
- `tools/video/dubs/cli.mjs` is not bound by the duration review receipt, but
  `tools/video/dubs/dubs.test.mjs` is: the receipt carries the increment
  `Dub scored music check increment: 1 file (2026-12-16)`, by a separate reviewer agent.
- Done in the same pull request as `2026-12-16-assembler-accepts-a-pre-built-dynamic` (#2273),
  at the owner's word; the claim was forced over that task's own scope and two stale claims
  (`2026-10-16-bind-story-audits-and-narration-to`, `2026-11-04-send-check-audio-transcriptions-and-dub`).
