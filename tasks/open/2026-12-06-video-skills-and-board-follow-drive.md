---
id: 2026-12-06-video-skills-and-board-follow-drive
title: Video skills and board follow Drive (pools sync, rules, retired worker presets)
status: in-progress
priority: P2
area: tools
owner: claude-opus-5-5
claimed_at: 2026-12-06T06:56:13Z
created_at: 2026-12-06T06:38:35Z
completed_at:
branch: claude/skills-docs-drive-cleanup
depends_on: []
scope:
  - .agents/skills/curio-episode/SKILL.md
  - .claude/skills/curio-episode/SKILL.md
  - .agents/skills/brand-story/SKILL.md
  - .claude/skills/brand-story/SKILL.md
  - .agents/skills/youtube-video/references/drama.md
  - .agents/skills/youtube-video/references/daily-brief.md
  - .agents/skills/animation-preproduction/references/script-to-storyboard.md
  - tasks/open/2026-11-01-sothatswhy-production-rules-sync.md
  - tasks/open/2026-11-04-curio-pool-followups.md
  - tasks/open/2026-11-17-curio-pool-leftovers-after-the-demand.md
  - tasks/open/2026-10-10-curio-topic-bank-checks.md
  - tasks/open/2026-11-25-curio-first-flow-pilot.md
  - tasks/open/2026-12-05-admin-topic-pools-follow-google-drive.md
  - tasks/open/2026-12-05-rules-and-lessons-drive-only.md
  - tasks/open/2026-12-05-retire-worker-explainer-presets.md
---

# Video skills and board follow Drive (pools sync, rules, retired worker presets)

## Why

Ticket 4 of the 2026-12-05 plan (owner: "後台題目池要跟雲端", rules and lessons only on Drive,
奇聞／原來如此 made in sessions and imported). Tickets 1–3 shipped and were deployed 2026-12-06
(#2253, #2254, #2255, hotfix #2256), but the skills and the board still told the next model the
old way: lessons under `docs/videos/lessons/`, pools under `docs/videos/*/pool`, 原來如此 started
from the admin's drama request form, and import without `--drive-path`.

## Definition of done

- [ ] curio-episode says how the admin pools update (Drive bundle → video worker → admin, and the
      "立即從雲端同步" button), how to pull and push the pronunciation lexicon, and that import takes
      `--drive-path` so the host backup does not copy the episode again.
- [ ] Skill lines that sent readers to stubbed rule or lesson files point at the Drive `_規則/` files.
- [ ] The three plan tickets are archived; tickets whose work moved to Drive say so.
- [ ] `npm run test:tools` (skill mirror parity) and `npm run check:tasks` pass.

## Notes

- 2026-12-06 deploy 28e6d1e34: the first worker round sent curio `2026-12-05-curio-3208` (3,208
  selected) and so-thats-why `2026-11-26-pool-9071` (10,583 selected), matching the Drive files.
- The host's `/etc/travel-scanner/rclone-videos/rclone.conf` was found `root 600` at 04:42 that
  day (cause unknown) and set to `640` with the owner's OK; the worker runs as uid 1001.
