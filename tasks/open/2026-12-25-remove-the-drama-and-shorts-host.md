---
id: 2026-12-25-remove-the-drama-and-shorts-host
title: Remove the engine code of the retired drama and Shorts host lines
status: open
priority: P3
area: api
owner:
claimed_at:
created_at: 2026-12-25T03:54:43Z
completed_at:
branch:
depends_on:
  - 2026-12-24-prune-what-the-retired-admin-videos
scope:
  - apps/api/app/video_automation
  - apps/api/app/video_shorts
  - tools/video/automation
  - tools/video/shorts
---

# Remove the engine code of the retired drama and Shorts host lines

## Why

On 2026-12-25 the owner said the host's drama (漫劇) and Shorts lines are both stopped: those videos
are made in conversations and imported. `2026-12-24-prune-what-the-retired-admin-videos` took their
pages and settings forms away and stopped both lines in one place,
`apps/api/app/video_automation/retired.py`: the worker is handed nothing, and starting anything by
hand answers 409. The code behind those two switches is still there, with its tests, its settings
fields and its tables. It is large, nothing can reach it, and every change near it has to keep it
working.

Brand stories (`kind: "story"`) are **not** retired. They are written by the same worker from the
same series tables, prompts and settings, which is why the engine did not go in the first change.

## Definition of done

- [ ] The owner has said whether the brand-story host line stays. It decides how much of
      `video_automation/series.py`, `tools/video/automation/series.mjs` and `flow.mjs` can go.
- [ ] `retired.py` is gone, because what it switched off is gone: the drama requests, the series
      documents, chapters, one-click compilations and one-offs on the API and in the worker; the
      Shorts calendar, slots, topics, reports, costs, budgets, standing consent and automatic
      sender on the API, and `tools/video/automation/shorts.mjs` in the worker.
- [ ] What conversations still use works as before: `GET /video/automation/shorts/settings`, the
      Shorts QA and upload-package gates, a hand upload's YouTube link and publish time, a
      published Short's numbers, the paid media switch, models, caps and `media-status`.
- [ ] A drama or a Short already in the database still opens on `/admin/videos`, bible and
      screenplay thread included.
- [ ] Settings fields with no form left are dropped from the API and the tables by a migration, or
      the ticket says why they stay.

## Steps

- [ ] List the callers of each `/video/automation/...` route first: the worker, `tools/video/shorts`
      and `tools/video/media` all use the video tool token.
- [ ] Take the fixtures `drama_line_running` and `shorts_line_running` (`apps/api/tests/conftest.py`)
      as the list of tests that go with the code; `tests/test_video_retired_lines.py` goes last.
- [ ] Shorts first (it shares the least with brand stories), then the drama.
- [ ] Migration last, after the deploy that stops reading the columns.

## How to verify

```bash
cd apps/api && uv run ruff check . && uv run mypy app && uv run mypy tests && uv run pytest
npm run test:tools && node tools/video/long-form/cli.mjs check
```

## Notes

- Settings with no form since 2026-12-25. Drama: `style_preset`, `drama_topic_scope`,
  `character_voice_pool`, `series_script_gate`, `series_auto_continue`, `series_chapter_ahead`,
  `series_doc_rewrites`; `clip_native_audio` and `subtitle_burn_in` too. Shorts: everything but
  `seconds_min`, `seconds_max`, `voice`, `locales`, `made_for_kids` and `auto_approve`,
  `stage_models` included.
- Brand stories still read `drama_voice`, `drama_stage_instructions`, `drama_stage_models`,
  `drama_max_verify_rounds`, `drama_max_retake_rounds`, `series_max_in_flight` and
  `series_episodes_per_month`; the media settings (`drama_enabled`, the models and the monthly
  caps) are read by every drama-format video, conversations' included.
- `apps/web/components/admin-video-stories.tsx` (`AdminVideoStories`) manages the brand stories and
  no page shows it since the drama tab went. It waits for the same answer from the owner.
- Open tickets this makes moot, for the owner to close: `2026-09-26-video-drama-pilot`,
  `2026-09-26-video-series-pilot`, `2026-09-28-video-shorts-auto-upload`,
  `2026-09-28-video-shorts-pilot-launch`, `2026-09-28-video-shorts-worker-drama`,
  `2026-09-28-video-shorts-y3-hand-the-waiting`, `2026-10-07-series-documents-a-site-side-hold`,
  `2026-10-11-series-endpoints-cute-default-and-key`,
  `2026-10-11-settings-default-style-offers-explainer-presets`.
- If the drama line is ever started again instead: the 2 to 4 minutes per compilation episode was
  only ever held by the web form that is gone; the API takes 1 to 8.
- Three length bounds have no test that fails when they change (found by the duration review on
  2026-12-25, older than this work): a compilation's 30 to 480 minutes, a cute-mystery story's 10 or
  13 minutes, and a Short's lower bound of 10 seconds. Whatever of them stays here needs one.
