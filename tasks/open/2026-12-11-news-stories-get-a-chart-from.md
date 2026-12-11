---
id: 2026-12-11-news-stories-get-a-chart-from
title: News stories get a chart from their table and deep stories a generated illustration
status: open
priority: P2
area: api
owner:
claimed_at:
created_at: 2026-12-11T00:37:36Z
completed_at:
branch:
depends_on:
  - 2026-12-11-news-stories-show-the-source-s
scope:
  - apps/api/app/news_automation/charts.py
  - apps/api/tests/test_news_charts.py
---

# News stories get a chart from their table and deep stories a generated illustration

## Why

The owner decided on 2026-12-11 that a news story shows the source's picture first, then an
automatic chart, and an AI image only as the last resort. The first part is built
(`news_automation/images.py`); these two are not.

## Definition of done

- [ ] A story whose table has a numeric column gets a bar chart drawn from it, placed after the table.
- [ ] A deep story with no source picture gets one generated illustration, labelled as AI generated.
- [ ] Neither can hold a story: any failure leaves the story as it was.

## Steps

- [ ] `charts.py`: find a numeric column, render with `guides/pack_ingest.render_svg`, store as a `chart` asset.
- [ ] Generated hero through `video_media/providers/gemini_images.py`, then MiniMax; a monthly spend cap.
- [ ] Web: `isSyntheticNewsBlock` hides every image block under `/guides/news-assets/`; let charts through.

## How to verify

`uv run pytest tests/test_news_charts.py`; open a published story with a price table.

## Notes

`assets.ensure_assets` strips image blocks under the news asset path on every run; the chart block has to be added after that step.
