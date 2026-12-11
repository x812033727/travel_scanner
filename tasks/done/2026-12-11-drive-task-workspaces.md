---
id: 2026-12-11-drive-task-workspaces
title: Per-task Drive workspaces under AI/工作區 that any environment or AI can take over
status: done
priority: P1
area: tools
owner: claude-opus-5-5
claimed_at: 2026-12-11T03:54:08Z
created_at: 2026-12-11T03:53:49Z
completed_at: 2026-12-11T04:14:26Z
branch: claude/cloud-drive-workspace-plan-044586
depends_on: []
scope:
  - tools/workspace-sync.mjs
  - tools/workspace-sync.test.mjs
  - CLAUDE.md
  - AGENTS.md
  - GEMINI.md
  - .agents/skills/workspace-handoff
  - .claude/skills/workspace-handoff
  - ops/video/rclone-videos.conf.example
---

# Per-task Drive workspaces under AI/工作區 that any environment or AI can take over

## Why

The owner wants every piece of unfinished work (code, videos, articles, research) to live in its own
folder under `我的雲端硬碟\AI\工作區`, so the PC, the VPS, cloud sessions and Claude, Codex or Gemini
in any conversation can take it over when quota runs out or the machine changes. `npm run ws` only
packed git work in progress, had no record of who holds a task or where it stopped, and its rclone
default `videobackup:工作區` is really `AI/備份/工作區` (that remote is confined to `AI/備份`).

## Definition of done

- [x] `ws start/save/take/release/list/done` keep 任務.md, 進度.md, 持有.json, code/ and 檔案/ per task.
- [x] Take verifies every file against 檔案清單.json and refuses a fresh hold held by someone else.
- [x] Rclone default is a dedicated `aiworkspace:` remote rooted at `AI/工作區`.
- [x] AGENTS.md / CLAUDE.md / GEMINI.md and the `workspace-handoff` skill tell every agent to use it.
- [x] Setup steps for the VPS and cloud written (`references/setup.md`); doing them is 2026-12-11-aiworkspace-remote-on-vps-and-cloud.

## Steps

- [x] Extend `tools/workspace-sync.mjs` and its tests (local mount and fake rclone).
- [x] Create `AI/工作區` with `_START-HERE.md` on the owner's Drive; real start → release → take run.
- [x] Rules files, skill, rclone example.
- [x] VPS / cloud remote: moved to 2026-12-11-aiworkspace-remote-on-vps-and-cloud (owner holds the token).

## How to verify

`node --test tools/workspace-sync.test.mjs`; on the PC `npm run ws -- start demo --no-code --files <dir>`,
`release`, then `WORKSPACE_LOCAL_ROOT=<other> WORKSPACE_AGENT=codex WORKSPACE_ENV=VPS npm run ws -- take demo`
reports the same file count and 0 mismatches. On the VPS after the remote exists: `npm run ws -- list`.

## Notes

- Node 24 on Windows: `fs.cpSync` from a folder with a Chinese name kills the process (exit 127, no
  exception) and `fs.rmSync` silently deletes nothing under a Chinese path. The tool uses its own
  `copyTree` / `removeTree`. Other tools that copy or delete Chinese-named folders likely have the
  same latent bug (see 2026-10-16-fix-windows-unicode-path-crash-in).
- `持有.json` is advisory: Drive has no atomic lock. A heartbeat older than 3 hours is free to take.
