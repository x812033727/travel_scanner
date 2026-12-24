---
id: 2026-12-24-admin-drive-page-backup-state-rules
title: Admin Drive page: backup state, rules, index sheets and workspace in one place
status: open
priority: P2
area: web
owner:
claimed_at:
created_at: 2026-12-24T14:17:28Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/app/[locale]/admin/drive
  - apps/web/components/admin-drive-panel.tsx
  - apps/api/app/video_backup/admin_api.py
  - apps/api/app/admin/operations_service.py
  - apps/web/lib/admin-operations.ts
  - apps/web/components/admin-nav.tsx
---

# Admin Drive page: backup state, rules, index sheets and workspace in one place

## Why

Phase 3 of the admin plan (owner, 2026-12-24: backups, scripts and videos all live on Google
Drive now, and the admin should show more of it). Today the only Drive information in the admin is
the backup card buried at the bottom of the videos settings tab and the pools' sync line; the
dashboard's "backup" pill is the PostgreSQL agent. What is on Drive but not only about one video
needs one place.

## Definition of done

- [ ] A 雲端硬碟 page in the system group (registered in the four places
      `.agents/skills/backend-conventions/references/admin-pages.md` lists), with tabs:
  - 備份狀態: the videos' backup card, moved from the settings tab (a link stays there), and the
    time and size of the newest nightly database dump under `主機/資料庫/nightly/`.
  - 規則: the files under `AI劇/_規則/` with their last change, the latest entries of
    `_規則/CHANGELOG.md`, read-only, each linking to Drive.
  - 總表: links to the five sheets in `AI/備份/_總表` (全部, 奇聞檔案局, Shorts, travel, 其他).
  - 工作區: the tasks in `AI/工作區/_索引.md` (who holds each, last heartbeat, last note).
- [ ] The dashboard has a 雲端 card: videos not fully backed up, Drive space left, last read.

## Steps

- [ ] Owner decision recorded here: a page of its own (recommended) or more tabs on the videos page.
- [ ] Worker reports for rules and the database dumps; API views; the page.
- [ ] 工作區 last: it needs the `aiworkspace` remote on the host.

## How to verify

Commands land with the implementation.

## Notes

- 工作區 is blocked on `2026-12-11-aiworkspace-remote-on-vps-and-cloud` (the owner's Google
  sign-in); the video worker's rclone remote is confined to `AI/備份` and must stay so. Ship the
  other three tabs without waiting.
- Sheet and folder ids: Drive `AI/備份/AI劇/_START-HERE.md`; `AI/備份/_總表` is folder
  `1xsy4km1iWv-p1S_z8ASePgldY4rbg0iM`.
