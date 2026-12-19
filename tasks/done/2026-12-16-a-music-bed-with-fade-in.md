---
id: 2026-12-16-a-music-bed-with-fade-in
title: A music bed with fade_in_ms 0 still fades in for a second
status: done
priority: P2
area: tools
owner: claude-cloud-adoring-newton
claimed_at: 2026-12-16T01:29:53Z
created_at: 2026-12-16T01:23:21Z
completed_at: 2026-12-16T02:17:34Z
branch: claude/adoring-newton-xoivbu
depends_on: []
scope:
  - tools/video/assemble/score.test.mjs
  - docs/videos/DRAMA.md
---

# A music bed with fade_in_ms 0 still fades in for a second

## Why

`bedFilter` in `tools/video/assemble/drama.mjs` always writes
`afade=t=in:st=0:d=<fade_in_ms / 1000>` and the matching fade out. A script that asks for no
fade (`"fade_in_ms": 0`) gets `d=0`, and ffmpeg 6.1.1 reads a zero duration as "not set" and
falls back to its default of 44100 samples: the bed still fades in for about a second. Measured
while building scored tracks (`2026-12-16-assembler-accepts-a-pre-built-dynamic`), which leave
the filter out instead. The bed was left alone there because changing it changes the audio of
every existing episode that set a fade to 0.

## Definition of done

- [x] A bed with `fade_in_ms: 0` or `fade_out_ms: 0` starts or ends at full level, and a test
      measures it (`score.test.mjs`, "ffmpeg: a bed with fade_in_ms 0 starts at full level").
- [x] Scripts with a non-zero fade build the same ffmpeg arguments as before (the pinned graph
      string in `score.test.mjs` and `drama.test.mjs` is unchanged).
- [ ] The owner knows which published episodes set a fade to 0. Not looked up: this session has
      no Drive backend for the episode scripts. `mixHash` does not change, so nothing rebuilds on
      its own; such an episode gets the corrected opening the next time it is assembled.

## Steps

- [x] `bedFilter` leaves the `afade` out when its length is 0, as `scoreFilter` already did.
- [ ] Look for `"fade_in_ms": 0` / `"fade_out_ms": 0` in the episode scripts on Drive.

## How to verify

`node --test tools/video/assemble/score.test.mjs tools/video/assemble/drama.test.mjs`

## Notes

- Measured before the fix: with `afade=t=in:st=0:d=0.000` the bed's first 0.4 s is 12 dB under
  its level ten seconds in; without the filter, 0.00 dB. The new test fails on the old graph.
- Only the fade in was audible. `afade=t=out:st=<end>:d=0` starts its default second at the last
  sample, so it never did anything; it is left out as well.
- `mixHash` is the same before and after, so a cut assembled earlier and a dub made now can open
  differently until `assemble` is run again; `docs/videos/DRAMA.md` says so.
- The two unticked items are the same thing: finding the episodes that wrote a 0. A Drive search
  for `video.json` files mentioning the fade fields returned nothing, which proves nothing (the
  search does not index those files' contents reliably); it needs `vdrive` or the PC's `G:\`.
- The repository's own fixtures and the default (1.5 s in, 3 s out) are untouched, so the only
  cuts that change are those whose script wrote a 0.
- Done in the same pull request as `2026-12-16-assembler-accepts-a-pre-built-dynamic` (#2273),
  at the owner's word; the claim was forced over that task's own scope.
