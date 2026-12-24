---
id: 2026-12-24-admin-drive-page-backup-state-rules
title: Admin Drive page: backup state, rules, index sheets and workspace in one place
status: done
priority: P2
area: web
owner: claude-cloud-blissful-noether
claimed_at: 2026-12-24T15:48:53Z
created_at: 2026-12-24T14:17:28Z
completed_at: 2026-12-24T16:32:46Z
branch: claude/blissful-noether-4pcrqc
depends_on: []
scope:
  - apps/web/app/[locale]/admin/drive
  - apps/web/app/api/video/drive
  - apps/web/app/api/video/scripts/forward.ts
  - apps/web/components/admin-drive-panel.tsx
  - apps/web/components/admin-drive-panel.test.tsx
  - apps/web/components/admin-drive-summary.tsx
  - apps/web/components/admin-dashboard.tsx
  - apps/web/components/admin-dashboard.test.tsx
  - apps/web/components/admin-video-settings.tsx
  - apps/web/components/admin-video-settings.test.tsx
  - apps/web/components/admin-nav.tsx
  - apps/web/lib/admin-operations.ts
  - apps/web/lib/admin-drive-copy.ts
  - apps/web/lib/admin-drive-copy.test.ts
  - apps/web/lib/admin-drive-messages
  - apps/web/messages
  - apps/web/e2e/admin-drive.spec.ts
  - apps/web/e2e/admin-operations.spec.ts
  - apps/web/e2e/admin-operations-full-stack.spec.ts
  - apps/api/app/drive_overview
  - apps/api/app/main.py
  - apps/api/app/admin/operations_service.py
  - apps/api/migrations/versions/0154_drive_overview.py
  - apps/api/tests/test_drive_overview.py
  - apps/api/tests/test_migration_0154_drive_overview.py
  - apps/api/tests/test_admin_operations.py
  - apps/api/tests/test_analytics_integration.py
  - tools/video/drive-admin
  - tools/video/automation/cli.mjs
  - tools/video/script-admin/sync.test.mjs
  - tools/e2e-runtime-api.mjs
  - docs/videos/BACKUP.md
  - docs/videos/long-form/review.json
  - docs/videos/long-form/review.md
---

# Admin Drive page: backup state, rules, index sheets and workspace in one place

## Why

Phase 3 of the admin plan (owner, 2026-12-24: backups, scripts and videos all live on Google
Drive now, and the admin should show more of it). Today the only Drive information in the admin is
the backup card buried at the bottom of the videos settings tab and the pools' sync line; the
dashboard's "backup" pill is the PostgreSQL agent. What is on Drive but not only about one video
needs one place.

## Definition of done

- [x] A 雲端硬碟 page in the system group (registered in the four places
      `.agents/skills/backend-conventions/references/admin-pages.md` lists), with tabs:
  - 備份: the videos' backup card, moved from the settings tab (a link stays there), and the
    time and size of the newest nightly database dump under `主機/資料庫/nightly/`.
  - 規則: the files under `AI劇/_規則/` with their last change, the latest entries of
    `_規則/CHANGELOG.md`, read-only, each linking to Drive.
  - 總表: links to the sheets in `AI/備份/_總表` (listed by the worker, not hard-coded: the folder
    holds more than the five the plan named).
  - 工作區: not in this change, see Notes.
- [x] The dashboard has a 雲端 card: videos not fully backed up, Drive space left, last read, and
      the nightly database dump.

## Steps

- [x] Owner decision recorded here: a page of its own. Asked "要接著做第三階段的「雲端硬碟」獨立頁面，
      還是先開 PR 部署前兩階段？", the owner answered "開始第三階段" (2026-12-24).
- [x] Worker reports for rules and the database dumps; API views; the page.
- [ ] 工作區 last: it needs the `aiworkspace` remote on the host. Moved to
      `2026-12-24-admin-drive-page-the-workspaces-tab`.

## How to verify

```bash
cd apps/api && uv run ruff check . && uv run mypy app && uv run mypy tests
cd apps/api && RUN_INTEGRATION_TESTS=1 uv run pytest tests/test_drive_overview.py tests/test_migration_0154_drive_overview.py tests/test_admin_operations.py
node --test tools/video/drive-admin/sync.test.mjs tools/video/script-admin/sync.test.mjs tools/video/automation/automation.test.mjs
cd apps/web && npx vitest run components/admin-drive-panel.test.tsx components/admin-dashboard.test.tsx components/admin-video-settings.test.tsx lib/admin-drive-copy.test.ts lib/admin-navigation-e2e-fixture.test.ts
cd apps/web && PLAYWRIGHT_SERVE_BUILD=true npx playwright test e2e/admin-drive.spec.ts e2e/admin-operations.spec.ts --trace off
```

On the host after a deploy: the worker's next round prints `drive overview: …`, and
`/zh-TW/admin/drive` shows the rule files, the sheets and last night's dump. By hand:
`node tools/video/drive-admin/sync.mjs --dry-run`.

## Notes

- How it is built: `apps/api/app/drive_overview/README.md`. The API never reads Drive; the video
  worker reads it after its backup and the scripts listing (`tools/video/drive-admin/sync.mjs`,
  once an hour, `VIDEO_DRIVE_OVERVIEW_MINUTES`) and reports through
  `apps/web/app/api/video/drive/sync`. One row, migration `0154_drive_overview`.
- Not verified against the real Drive: this session has no `videobackup` remote. The tool's test
  runs real rclone against a local alias remote; the first proof on Drive is the host worker's
  first round after the deploy. If `rclone lsjson` on `AI/備份/_總表` or
  `主機/資料庫/nightly` answers differently there, the page names the section it could not read
  and keeps the rest.
- 工作區 was left out and filed as `2026-12-24-admin-drive-page-the-workspaces-tab`: it is
  blocked on `2026-12-11-aiworkspace-remote-on-vps-and-cloud` (the owner's Google sign-in), and the
  video worker's rclone remote is confined to `AI/備份` and must stay so.
- The videos settings tab keeps a link to `/admin/drive#video-backup-settings`; the card's own
  anchor and its test are unchanged. `docs/videos/BACKUP.md` names the new place.
- `apps/web/messages/*/admin.json` are bound by the long-form duration receipt; the
  `navigation.drive` label was rebound by an independent reviewer
  (`docs/videos/long-form/review.md`, "Drive navigation label increment").
- The fixture API (`tools/e2e-runtime-api.mjs`) does not serve everything the videos settings tab
  reads (`video-youtube/vps/settings`, `video-ads`, `video-automation/prompts` answer 404), so the
  link left on that tab is covered in vitest, not in Playwright.
- CI on the pull request failed once in `api-tests (2/2)`: `test_drive_overview.py` was the first
  test after `tests/test_analytics_integration.py` to use the shared engine on a new event loop,
  and that file's last test left its connections in the pool ("attached to a different loop").
  Its first two tests already dispose the engine; the third now does too.
- Sheet and folder ids: Drive `AI/備份/AI劇/_START-HERE.md`; `AI/備份/_總表` is folder
  `1xsy4km1iWv-p1S_z8ASePgldY4rbg0iM`.
