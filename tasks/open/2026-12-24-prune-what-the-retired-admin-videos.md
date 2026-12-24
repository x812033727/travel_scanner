---
id: 2026-12-24-prune-what-the-retired-admin-videos
title: Prune what the retired /admin/videos tabs left behind: drama workspace, plans API and data, stale docs
status: open
priority: P2
area: web
owner:
claimed_at:
created_at: 2026-12-24T14:17:26Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/components/admin-video-series.tsx
  - apps/web/components/admin-video-series.test.tsx
  - apps/web/components/admin-video-stories.tsx
  - apps/web/components/admin-video-stories.test.tsx
  - apps/web/components/admin-video-drama-settings.tsx
  - apps/api/app/video_plans
  - apps/api/tests/test_video_plans.py
  - .github/workflows/ci.yml
---

# Prune what the retired /admin/videos tabs left behind: drama workspace, plans API and data, stale docs

## Why

`2026-12-24-slim-admin-videos-drop-the-drama` took the drama, Shorts and plans tabs off
`/admin/videos` (owner: videos are made in conversations and imported). It removed what came away
cleanly and left the rest so the change stayed reviewable. What is left is code no page renders,
an API nobody calls, and documents that send readers to tabs that no longer exist.

## Definition of done

- [ ] `admin-video-series.tsx` keeps only what the video page uses (`DocPanel`, the series types);
      the series list, the new-series, binge and one-off forms and the request queue are gone, with
      their tests. Same for `admin-video-stories.tsx` (the browser no longer imports it).
- [ ] The owner has said whether the host's drama and Shorts pipelines are off. If they are: the
      drama and Shorts sections leave the settings tab and their admin routes are removed or
      refused; if not, this item is dropped and the sections stay.
- [ ] `apps/api/app/video_plans` (router, 6.6 MB `data/catalog.json`, tests) is removed, with the
      tool that builds the catalog, or the ticket says why it stays.
- [ ] `.github/workflows/ci.yml` no longer names `e2e/admin-video-plans.spec.ts`.
- [ ] Skills and docs that point at `?tab=drama`, `?tab=shorts` or `?tab=plans` say where things
      are now (`grep -rln "tab=drama\|tab=shorts\|tab=plans" docs .agents apps/api/app`: 19 files
      on 2026-12-24; `.claude/skills` mirrors `.agents/skills`).
- [ ] Message keys under `admin.videoShorts` and `admin.videoSeries` that nothing reads are removed
      in all five locales.

## Steps

- [ ] Ask the owner about the pipelines first; it decides how much goes.
- [ ] Web pruning, then API, then docs and skills, each its own commit.

## How to verify

```bash
npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web
npm run test:tools
cd apps/api && uv run ruff check . && uv run mypy app && uv run mypy tests && uv run pytest
```

## Notes

- The worker and the Shorts tools still call the Shorts and series routes with the video tool
  token (`/video/automation/...`); only the `/admin/...` routes lost their page. Check each route's
  callers before removing it.
- `docs/videos/` is frozen for the move to Drive (`2026-11-25-slim-docs-videos-pools-and-plans`);
  prefer fixing the skills and leaving frozen documents alone.
