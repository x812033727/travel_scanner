---
id: 2026-12-24-admin-drive-page-the-workspaces-tab
title: Admin Drive page: the workspaces tab (AI/工作區 tasks, holder, heartbeat, last note)
status: open
priority: P3
area: web
owner:
claimed_at:
created_at: 2026-12-24T16:13:35Z
completed_at:
branch:
depends_on:
  - 2026-12-11-aiworkspace-remote-on-vps-and-cloud
scope:
  - apps/web/components/admin-drive-workspaces.tsx
  - apps/api/app/drive_overview/workspaces.py
  - tools/workspace-admin
---

# Admin Drive page: the workspaces tab (AI/工作區 tasks, holder, heartbeat, last note)

## Why

Phase 3 of the admin plan shipped `/admin/drive` with three tabs (backups, rules, index sheets;
`tasks/done/2026-12-24-admin-drive-page-backup-state-rules.md`). The fourth, the per-task
workspaces under `AI/工作區`, was left out: the host's video worker reads Drive through the
`videobackup` rclone remote, which is confined to `AI/備份` and must stay so, and nothing on the
host can read `AI/工作區` until the owner connects the `aiworkspace` remote
(`2026-12-11-aiworkspace-remote-on-vps-and-cloud`).

## Definition of done

- [ ] `/admin/drive` has a 工作區 tab listing each task in `AI/工作區` (`_索引.md` / every
      `持有.json`): id, title, who holds it and in which environment, the last heartbeat, the last
      line of `進度.md`, with tasks whose heartbeat is older than a day marked; read only.
- [ ] The dashboard's Drive card says how many workspaces are held and how many are stale.

## Steps

- [ ] Decide what reads `AI/工作區` on the host. Not the video worker: its remote stays confined
      to `AI/備份`, and the `aiworkspace` remote stays out of `/etc/travel-scanner/rclone-videos/`.
      A separate timer that runs `npm run ws -- list` (or `tools/workspace-sync.mjs` as a library)
      and reports with a video tool token is the likely shape.
- [ ] A report route beside `POST /api/v1/admin/drive/sync/worker` (its own section, so a host
      without the remote leaves the other tabs alone), a column or table for the reading, the view.
- [ ] The tab in `apps/web/components/admin-drive-panel.tsx` (add it to that file's `TABS`), copy
      in `apps/web/lib/admin-drive-messages/*.json`, fixtures in `tools/e2e-runtime-api.mjs`,
      a case in `apps/web/e2e/admin-drive.spec.ts`.

## How to verify

```bash
cd apps/api && RUN_INTEGRATION_TESTS=1 uv run pytest tests/test_drive_overview.py
cd apps/web && npx vitest run components/admin-drive-panel.test.tsx
```

On the host after a deploy: the tab lists the same tasks as `npm run ws -- list` on the owner's PC.

## Notes

- Never put a task's `檔案/` contents or `code/` on the page: ids, holders, times and the one-line
  notes only.
- The scope above names new files; widen it to the shared ones (`admin-drive-panel.tsx`,
  `drive_overview/`, the fixtures) when claiming, after checking nobody else holds them.
