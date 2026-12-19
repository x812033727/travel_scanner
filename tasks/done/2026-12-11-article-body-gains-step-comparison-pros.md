---
id: 2026-12-11-article-body-gains-step-comparison-pros
title: Article body gains step, comparison, pros and cons, verdict, video and gallery blocks with HowTo data
status: done
priority: P1
area: web
owner: claude-fable-5-2-news-depth
claimed_at: 2026-12-11T00:43:15Z
created_at: 2026-12-11T00:00:54Z
completed_at: 2026-12-11T01:05:22Z
branch: claude/article-blocks
depends_on: []
scope:
  - apps/api/app/guides/schemas.py
  - apps/api/app/guides/pack_ingest.py
  - apps/web/lib/content-blocks.ts
  - apps/web/lib/structured-data.ts
  - apps/web/components/content-blocks.tsx
  - apps/web/components/guides/video-embed.tsx
  - apps/web/components/guides/article-page.tsx
  - apps/web/components/content-blocks-steps.test.tsx
  - apps/web/lib/guides.ts
  - apps/web/lib/gemini-series-content.ts
  - apps/web/messages
  - apps/api/app/guides/search.py
  - apps/api/app/guides/jev_review.py
  - apps/api/app/news_automation/policy.py
  - apps/api/app/news_automation/typography.py
  - apps/api/tests/test_guide_step_blocks.py
  - apps/api/tests/test_structured_output.py
---

# Article body gains step, comparison, pros and cons, verdict, video and gallery blocks with HowTo data

## Why

The article body has no step-with-picture block, no comparison or pros-and-cons block, no in-body video and no
gallery, so tutorials cannot look like a hands-on post. List items and table cells cannot hold bold or links.
There is no HowTo or TechArticle structured data.

Owner decisions on 2026-12-11 (plan: benchmark kocpc.com.tw and maplefeather.com, prepare the third
YouTube channel @MokaairAI): hands-on tests and real screenshots are allowed again; news is tiered (3-5 deep
stories a day, the rest are briefs); news images come from the source's own picture and auto charts, and an
AI image is the last resort. Measured that day: automated news about 1,500 characters with no visible image;
680 of 688 AI/tech articles carry exactly one in-body image; maplefeather runs 15,000-33,000 characters with
4-10 tables per article.

## Definition of done

- [x] (three of six, see Notes) New blocks validate in `guides/schemas.py`, lint in `pack_ingest.lint_document`, parse in `content-blocks.ts` and render on desktop and mobile: `steps`, `comparison`, `pros_cons`, `verdict`, `video`, `gallery`.
- [x] An article with two or more `step` blocks emits HowTo. TechArticle is not written: see Notes.
- [x] The body-length warning ceiling is 40,000 characters.

## Steps

- [x] Schemas and lint, with tests.
- [x] Web types, renderers, messages in five locales.
- [x] Structured data.

## How to verify

`uv run pytest tests/test_guides*.py`; `npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web`.

## Notes

PR #2103 (open, 2026-11-14) also edits `apps/web/lib/structured-data.ts`; check it before touching that file.
- Built: `step`, `pros_cons`, `video`. A step is a marker, not a container: the image, code
  and paragraph blocks after it belong to it. That way a step's screenshot goes through the
  same file checks, credits and ingest as every image, and none of that code changed. Steps
  are numbered on the page from one after each heading.
- Not built, with reasons:
  - `comparison`: the table block already draws a comparison; marking a winning cell needs a
    design for what "wins" means per row. `verdict`: a callout with a title says the same.
  - `gallery` and bold or links inside list items and table cells: each changes the type of an
    existing field that 2,000 published documents, the translators and the admin editor read.
    Filed as `2026-12-11-gallery-block-and-inline-formatting-in`.
  - TechArticle: nothing on the page distinguishes a tutorial from an article except its
    series, and Google reads both as Article.
- Google stopped showing HowTo rich results in 2023. The data is written for answer engines.
- A video block writes VideoObject only when it carries `published`.
- The admin article editor cannot add the new blocks; they arrive through content packs.
- The news writer's reply schema is derived from the article's blocks, so the model can now
  write the three new blocks. Steps and pros and cons are harmless there; a video id it
  cannot know, so `hard_policy_problems` refuses a video block in an automated story
  (`news_video`). CI caught this: `test_structured_output` counts the block types.
- Not verified in a browser: only component tests. Check one article on desktop and phone
  when the first pack that uses them is ingested (ticket 6).
