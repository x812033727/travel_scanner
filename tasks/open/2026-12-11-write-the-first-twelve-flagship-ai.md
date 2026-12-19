---
id: 2026-12-11-write-the-first-twelve-flagship-ai
title: Write the first twelve flagship AI and tech articles with hands-on tests
status: open
priority: P2
area: docs
owner:
claimed_at:
created_at: 2026-12-11T00:01:16Z
completed_at:
branch:
depends_on:
  - 2026-12-11-article-body-gains-step-comparison-pros
  - 2026-12-11-tutorials-and-comparisons-use-real-screenshots
scope:
  - docs/ai-flagship-2026-12
  - apps/api/app/guides/content/ai-flagship
---

# Write the first twelve flagship AI and tech articles with hands-on tests

## Why

The site has no article that competes with maplefeather's same-prompt comparisons or kocpc's hands-on posts.

Owner decisions on 2026-12-11 (plan: benchmark kocpc.com.tw and maplefeather.com, prepare the third
YouTube channel @MokaairAI): hands-on tests and real screenshots are allowed again; news is tiered (3-5 deep
stories a day, the rest are briefs); news images come from the source's own picture and auto charts, and an
AI image is the last resort. Measured that day: automated news about 1,500 characters with no visible image;
680 of 688 AI/tech articles carry exactly one in-body image; maplefeather runs 15,000-33,000 characters with
4-10 tables per article.

## Definition of done

- [ ] Twelve zh-TW articles published: four same-prompt comparisons, six "how to use it in Taiwan / what it costs", two evergreen tables (free tiers, plan prices in TWD).
- [ ] Each has 8,000+ characters, 4+ tables, 8+ real screenshots, two fact-check rounds, a stated test date.

## Steps

- [ ] Topic list from Search Console queries and the month's deep news.
- [ ] Run the tests, write, check, publish through the content-pipeline skill; the owner reads zh-TW before translation.
- [ ] File the follow-up for the 30 most-read older tutorials.

## How to verify

`pack_cli lint`, `guides-import --dry-run`, `verify_public.py`.

## Notes

Publishing and translation each need the owner's go-ahead.
