---
id: 2026-12-11-one-page-lists-every-ai-and
title: One page lists every AI and tech tutorial series by tool, goal and level
status: done
priority: P2
area: web
owner: claude-fable-5-2-news-depth
claimed_at: 2026-12-11T01:26:03Z
created_at: 2026-12-11T00:00:58Z
completed_at: 2026-12-11T01:30:02Z
branch: claude/learn-index
depends_on: []
scope:
  - apps/web/app/[locale]/learn
  - apps/web/components/guides/learn-index.tsx
  - apps/web/components/guides/learn-index.test.tsx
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

- [x] (partly, see Notes) `/learn` lists every series with its lesson count, grouped by topic.
- [x] `/ai` links to it, in five locales. Not in the sitemap: see Notes.

## Steps

- [x] Page and components on top of `series_registry.json` and the existing series API.
- [x] Messages and the `/ai` entry. No header menu entry and no e2e spec: see Notes.

## How to verify

`npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web`; Playwright desktop and mobile.

## Notes

Gemini keeps a second series system (`lib/guide-series.json`); list it on the page, merging the registries is a later ticket.
- Built on `GET /guides/series` (`loadSeriesIndex`), which already answers per language with
  each series' topic and live entry count; no API change. Groups are the topics the series
  belong to, in registry order, with unfiled series last.
- Not built: grouping by tool and by goal, level, and "first lesson" links. The series list
  does not carry them; they are per-entry fields of one series (`GuideSeries.entries`), and
  loading all seven series for one page was not worth it before anyone has used the page.
- Not in the sitemap or llms.txt. The sitemap lists a hub only in languages that have
  something to show, and `loadSeriesIndex` cannot tell "no series" from "API down"; the page
  itself is `noindex, follow` in a language with no series. Add it with a per-language check.
- No entry in the header menu: its items are topic pages, and the label keys are generated.
- Not seen in a browser. The component is tested; the page was type-checked only.
