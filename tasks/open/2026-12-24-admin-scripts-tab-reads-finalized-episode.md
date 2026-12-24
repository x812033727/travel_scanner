---
id: 2026-12-24-admin-scripts-tab-reads-finalized-episode
title: Admin scripts tab reads finalized episode scripts from Google Drive instead of the packaged bundle
status: open
priority: P1
area: api
owner:
claimed_at:
created_at: 2026-12-24T14:17:27Z
completed_at:
branch:
depends_on: []
scope:
  - apps/api/app/video_scripts
  - apps/api/app/main.py
  - apps/api/app/models.py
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
---

# Admin scripts tab reads finalized episode scripts from Google Drive instead of the packaged bundle

## Why

Phase 2 of the admin plan (owner, 2026-12-24: "應該要連接更多我放雲端的資訊… 腳本與影片也都是").
Since Route B (2026-11-25) every finalized script lives on Google Drive under
`AI/備份/AI劇/<系列>/<分類>/<代碼>/製作檔/<slug>/腳本定稿/`, but the 劇本 tab of `/admin/videos`
still reads a bundle packaged in the image (`apps/api/app/video_dramas/data`), frozen on
2026-11-25: five old dramas, and none of the 奇聞檔案局 or 原來如此事務所 episodes the owner makes now.

## Definition of done

- [ ] The 劇本 tab lists episodes from Drive, by series and category: for each, whether the
      finalized script, the review notes, the final cut, the dubs and the thumbnails are there,
      a link that opens its Drive folder, and the state of the same slug on the site (YouTube id,
      publish time) when there is one.
- [ ] `script.md` and `brief.md` can be read on the page.
- [ ] The tab says when Drive was last read and offers "read Drive again", like the pools tab.
- [ ] The packaged bundle is the fallback until the first report, then removed in a later change.

## Steps

- [ ] Worker: an index of the episode folders with rclone (`lsjson -R` limited to `製作檔`),
      reported to the site like `tools/video/pool-admin/sync.mjs` does for the pools; text files
      fetched on demand or with the index under a size ceiling.
- [ ] API: store the index (one gzip row, as `app/video_pools/admin_sync.py`), serve the list and
      one document.
- [ ] Web: the tab, with the existing `admin-video-dramas.tsx` views as the starting point.

## How to verify

Commands land with the implementation; the acceptance is the tab on production showing an
episode pushed that day with `npm run vdrive -- push-episode`.

## Notes

- The API never reads Drive itself; the host worker has rclone (remote confined to `AI/備份`) and
  reports. Keep that shape: no Google credentials in the API.
- Related, already on the board: `2026-10-19-show-each-video-s-drive-backup` (a Drive chip on
  each video). Worth doing with this, plus a 雲端 card on the dashboard (videos not backed up,
  Drive space left, last sync), which the dashboard lacks today.
- The series' folder names and ids are in Drive `AI/備份/AI劇/_START-HERE.md`.
