---
id: 2026-12-24-prune-what-the-retired-admin-videos
title: Prune what the retired /admin/videos tabs left behind: drama workspace, plans API and data, stale docs
status: done
priority: P2
area: web
owner: claude-cloud-blissful-noether
claimed_at: 2026-12-25T03:34:33Z
created_at: 2026-12-24T14:17:26Z
completed_at: 2026-12-25T04:35:51Z
branch: claude/blissful-noether-4pcrqc
depends_on: []
scope:
  - .agents/skills/animation-production/references/hailuo-batch-driver.md
  - .agents/skills/brand-story/SKILL.md
  - .agents/skills/producer/references/micro-drama.md
  - .agents/skills/youtube-video
  - .claude/skills/brand-story/SKILL.md
  - .claude/skills/youtube-video/SKILL.md
  - .github/workflows/ci.yml
  - apps/api/app/i18n.py
  - apps/api/app/main.py
  - apps/api/app/video_automation
  - apps/api/app/video_media/jobs.py
  - apps/api/app/video_plans
  - apps/api/app/video_shorts
  - apps/api/tests/conftest.py
  - apps/api/tests/shard_durations.json
  - apps/api/tests/test_video_plans.py
  - apps/api/tests/test_video_retired_lines.py
  - apps/web/app/api/admin-video-shorts
  - apps/web/components/admin-video-model-settings.tsx
  - apps/web/components/admin-video-reviews.tsx
  - apps/web/components/admin-video-series.tsx
  - apps/web/components/admin-video-settings.tsx
  - apps/web/components/admin-video-settings-media.tsx
  - apps/web/components/admin-video-settings-shorts.tsx
  - apps/web/components/admin-video-settings-stories.tsx
  - apps/web/components/admin-video-stories.tsx
  - apps/web/components/admin-video-thread.tsx
  - apps/web/lib/video-dramas-messages
  - apps/web/lib/video-presets.ts
  - apps/web/messages
  - docs/videos/long-form/review.json
  - docs/videos/long-form/review.md
  - tools/e2e-runtime-api.mjs
  - tools/video/core/drama.mjs
  - tools/video/core/explainer-family.test.mjs
  - tools/video/long-form
---

# Prune what the retired /admin/videos tabs left behind: drama workspace, plans API and data, stale docs

## Why

`2026-12-24-slim-admin-videos-drop-the-drama` took the drama, Shorts and plans tabs off
`/admin/videos` (owner: videos are made in conversations and imported). It removed what came away
cleanly and left the rest so the change stayed reviewable. What is left is code no page renders,
an API nobody calls, and documents that send readers to tabs that no longer exist.

## Definition of done

- [x] `admin-video-series.tsx` keeps only what the video page uses (`DocPanel`, the series types);
      the series list, the new-series, binge and one-off forms and the request queue are gone, with
      their tests. `admin-video-stories.tsx` was kept: see Notes.
- [x] The owner has said whether the host's drama and Shorts pipelines are off: 「都停了，清掉舊設定」
      (2026-12-25). The drama and Shorts sections left the settings tab and their admin routes are
      refused.
- [x] `apps/api/app/video_plans` (router, `data/catalog.json`, tests) is removed, with the tool that
      builds the catalog.
- [x] `.github/workflows/ci.yml` no longer names `e2e/admin-video-plans.spec.ts`.
- [x] Skills that point at `?tab=drama`, `?tab=shorts` or `?tab=plans` say where things are now, and
      say what is retired. `docs/videos/` is frozen and was left alone.
- [x] Message keys under `admin.videoShorts`, `admin.videoSeries`, `admin.videoReviews` and
      `admin.videoSettings` that nothing reads are removed in all five locales.

## Steps

- [x] Ask the owner about the pipelines first; it decides how much goes.
- [x] Web pruning, then API, then docs and skills.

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
- **Both lines stop in the code, not in the settings** (`apps/api/app/video_automation/retired.py`).
  The host's row may still hold `drama_enabled` and the Shorts' `enabled` switched on, and the forms
  that could switch them off are gone. The worker gets nothing from `drama-requests/next`,
  `series/next`, `series/messages/next` or `shorts/next`, starting or approving by hand answers 409,
  and the site sends no Short on the calendar whatever consent is stored. No host change is needed
  and nothing already made is touched.
- `drama_enabled` could not simply be turned off: it is also the paid media switch that videos made
  in conversations draw with. It is now 「允許付費生圖與生片」 in the shared settings.
- **Brand stories still run on the host.** They are drama-format videos that read their voice,
  standing instructions, retry limits, monthly and in-flight caps and stage models from the old
  drama settings. The owner named only the drama and the Shorts, so those fields stay, in a
  「品牌故事」 card and a 「品牌故事各階段」 block on the AI settings page.
- `admin-video-stories.tsx` is the only page there was for managing them and no page shows it. It is
  kept, with its own small loader, until the owner says whether that line stopped too.
- What a hand-made Short is held to (length, voice, languages, made for kids, automatic approval)
  stays editable in 「Shorts 成片規格」, because `tools/video/shorts` reads it.
- Each settings card sends only its own fields. Two cards share the `drama` object, and a card that
  sent all of it would put back what the other had just saved.
- The engine behind the two switches, its settings fields and its tables are
  `2026-12-25-remove-the-drama-and-shorts-host`.
