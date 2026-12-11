---
id: 2026-12-11-aiworkspace-remote-on-vps-and-cloud
title: Owner connects the VPS and cloud sessions to AI/工作區 (aiworkspace rclone remote)
status: open
priority: P2
area: ops
owner:
claimed_at:
created_at: 2026-12-11T04:14:22Z
completed_at:
branch:
depends_on:
  - 2026-12-11-drive-task-workspaces
scope:
  - .agents/skills/workspace-handoff/references/setup.md
---

# Owner connects the VPS and cloud sessions to AI/工作區 (aiworkspace rclone remote)

## Why

`npm run ws` (PR #2268) reaches `AI/工作區` through the Drive mount on the owner's PC only. The VPS
and cloud sessions need the `aiworkspace` rclone remote, which needs the owner's Google sign-in, so
no agent can do it.

## Definition of done

- [ ] On the VPS, `npm run ws -- status` shows `driveTarget: aiworkspace:` and `env: VPS`, and `ws list` matches the PC.
- [ ] In a new cloud session, `npm run ws -- status` shows `env: 雲端` and `ws list` works.

## Steps

- [ ] Owner: authorize once on the PC (`references/setup.md` step 1).
- [ ] Owner: put the config on the VPS (step 2).
- [ ] Owner: add the six `RCLONE_CONFIG_AIWORKSPACE_*` variables and the rclone install line to the cloud environment (step 3).

## How to verify

`.agents/skills/workspace-handoff/references/setup.md` has the exact commands and checks.

## Notes

The AI/工作區 folder ID is `1lCZqBg6JLKGM8y42-kt8uAl9cq4FrzqO`. Keep this remote out of
`/etc/travel-scanner/rclone-videos/`, which is mounted into the video worker.
