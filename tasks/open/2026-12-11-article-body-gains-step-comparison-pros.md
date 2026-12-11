---
id: 2026-12-11-article-body-gains-step-comparison-pros
title: Article body gains step, comparison, pros and cons, verdict, video and gallery blocks with HowTo data
status: open
priority: P1
area: web
owner:
claimed_at:
created_at: 2026-12-11T00:00:54Z
completed_at:
branch:
depends_on: []
scope:
  - apps/api/app/guides/schemas.py
  - apps/api/app/guides/pack_ingest.py
  - apps/web/lib/content-blocks.ts
  - apps/web/lib/structured-data.ts
  - apps/web/components/content-blocks.tsx
  - apps/web/components/guides/blocks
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

- [ ] New blocks validate in `guides/schemas.py`, lint in `pack_ingest.lint_document`, parse in `content-blocks.ts` and render on desktop and mobile: `steps`, `comparison`, `pros_cons`, `verdict`, `video`, `gallery`.
- [ ] An article with `steps` emits HowTo; a tutorial emits TechArticle.
- [ ] The body-length warning ceiling is 40,000 characters.

## Steps

- [ ] Schemas and lint, with tests.
- [ ] Web types, renderers, messages in five locales.
- [ ] Structured data.

## How to verify

`uv run pytest tests/test_guides*.py`; `npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web`.

## Notes

PR #2103 (open, 2026-11-14) also edits `apps/web/lib/structured-data.ts`; check it before touching that file.
