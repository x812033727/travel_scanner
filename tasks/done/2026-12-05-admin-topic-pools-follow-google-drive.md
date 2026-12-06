---
id: 2026-12-05-admin-topic-pools-follow-google-drive
title: Admin topic pools follow Google Drive
status: done
priority: P2
area: api
owner: claude-opus-5-5
claimed_at: 2026-12-05T17:31:10Z
created_at: 2026-12-05T16:38:11Z
completed_at: 2026-12-06T06:57:36Z
branch: claude/backend-pool-sync-plan-535036
depends_on: []
scope:
  - apps/api/app/video_pools
  - apps/api/migrations/versions/0151_video_pool_sync.py
  - apps/api/tests/test_video_pools.py
  - apps/api/tests/test_video_pool_sync.py
  - apps/api/tests/test_migration_0151_video_pool_sync.py
  - tools/video/pool-admin
  - tools/video/automation/cli.mjs
  - apps/web/app/api/video/pools
  - apps/web/components/admin-video-pools.tsx
  - apps/web/components/admin-video-pools.test.tsx
  - apps/web/lib/video-pools-copy.ts
  - apps/web/lib/video-pools-messages
---

# Admin topic pools follow Google Drive

## Why

The owner expected `/admin/videos?tab=pools` to show Google Drive. It showed the bundle packaged in
the API image (`apps/api/app/video_pools/data/pools.json`), built from the repo pools that froze at
2026-11-24 when Route B moved the pools to Drive. On 2026-12-06 Drive held 奇聞 3,178 selected
topics (`2026-12-03-curio-3178`) and 原來如此 10,583, while the admin showed 2,110 and 8,855.

## Definition of done

- [x] The admin serves the newest bundle the worker read from Drive, falling back to the image's.
- [x] The pools tab says where its data came from, when Drive was last read, the last error, and
      has a 「立即從雲端同步」 button (`content.manage`).
- [x] The worker reads Drive every round without anyone running anything (after each backup).
- [x] After deploy, the admin shows 3,178 / 10,583 (or newer) within about 10 minutes.

## Steps

- [x] `video_pool_sync` table (migration 0151), `admin_sync.py`, routes on the pools router.
- [x] Worker script `tools/video/pool-admin/sync.mjs` (rclone read-only, one series a request).
- [x] Web routes `apps/web/app/api/video/pools/sync` (video tool token only).
- [x] Sync row and button in `admin-video-pools.tsx`, copy in five locales.
- [x] Call `syncRound` from `backupAfterRound` in `tools/video/automation/cli.mjs`
      (`poolSyncAfterBackup`: only where `VIDEO_BACKUP_RCLONE_CONFIG` is set; skipped on STOP).
- [x] Deploy, then check the pools tab.

## How to verify

```sh
cd apps/api && uv run pytest tests/test_video_pools.py tests/test_video_pool_sync.py tests/test_migration_0151_video_pool_sync.py
node --test tools/video/pool-admin/sync.test.mjs
cd apps/web && npx vitest run components/admin-video-pools.test.tsx
# on the host, by hand, before the hook lands:
docker compose exec video-worker node tools/video/pool-admin/sync.mjs --dry-run
```

## Notes

- 2026-12-06 done: #2255 merged (db4f03ef9) and deployed in 28e6d1e34 (migration 0151 applied). The video worker first crash-looped on an unreadable rclone.conf (fixed by `chmod 640` with the owner's OK, and #2256 so it cannot stop the worker again). Its first round sent curio `2026-12-05-curio-3208` (3,208 selected) and so-thats-why `2026-11-26-pool-9071` (10,583 selected), checked against the Drive files. Review fixes before merge: bundles parsed off the event loop, merged-bundle size cap, first-row race, a "sync now" made during a round kept for the next one.

- Drive layout (2026-12-06): `AI劇/奇聞檔案局/_共用/製作檔/題庫-奇聞檔案局-latest/admin-bundle/pools.json`
  and `AI劇/原來如此事務所/_共用/製作檔/題庫-原來如此事務所-latest/pools.json`. Each file holds both
  series, but only its own series is current; the sync takes each series from its own file.
- Both series together gzip to 3.75 MB (5.0 MB base64), right at the API's 5 MiB body limit, so
  each series goes in its own request (about 2 MB gzip each).
- The merged real Drive data validates against `PoolBundle` (checked locally 2026-12-06).
- `tests/test_video_pools.py`'s two `packaged_*` tests fail on Windows without `PYTHONUTF8=1`
  (they read files without `encoding=`); this predates the change.
- The claim on `tools/video/automation` held by `2026-10-29-daily-brief-on-the-host-worker` was
  stale (its PR #1918 merged on 2026-10-29); claimed with `--force` on the owner's OK, 2026-12-06.
