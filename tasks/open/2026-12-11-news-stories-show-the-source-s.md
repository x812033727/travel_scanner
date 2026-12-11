---
id: 2026-12-11-news-stories-show-the-source-s
title: News stories show the source's own image or a chart instead of hidden placeholder art
status: open
priority: P1
area: api
owner:
claimed_at:
created_at: 2026-12-11T00:00:50Z
completed_at:
branch:
depends_on: []
scope:
  - apps/api/app/news_automation/assets.py
  - apps/api/app/news_automation/images.py
  - apps/api/app/news_automation/feeds.py
  - apps/web/lib/guides.ts
  - apps/web/components/guides/article-page.tsx
  - apps/api/tests/test_news_images.py
---

# News stories show the source's own image or a chart instead of hidden placeholder art

## Why

Every automated story gets the same Pillow brand card (`news_automation/assets.py`), and the site hides it
(`isSyntheticNewsArtwork` in `apps/web/lib/guides.ts`), so readers see no picture at all. The source page's
`og:image` is never read.

Owner decisions on 2026-12-11 (plan: benchmark kocpc.com.tw and maplefeather.com, prepare the third
YouTube channel @MokaairAI): hands-on tests and real screenshots are allowed again; news is tiered (3-5 deep
stories a day, the rest are briefs); news images come from the source's own picture and auto charts, and an
AI image is the last resort. Measured that day: automated news about 1,500 characters with no visible image;
680 of 688 AI/tech articles carry exactly one in-body image; maplefeather runs 15,000-33,000 characters with
4-10 tables per article.

## Definition of done

- [ ] A story whose first-party source page has a usable picture (at least 800 px wide, not a logo) shows it as the hero with the source credited and linked.
- [ ] A story whose table has a numeric column gets a bar chart rendered from it.
- [ ] Only a deep story with neither gets one generated illustration, labelled as AI generated.
- [ ] The old brand card stays hidden; stories with real pictures are visible on the article and in lists.

## Steps

- [ ] `images.py`: pick candidates from the evidence page HTML, fetch through `SafeNewsFetcher`, size and store as `NewsAsset`.
- [ ] Chart variant from table numbers (`pack_ingest.render_svg`).
- [ ] Generated fallback through `video_media/providers/gemini_images.py`, then MiniMax.
- [ ] Web: show real heroes, keep hiding synthetic art.

## How to verify

`uv run pytest tests/test_news_images.py tests/test_news_automation.py`; `npm run test:web`; open three published stories after deploy.

## Notes

Press pictures are used with attribution to the first-party newsroom only; never take images from third-party media.
