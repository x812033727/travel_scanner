---
id: 2026-12-16-a-music-bed-with-fade-in
title: A music bed with fade_in_ms 0 still fades in for a second
status: open
priority: P2
area: tools
owner:
claimed_at:
created_at: 2026-12-16T01:23:21Z
completed_at:
branch:
depends_on: []
scope:
  - tools/video/assemble/drama.test.mjs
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

- [ ] A bed with `fade_in_ms: 0` or `fade_out_ms: 0` starts or ends at full level, and a test
      measures it.
- [ ] Scripts with a non-zero fade build the same ffmpeg arguments as today.
- [ ] The owner knows which published episodes set a fade to 0 (`mixHash` does not change, so
      nothing rebuilds on its own).

## Steps

- [ ] Omit the `afade` when its length is 0, as `scoreFilter` already does.
- [ ] Look for `"fade_in_ms": 0` / `"fade_out_ms": 0` in the episode scripts on Drive.

## How to verify

`node --test tools/video/assemble/drama.test.mjs tools/video/assemble/score.test.mjs`

## Notes

`loudnorm`-style surprises of the same family are written up in the notes of
`2026-12-16-assembler-accepts-a-pre-built-dynamic`.
