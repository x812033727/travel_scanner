---
id: 2026-12-11-third-channel-takes-deep-news-stories
title: Third channel takes deep news stories as video topics over the multi-channel link
status: open
priority: P2
area: api
owner:
claimed_at:
created_at: 2026-12-11T00:01:19Z
completed_at:
branch:
depends_on:
  - 2026-12-11-news-automation-writes-a-few-deep
scope:
  - apps/api/app/video_automation/daily_briefs.py
  - apps/api/tests/test_video_daily_briefs.py
---

# Third channel takes deep news stories as video topics over the multi-channel link

## Why

@MokaairAI has no videos. The daily AI brief video reads every news article of the day, including thin ones,
and the YouTube link supports a single channel.

Owner decisions on 2026-12-11 (plan: benchmark kocpc.com.tw and maplefeather.com, prepare the third
YouTube channel @MokaairAI): hands-on tests and real screenshots are allowed again; news is tiered (3-5 deep
stories a day, the rest are briefs); news images come from the source's own picture and auto charts, and an
AI image is the last resort. Measured that day: automated news about 1,500 characters with no visible image;
680 of 688 AI/tech articles carry exactly one in-body image; maplefeather runs 15,000-33,000 characters with
4-10 tables per article.

## Definition of done

- [ ] The daily brief is built from that day's deep stories only, and a weekly long video takes the week's deep stories.
- [ ] Videos for the AI channel are recorded against that channel.

## Steps

- [ ] Revive draft PR #2144 (multi-channel link, migration 0147 must be renumbered after main's head) instead of rewriting it.
- [ ] `daily_briefs.py` reads the tier.

## How to verify

`uv run pytest tests/test_video_daily_briefs.py`.

## Notes

Uploading stays manual: packages go to Drive and the owner uploads. Video rules come from Drive `_規則/`.
