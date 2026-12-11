---
id: 2026-12-11-tutorials-and-comparisons-use-real-screenshots
title: Tutorials and comparisons use real screenshots and same-prompt tests under new writing rules
status: done
priority: P1
area: tools
owner: claude-fable-5-2-news-depth
claimed_at: 2026-12-11T01:30:26Z
created_at: 2026-12-11T00:01:01Z
completed_at: 2026-12-11T01:47:01Z
branch: claude/article-capture
depends_on: []
scope:
  - tools/article-capture
  - tools/article-capture.test.mjs
  - apps/api/app/guides/pack_ingest.py
  - apps/api/tests/test_guides_pack_ingest.py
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

- [x] `tools/article-capture` turns a list of steps into masked screenshots named for the article pack, with alt text the plan writes (not drafted by the tool: see Notes).
- [x] The briefs and the content-pipeline skill describe the same-prompt test (same prompt, new conversation, no follow-up, raw output and date kept) and require real screens: at least 6 per tutorial, 3 tables plus raw outputs per comparison.
- [x] First person is only used for things that were actually done; every article states the test date and versions.

## Steps

- [x] Wrap `tools/video/screencast` stills for articles.
- [x] Rewrite the two briefs and the skill reference; keep `.claude/skills` byte-identical.

## How to verify

`npm run test:tools`; capture one real three-step flow and read the images.

## Notes

Never capture account e-mail, keys or billing pages unmasked.
- The tool reuses the screencast runner, so its refusals are the video tool's: public https
  only, no typing into password or personal fields, no still while a password field holds a
  value, masks drawn before the still.
- Alt text is written in the plan by whoever wrote the steps, with the page in front of them.
  A tool-drafted alt would describe the selector, not the picture.
- `pack_ingest` only knew Commons photos for body pictures, so it gained a `screenshots` entry
  in `images.json` (file, taken_on, source_url; all three required). The credit reads
  "Screenshot by Mokaair (date)" and links the page.
- Ran for real once on 2026-12-11 against `https://mokaair.com/zh-TW/ai` with `--channel msedge`
  (Playwright's own Chromium is not installed on this machine): a 1920x1080 still and the
  manifest came out as documented. Not tried: `--profile` with a signed-in session, and masks
  on a real account page.
- The length and picture counts in the brief's section 11 are review rules, not lint rules.
- The news brief keeps "no hands-on claims": nobody operates anything for an automated story.
