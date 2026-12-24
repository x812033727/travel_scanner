---
id: 2026-12-24-slim-admin-videos-drop-the-drama
title: Slim /admin/videos: drop the drama, Shorts and plans tabs, list Shorts in the catalog
status: done
priority: P1
area: web
owner: claude-cloud-blissful-noether
claimed_at: 2026-12-24T13:50:18Z
created_at: 2026-12-24T13:49:52Z
completed_at: 2026-12-24T14:38:52Z
branch: claude/blissful-noether-4pcrqc
depends_on: []
scope:
  - apps/web/components/admin-video-reviews.tsx
  - apps/web/components/admin-video-reviews.test.tsx
  - apps/web/components/admin-video-browser.tsx
  - apps/web/components/admin-video-settings.tsx
  - apps/web/components/admin-video-settings.test.tsx
  - apps/web/components/admin-video-stories.test.tsx
  - apps/web/components/admin-video-shorts.tsx
  - apps/web/components/admin-video-shorts.test.tsx
  - apps/web/components/admin-video-shorts-calendar.tsx
  - apps/web/components/admin-video-shorts-calendar.test.tsx
  - apps/web/components/admin-video-shorts-costs.tsx
  - apps/web/components/admin-video-shorts-costs.test.tsx
  - apps/web/components/admin-video-shorts-metrics.tsx
  - apps/web/components/admin-video-shorts-metrics.test.tsx
  - apps/web/components/admin-video-shorts-report.tsx
  - apps/web/components/admin-video-shorts-report.test.tsx
  - apps/web/components/admin-video-shorts-topics.tsx
  - apps/web/components/admin-video-shorts-topics.test.tsx
  - apps/web/components/admin-video-plans.tsx
  - apps/web/components/admin-video-plans.test.tsx
  - apps/web/lib/video-plans-copy.ts
  - apps/web/lib/video-plans-copy.test.ts
  - apps/web/lib/video-plans-messages
  - apps/web/e2e/admin-video-shorts.spec.ts
  - apps/web/e2e/admin-video-plans.spec.ts
  - apps/web/messages/en/admin.json
  - apps/web/messages/ja/admin.json
  - apps/web/messages/ko/admin.json
  - apps/web/messages/zh-CN/admin.json
  - apps/web/messages/zh-TW/admin.json
  - apps/api/app/video_reviews/admin_api.py
  - apps/api/app/video_reviews/admin_service.py
  - apps/api/app/video_reviews/schemas.py
  - apps/api/tests/test_video_reviews.py
  - apps/api/tests/test_video_reviews_integration.py
  - tools/e2e-runtime-api.mjs
  - docs/videos/long-form/review.json
  - docs/videos/long-form/review.md
---

# Slim /admin/videos: drop the drama, Shorts and plans tabs, list Shorts in the catalog

## Why

The owner (2026-12-24): the admin is cluttered, and videos are now made in conversations and
imported (`node tools/video/cli.mjs import`), not planned on the admin. `/admin/videos` had seven
tabs (影片, 漫劇, Shorts, 設定, 長片企劃, 題目池, 劇本); the drama, Shorts and plans tabs can go.
This is phase 1 of the admin plan agreed that day; phases 2–4 are their own tickets (below).

## Definition of done

- [x] `/admin/videos` has four tabs: 影片, 劇本, 題目池, 設定. A bookmark of `?tab=drama`, `?tab=shorts`
      or `?tab=plans` opens the videos.
- [x] A Short is still reachable: the catalog has a `Shorts` shelf (last pill of the first row),
      the only view that lists Shorts; "全部節目" stays the long videos, and a Short opens on the
      video page like any other video.
- [x] The host pipeline's switches stay within reach: the drama's and the Shorts' settings are
      sections of the settings tab (`?tab=settings&section=drama|shorts`).
- [x] The Shorts workspace (calendar, library, metrics, costs, topics, report) and the plans tab
      are removed from the web app with their tests; five locales stay in step.

## Steps

- [x] API: `shelf=shorts` on `GET /admin/videos/browse` lists the Shorts; the shelf facet gains a
      `shorts` count, and every other shelf and the category facet keep counting long videos only.
- [x] Web: tabs, catalog pill and row label, settings sections, the old story bookmark no longer
      redirects to the drama tab.
- [x] Tests: unit (reviews, settings, stories), API unit and integration, and
      `e2e/admin-video-shorts.spec.ts` rewritten for the retired bookmarks, the shelf and the
      Short's video page (desktop and mobile).

## How to verify

```bash
npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web
cd apps/api && uv run ruff check . && uv run mypy app && uv run mypy tests && uv run pytest tests/test_video_reviews.py
cd apps/api && RUN_INTEGRATION_TESTS=1 uv run pytest tests/test_video_reviews_integration.py -k catalog   # needs PostgreSQL
cd apps/web && npm run build && PLAYWRIGHT_SERVE_BUILD=true npx playwright test e2e/admin-video-shorts.spec.ts
```

## Notes

- Claimed with `--force`: the tool refused because `2026-10-25-judge-7-judge` (status `review`
  since 2026-10-25) still lists `apps/api/app/video_reviews/admin_service.py`. Its
  work is on main (`look_fallback_pick` in `apps/api/app/video_automation/settings.py`) and its
  branch `claude/confident-chatterjee-34ca55` is gone from the remote; the ticket was never
  closed. I did not touch that ticket.
- A video imported from a conversation is `format: "slides"`, so it was always on the 影片 tab;
  nothing about importing changes.
- The two groups under the catalog (可以上架, 需要你) still leave out drama-format videos and
  Shorts on purpose: they are the host pipeline's, and old episodes would crowd out what the owner
  is working on. They show in the catalog with their pending count.
- Not answered by the owner yet: whether the host's automatic pipelines (tutorial automation,
  drama, Shorts autopublish) are all switched off. Until then their settings are kept, as sections.
- Left for `2026-12-24-prune-what-the-retired-admin-videos`: `admin-video-series.tsx` and
  `admin-video-stories.tsx` are no longer rendered by any page but still export `DocPanel`, the
  series types and `STORY_SERIES_SLUG` that the video page and tests use; the plans API and its
  6.6 MB packaged catalog; `e2e/admin-video-plans.spec.ts` is deleted but still named in
  `.github/workflows/ci.yml` (a filter that matches nothing; not edited here because a workflow
  change needs its own permission and review); docs and skills that still point at the old tabs.
- Eight of the changed files are bound by the long-form duration receipt
  (`tools/video/long-form/review.mjs`), so `npm run test:tools` fails until an independent
  reviewer rebinds them; that is the `docs/videos/long-form/review.*` change in this work.
- From that review (`docs/videos/long-form/review.md`, "Admin videos four-tab increment"): the
  plans tab was the only admin page that stated the plans' 8-minute minimum and showed each plan's
  target minutes, and its unit and e2e tests asserted that copy. They went with the tab. The rule
  itself (`apps/api/app/video_plans/schemas.py`, `tools/video/long-form/plans.mjs`, `policy.json`)
  and its API tests are unchanged. The drama request form with the 1–8 and 8–20 minute inputs
  (`admin-video-series.tsx`) is no longer reachable from a page; the API's validation is unchanged.
- `tools/deploy-host-verify.test.mjs` fails 16 cases in the cloud container, with or without this
  change: its awk is mawk 1.3.4, which panics on the timestamp regular expression
  (`REcompile() - panic`). CI's runner has gawk. Not touched.
- `next dev` stopped once to print a Next.js security-upgrade notice (16.4.2) before the e2e run;
  the second start went through. Reported to the owner, not acted on.
