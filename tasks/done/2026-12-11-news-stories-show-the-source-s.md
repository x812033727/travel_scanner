---
id: 2026-12-11-news-stories-show-the-source-s
title: News stories show the source's own image or a chart instead of hidden placeholder art
status: done
priority: P1
area: api
owner: claude-fable-5-2-news-depth
claimed_at: 2026-12-11T00:30:35Z
created_at: 2026-12-11T00:00:50Z
completed_at: 2026-12-11T00:42:26Z
branch: claude/news-source-images
depends_on: []
scope:
  - apps/api/app/news_automation/assets.py
  - apps/api/app/news_automation/images.py
  - apps/api/app/config.py
  - docs/news-automation.md
  - apps/web/lib/guides.ts
  - apps/web/lib/guides.test.ts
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

- [x] A story whose first-party source page has a usable picture (at least 800 px wide, not a logo) shows it as the hero with the source credited and linked.
- [ ] A story whose table has a numeric column gets a bar chart rendered from it. Moved to `2026-12-11-news-stories-get-a-chart-from`.
- [ ] Only a deep story with neither gets one generated illustration, labelled as AI generated. Moved to the same ticket.
- [x] The old brand card stays hidden; stories with real pictures are visible on the article and in lists.

## Steps

- [x] `images.py`: pick candidates from the evidence page HTML, fetch through `SafeNewsFetcher`, size and store as `NewsAsset`.
- [ ] Chart variant from table numbers (`pack_ingest.render_svg`).
- [ ] Generated fallback through `video_media/providers/gemini_images.py`, then MiniMax.
- [x] Web: show real heroes, keep hiding synthetic art.

## How to verify

`uv run pytest tests/test_news_images.py tests/test_news_automation.py`; `npm run test:web`; open three published stories after deploy.

## Notes

Press pictures are used with attribution to the first-party newsroom only; never take images from third-party media.
- Built: the hero only. The picture comes from `og:image` / `twitter:image`, not from images in
  the story body: a share image is the one the publisher itself put forward, and body images
  need per-site rules to tell a product shot from an avatar.
- The switch is an environment setting (`NEWS_SOURCE_IMAGES_ENABLED`, default off), not a row
  in the admin settings: it needs no migration, and ticket 1's migration 0152 is still open.
- The image request uses `SafeNewsFetcher._request` directly because `fetch()` refuses
  non-text content types. Redirects are not followed.
- Known gap: when a later run cannot read the picture, the hero goes back to the brand card.
- Not verified against real publisher pages from this machine; do that on the host before
  turning the switch on (three stories from different first-party sources).
