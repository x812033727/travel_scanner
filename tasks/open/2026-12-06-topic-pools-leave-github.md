---
id: 2026-12-06-topic-pools-leave-github
title: Topic pools leave GitHub: Drive is the only copy
status: review
priority: P2
area: tools
owner: claude-opus-5-5
claimed_at: 2026-12-06T11:21:56Z
created_at: 2026-12-06T09:17:50Z
completed_at:
branch: claude/move-video-content-to-drive
depends_on: []
scope:
  - docs/videos/history-curiosity/pool
  - docs/videos/so-thats-why/pool
  - .gitignore
  - tools/video/pool-admin/bundle.test.mjs
  - tools/video/so-thats-why/pool/pool.test.mjs
  - tools/video/so-thats-why/catalog.test.mjs
  - apps/api/tests/test_video_pools.py
  - apps/api/tests/test_video_backup.py
  - tools/video-drive-boundary.test.mjs
  - apps/api/app/video_pools/README.md
  - .agents/skills/brand-story/SKILL.md
  - .claude/skills/brand-story/SKILL.md
---

# Topic pools leave GitHub: Drive is the only copy

## Why

The owner (2026-12-06): everything should come from Google Drive, not GitHub, and the repository is
public. The two topic pools (`docs/videos/history-curiosity/pool`, `docs/videos/so-thats-why/pool`,
2,230 files, 889 MB) were frozen on 2026-11-24 while the sessions kept growing them on Drive
(`題庫-<系列>-latest`), and since #2255 the admin follows Drive. The repo copies were stale and public.

## Definition of done

- [x] All of `docs/videos` at 03ad376c3 archived on Drive (`AI劇/_github-archive/docs-videos-03ad376c3/`)
      with `SHA256SUMS`, every file checked on the Drive side.
- [x] Both pool folders removed from git and gitignored as local working copies.
- [x] Tests that read the real pools skip without them and pass with them in place.
- [x] `tools/video-drive-boundary.test.mjs` refuses tracked pool files; binary ceiling 349 -> 246.

## Notes

- Removing files does not take them out of the public git history; only making the repository
  private (an owner setting) does. See the session's notes on branch protection and Actions minutes.
- Not in this ticket: `docs/videos/series-plans` media (436 MB of 種田 and 恁祖媽 production assets
  their scripts read by relative path) and the legacy episode folders: `2026-11-25-slim-docs-videos-pools-and-plans`.
