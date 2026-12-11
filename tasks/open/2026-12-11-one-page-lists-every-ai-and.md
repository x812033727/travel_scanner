---
id: 2026-12-11-one-page-lists-every-ai-and
title: One page lists every AI and tech tutorial series by tool, goal and level
status: open
priority: P2
area: web
owner:
claimed_at:
created_at: 2026-12-11T00:00:58Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/app/[locale]/learn
  - apps/web/components/guides/learn
  - apps/web/app/[locale]/ai/page.tsx
  - apps/web/messages
---

# One page lists every AI and tech tutorial series by tool, goal and level

## Why

Seven tutorial series (Claude Code 97, Codex 60, Gemini 50, ai-workflow 18 and others) only surface as a row on
topic hubs. There is no page that answers "show me every AI tutorial" or "where do I start". The owner called the
tutorials scattered.

Owner decisions on 2026-12-11 (plan: benchmark kocpc.com.tw and maplefeather.com, prepare the third
YouTube channel @MokaairAI): hands-on tests and real screenshots are allowed again; news is tiered (3-5 deep
stories a day, the rest are briefs); news images come from the source's own picture and auto charts, and an
AI image is the last resort. Measured that day: automated news about 1,500 characters with no visible image;
680 of 688 AI/tech articles carry exactly one in-body image; maplefeather runs 15,000-33,000 characters with
4-10 tables per article.

## Definition of done

- [ ] `/learn` lists every series with lesson count, level and first lesson, and groups them by tool and by goal.
- [ ] `/ai` links to it; the page is in the sitemap and in five locales.

## Steps

- [ ] Page and components on top of `series_registry.json` and the existing series API.
- [ ] Messages, navigation entry, e2e spec.

## How to verify

`npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web`; Playwright desktop and mobile.

## Notes

Gemini keeps a second series system (`lib/guide-series.json`); list it on the page, merging the registries is a later ticket.
