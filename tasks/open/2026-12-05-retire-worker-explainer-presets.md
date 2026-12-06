---
id: 2026-12-05-retire-worker-explainer-presets
title: Retire worker explainer presets
status: in-progress
priority: P2
area: tools
owner: claude-opus-5-5-funny-einstein
claimed_at: 2026-12-06T01:16:10Z
created_at: 2026-12-05T16:39:33Z
completed_at:
branch:
depends_on: []
scope:
  - apps/api/app/video_automation/series.py
  - apps/api/tests/test_video_drama_requests.py
  - apps/api/tests/test_video_series.py
  - apps/web/components/admin-video-series.tsx
  - apps/web/components/admin-video-series.test.tsx
  - apps/web/components/admin-video-reviews.tsx
  - apps/web/components/admin-video-reviews.test.tsx
  - apps/web/lib/video-presets.ts
  - apps/web/messages
  - tools/video/import
  - tools/video/automation/backup.mjs
  - tools/video/automation/backup.test.mjs
  - apps/api/app/video_backup
  - apps/api/tests/test_video_backup.py
  - apps/api/app/video_automation/admin_api.py
  - apps/api/tests/test_video_drama_request_image_model.py
  - apps/api/tests/test_video_explainer_family.py
  - apps/api/tests/test_video_explainer_duration.py
  - apps/web/components/admin-video-explainer-family.test.tsx
  - apps/web/components/admin-video-request-image-model.test.tsx
  - apps/web/app/api/video/automation/backup
  - docs/videos/long-form/review.json
  - docs/videos/long-form/review.md
---

# Retire worker explainer presets

## Why

奇聞檔案局 (`cute-mystery`) and 原來如此事務所 (`cute-cartoon`) are now made in local Claude
sessions, pushed to Drive with `npm run vdrive -- push-episode` and imported with
`node tools/video/cli.mjs import`. The admin still lets anyone file a worker-made one-off with
those presets, `RetryVideo` shows on imported (hand_pushed) projects though only the worker can
retry, and the host worker's backup copies imported packages that vdrive already put on Drive.

## Definition of done

- [ ] `POST /admin/video-automation/drama-requests` refuses `cute-mystery` / `cute-cartoon` with a 4xx that says they are made locally and imported; old series and requests still load.
- [ ] The request form no longer offers the two presets; labels for old rows stay.
- [ ] `RetryVideo` is hidden for hand_pushed / imported projects.
- [ ] `import` records the Drive folder from `push-episode`, and `backup.mjs` skips projects that already have it.

## Steps

- [x] API refusal + pytest.
- [x] Web form + RetryVideo + tests.
- [x] Import sends Drive ids; backup skips; tools tests.
- [ ] CLAUDE.md checks, PR.

## How to verify

`uv run pytest tests/test_video_drama_requests.py`, `npm run test:web`, `npm run test:tools`.

## Notes

- `vdrive push-episode` prints only the remote folder (no Drive id, no local receipt), and
  `tools/video/vdrive.mjs` belongs to another session, so the receipt is the folder path:
  `import --drive-path <the folder push-episode printed>` posts it to
  `POST /video/automation/backup/{slug}/vdrive`, kept in `video_projects.backup["vdrive"]`.
  `sums_sha256` / `files` are accepted for when push-episode writes a receipt file.
- A video with the receipt reads `done` on the backup status, gets no `review_package` and no
  `needs_drive_ids`, and backup.mjs gives it an ok verdict without fetching or copying.
- Five backup.test.mjs cases fail on Windows on unchanged HEAD too (symlink EPERM, renames).

Brand stories (`kind: story`, look preset `cute-mystery` with style_preset `custom`) still use the
worker and are untouched. Claimed 2026-12-06 after the owner released the 20 stale claims (10-12 to
11-22) that overlapped this scope.
