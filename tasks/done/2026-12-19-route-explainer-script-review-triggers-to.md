---
id: 2026-12-19-route-explainer-script-review-triggers-to
title: Route explainer script review triggers to Drive SCRIPT-REVIEW-RULES.md
status: done
priority: P2
area: meta
owner: gemini-antigravity
claimed_at: 2026-12-19T10:57:12Z
created_at: 2026-12-19T10:56:58Z
completed_at: 2026-12-19T11:10:26Z
branch: gemini/explainer-script-review-trigger
depends_on: []
scope:
  - AGENTS.md
  - CLAUDE.md
  - GEMINI.md
  - .agents/skills/curio-episode/SKILL.md
  - .claude/skills/curio-episode/SKILL.md
  - .agents/skills/animation-preproduction/SKILL.md
  - .claude/skills/animation-preproduction/SKILL.md
---

# Route explainer script review triggers to Drive SCRIPT-REVIEW-RULES.md

## Why

When the owner asks a new session to review an explainer script (「審腳本（奇聞／原來如此）」 or 「審稿（奇聞／原來如此）」), `animation-preproduction` previously matched generic 「審劇本／審稿」 triggers while `curio-episode` did not declare script-review trigger phrases or point to a single consolidated Drive script-review specification. As a result, new sessions could route explainer reviews into AI-drama storyboard review or miss the 2026-12-19 CH1 script rules on Google Drive.

## Definition of done

- [x] Google Drive SSOT contains `_規則/解說系列共用/SCRIPT-REVIEW-RULES.md` and `_START-HERE.md` indexes it with explicit explainer vs AI-drama trigger routing.
- [x] `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` (byte-identical) and both copies of `curio-episode` / `animation-preproduction` `SKILL.md` (byte-identical) route 「審腳本（奇聞／原來如此）」 / 「審稿（奇聞／原來如此）」 to `curio-episode` + `npm run vdrive -- pull-rules explainer` + `_規則/解說系列共用/SCRIPT-REVIEW-RULES.md`, while reserving `animation-preproduction` for AI dramas / Shorts.
- [x] `npm run test:tools` and `npm run check:tasks` pass.

## Steps

- [x] Publish `_規則/解說系列共用/SCRIPT-REVIEW-RULES.md` via `npm run vdrive -- push-rule` and update Drive `_START-HERE.md`.
- [x] Update `AGENTS.md` (mirrored to `CLAUDE.md`, `GEMINI.md`) and `.agents/skills/{curio-episode,animation-preproduction}/SKILL.md` (mirrored to `.claude/skills/`).
- [x] Run `npm run test:tools` and `npm run check:tasks`.

## How to verify

```bash
npm run vdrive -- pull-rules explainer
npm run test:tools
npm run check:tasks
```

## Notes

- Claimed with `--force` because all four overlapping tickets (`2026-10-14`, `2026-10-18`, `2026-10-30`, `2026-12-06`) had expired claims (>13 days old) and no open PRs touching `AGENTS.md`.
- Google Drive SSOT updates pushed prior to this repo commit:
  - `_規則/解說系列共用/SCRIPT-REVIEW-RULES.md` (`sha256:4c0e3c1e9a9f`)
  - `_START-HERE.md` (`1Ft5RT2RrJbGjcwqT1tqrz2qEJW_S6rNH`, `sha256:d103a7d91626`)
