---
id: 2026-12-24-admin-scripts-tab-reads-finalized-episode
title: Admin scripts tab reads finalized episode scripts from Google Drive instead of the packaged bundle
status: done
priority: P1
area: api
owner: claude-cloud-blissful-noether
claimed_at: 2026-12-24T14:39:13Z
created_at: 2026-12-24T14:17:27Z
completed_at: 2026-12-24T15:35:45Z
branch: claude/blissful-noether-4pcrqc
depends_on: []
scope:
  - apps/api/app/video_scripts
  - apps/api/app/i18n.py
  - apps/api/app/main.py
  - apps/api/migrations/versions/0153_video_script_sync.py
  - apps/api/tests/test_video_scripts.py
  - apps/api/tests/test_migration_0153_video_script_sync.py
  - apps/web/app/api/video/scripts
  - apps/web/components/admin-video-scripts.tsx
  - apps/web/components/admin-video-scripts.test.tsx
  - apps/web/components/admin-video-reviews.tsx
  - apps/web/lib/video-scripts-copy.ts
  - apps/web/lib/video-scripts-messages
  - tools/video/script-admin
  - tools/video/automation/cli.mjs
  - tools/e2e-runtime-api.mjs
  - tools/check-i18n.mjs
  - apps/web/components/admin-video-dramas.test.tsx
  - apps/web/components/admin-video-reviews.test.tsx
  - apps/web/e2e/admin-video-shorts.spec.ts
  - apps/web/lib/video-scripts-copy.test.ts
  - docs/videos/long-form/review.json
  - docs/videos/long-form/review.md
---

# Admin scripts tab reads finalized episode scripts from Google Drive instead of the packaged bundle

## Why

Phase 2 of the admin plan (owner, 2026-12-24: "應該要連接更多我放雲端的資訊… 腳本與影片也都是").
Since Route B (2026-11-25) every finished script lives on Google Drive under
`AI/備份/AI劇/<系列>/<分類>/<代碼>/製作檔/<slug>/腳本定稿/`, but the scripts tab of `/admin/videos`
still read a bundle packaged in the image (`apps/api/app/video_dramas/data`), frozen on
2026-11-25: five old dramas, and none of the 奇聞檔案局 or 原來如此事務所 episodes the owner makes now.

## Definition of done

- [x] The scripts tab (now 「腳本」) lists the episode folders on Drive by series and category:
      for each, which parts are there (final script, review, dubs, thumbnails, clips, stills,
      import package), a link that opens its Drive folder, and the state of the video of the same
      slug on the site (not imported, in production, scheduled, on YouTube, dropped) with a button
      to it.
- [x] The Markdown under `腳本定稿/` and `review/` can be read on the page, each with a link to
      the file on Drive.
- [x] The tab says when Drive was last read and offers "read Drive again", like the pools tab.
- [x] The packaged bundle stays on the tab, folded, until the prune ticket removes it.
- [ ] On production: the worker's first round fills the tab (needs a deploy; see Notes).

## Steps

- [x] Worker: `tools/video/script-admin/sync.mjs`, run after the backup and the pool sync
      (`scriptSyncAfterBackup` in `tools/video/automation/cli.mjs`): one
      `rclone lsjson -R --fast-list` a series, filtered to `/*/*/製作檔/*/**`, read a line at a time;
      an episode is sent when the fingerprint of its files changes, with its texts
      (`rclone copy --files-from-raw`), 40 a round.
- [x] API: `apps/api/app/video_scripts` (tables `video_script_episodes`, `video_script_sync`;
      migration `0153_video_script_sync`), the BFF route `apps/web/app/api/video/scripts/sync`.
- [x] Web: `admin-video-scripts.tsx`, copy in five locales (`lib/video-scripts-messages`).
- [x] Tests: worker (fakes, and a real rclone on a local folder), API routes and schemas, the
      service against PostgreSQL, the migration, the component, and an e2e case on both projects.

## How to verify

```bash
node --test tools/video/script-admin/sync.test.mjs
cd apps/api && RUN_INTEGRATION_TESTS=1 uv run pytest tests/test_video_scripts.py tests/test_migration_0153_video_script_sync.py
cd apps/web && npx vitest run components/admin-video-scripts.test.tsx lib/video-scripts-copy.test.ts
cd apps/web && npm run build && PLAYWRIGHT_SERVE_BUILD=true npx playwright test e2e/admin-video-shorts.spec.ts
# On the host, after a deploy:
node tools/video/script-admin/sync.mjs --dry-run
```

## Notes

- Claimed with `--force`: the tool named `2026-11-02-youtube-reporting-api` (status `review` since
  2026-11-02) for `apps/api/app/main.py`. Its migration 0145 and its code are on main and its
  branch is gone from the remote; this work adds one router line there. Not touched otherwise.
- Not run against the real Drive from this session: the cloud container has no `videobackup`
  rclone remote. The listing and the copy were run with a real rclone against a local folder of
  the same layout (the last test in `sync.test.mjs`), and the folder layout was read from Drive
  through the Drive connector (an episode of 2026-12-24: `腳本定稿/` with `script.md`, `brief.md`,
  `claims.md`, `video.json`, `metadata.json`, `captions/`; `review/`; `audio_raw/`; `SHA256SUMS`).
  The first production round is the real proof; watch the worker's `script sync:` lines.
- What only Drive can answer and the first round will show: how long `lsjson -R --fast-list`
  takes on each series (the filters prune nothing with `--fast-list`; it is still a handful of
  API calls), and whether `Shorts` exists under `AI劇` (a missing folder is reported as "not on
  Drive yet", not as a failure).
- The API keeps the worker's rule: it never reads Drive, and holds no Google credential.
- An episode's row is keyed by its Drive folder path; the site's video is matched by slug (the
  folder's name). An episode never imported shows "not imported to the site".
- `apps/web/components/admin-video-reviews.test.tsx` is bound by the long-form duration receipt;
  the label change (劇本 → 腳本) was rebound by an independent reviewer
  (`docs/videos/long-form/review.md`, "Scripts tab label increment").
- Left open on purpose: `2026-10-19-show-each-video-s-drive-backup` (the backup chip on each
  video) and the dashboard's 雲端 card, which is in
  `2026-12-24-admin-drive-page-backup-state-rules`.
- `tools/check-i18n.mjs` refuses new Chinese literals in `apps/web/{app,components,lib}`, so the
  BFF route answers its three problems in English (the worker prints them) and the API, not the
  page, says which named parts a folder holds (`has`).
- In a round that ends in an error the script sync still runs and reports, but prints nothing:
  a line between an owner-policy reason and the exit is what `host-verify.sh` reads as an error
  (the branch mirror is kept out of that path for the same reason). The pool sync prints there
  already; that is `2026-12-24-host-verify-reads-a-pool-sync`.
