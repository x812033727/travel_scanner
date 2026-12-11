---
id: 2026-12-11-turn-deep-news-stories-on-in
title: Turn deep news stories on in production and show the tier on the site
status: open
priority: P1
area: api
owner:
claimed_at:
created_at: 2026-12-11T00:29:35Z
completed_at:
branch:
depends_on:
  - 2026-12-11-news-automation-writes-a-few-deep
scope:
  - apps/api/app/guides/service.py
  - apps/web/components/admin-news-workspace.tsx
  - apps/web/lib/admin-news.ts
---

# Turn deep news stories on in production and show the tier on the site

## Why

Deep news stories (migration 0152, `docs/news-automation.md` "Deep stories and briefs") ship
switched off, and nothing public says whether a story is deep or a brief. The owner asked for
deeper news on 2026-12-11; until the switch is on, production writes exactly what it wrote before.

## Definition of done

- [ ] After a deploy the owner approved, `settings_cli --deep-enable` is applied with the owner's go-ahead.
- [ ] The first five deep stories are read with the owner before auto-publish is left unattended.
- [ ] The admin news settings page has the switch and the three daily allowances.
- [ ] The public article and lists mark a brief as a brief, and the daily video brief can read the tier.

## Steps

- [ ] Deploy, dry run, apply.
- [ ] Read five stories; count `news_evidence_changed` holds on deep stories for a week.
- [ ] Admin controls; public tier field and badge.

## How to verify

`python -m app.news_automation.settings_cli` shows `deep_enabled: true`; `news_pipeline_runs` has `tier` runs with `"tier": "deep"`.

## Notes

`featured` must not be used as the public marker: it reorders the whole /life listing.
