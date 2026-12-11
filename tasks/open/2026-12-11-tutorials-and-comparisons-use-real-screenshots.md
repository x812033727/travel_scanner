---
id: 2026-12-11-tutorials-and-comparisons-use-real-screenshots
title: Tutorials and comparisons use real screenshots and same-prompt tests under new writing rules
status: open
priority: P1
area: tools
owner:
claimed_at:
created_at: 2026-12-11T00:01:01Z
completed_at:
branch:
depends_on: []
scope:
  - tools/article-capture
  - docs/life-ai-series-brief.md
  - docs/news-2026-batch-4/BRIEF.md
  - .agents/skills/content-pipeline
  - .claude/skills/content-pipeline
---

# Tutorials and comparisons use real screenshots and same-prompt tests under new writing rules

## Why

The writing briefs forbid screenshots and hands-on tests (`docs/life-ai-series-brief.md`,
`docs/news-2026-batch-4/BRIEF.md`), which is why 680 of 688 AI/tech articles have one diagram and nothing else.

Owner decisions on 2026-12-11 (plan: benchmark kocpc.com.tw and maplefeather.com, prepare the third
YouTube channel @MokaairAI): hands-on tests and real screenshots are allowed again; news is tiered (3-5 deep
stories a day, the rest are briefs); news images come from the source's own picture and auto charts, and an
AI image is the last resort. Measured that day: automated news about 1,500 characters with no visible image;
680 of 688 AI/tech articles carry exactly one in-body image; maplefeather runs 15,000-33,000 characters with
4-10 tables per article.

## Definition of done

- [ ] `tools/article-capture` turns a list of steps into masked screenshots named for the article pack, with draft alt text.
- [ ] The briefs and the content-pipeline skill describe the same-prompt test (same prompt, new conversation, no follow-up, raw output and date kept) and require real screens: at least 6 per tutorial, 3 tables plus raw outputs per comparison.
- [ ] First person is only used for things that were actually done; every article states the test date and versions.

## Steps

- [ ] Wrap `tools/video/screencast` stills for articles.
- [ ] Rewrite the two briefs and the skill reference; keep `.claude/skills` byte-identical.

## How to verify

`npm run test:tools`; capture one real three-step flow and read the images.

## Notes

Never capture account e-mail, keys or billing pages unmasked.
