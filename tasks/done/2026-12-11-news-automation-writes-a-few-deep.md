---
id: 2026-12-11-news-automation-writes-a-few-deep
title: News automation writes a few deep stories a day and marks the rest as briefs
status: done
priority: P1
area: api
owner: claude-fable-5-2-news-depth
claimed_at: 2026-12-11T00:02:28Z
created_at: 2026-12-11T00:00:46Z
completed_at: 2026-12-11T00:29:40Z
branch: claude/ai-tech-news-content-a8d027
depends_on: []
scope:
  - apps/api/app/news_automation/tiering.py
  - apps/api/app/news_automation/related.py
  - apps/api/app/news_automation/ai.py
  - apps/api/app/news_automation/pipeline.py
  - apps/api/app/news_automation/policy.py
  - apps/api/app/news_automation/models.py
  - apps/api/app/news_automation/schemas.py
  - apps/api/migrations/versions/0152_news_candidate_tier.py
  - apps/api/tests/test_news_tiering.py
  - apps/api/tests/test_news_ai.py
  - apps/api/app/news_automation/service.py
  - apps/api/app/news_automation/settings_cli.py
  - apps/api/tests/test_news_settings_cli.py
  - apps/api/tests/test_news_automation_settings_models.py
  - apps/api/tests/test_migration_0152_news_candidate_tier.py
  - docs/news-automation.md
---

# News automation writes a few deep stories a day and marks the rest as briefs

## Why

Automated news reads as a rewrite of one vendor page. `WRITER_INSTRUCTIONS` (`news_automation/ai.py`) sets no
length floor and says "use nothing else", the scanner only adds pages the article itself links to on other
enabled sources, and the verifier and editor can only cut. The owner called it thin and short.

Owner decisions on 2026-12-11 (plan: benchmark kocpc.com.tw and maplefeather.com, prepare the third
YouTube channel @MokaairAI): hands-on tests and real screenshots are allowed again; news is tiered (3-5 deep
stories a day, the rest are briefs); news images come from the source's own picture and auto charts, and an
AI image is the last resort. Measured that day: automated news about 1,500 characters with no visible image;
680 of 688 AI/tech articles carry exactly one in-body image; maplefeather runs 15,000-33,000 characters with
4-10 tables per article.

## Definition of done

- [x] Each candidate carries a tier, `brief` or `deep`; at most N deep per vertical per day (setting; default AI 3, tech 2, crypto 0).
- [x] A deep story is written from at least two independent sites, is 3,000-5,000 characters, and has the sections: what happened, background, comparison table, how a reader in Taiwan can use it, what is still unknown, what to watch.
- [x] A deep draft that misses the gates is rewritten once with the reasons, then falls back to a brief; a brief has an 800-character floor.
- [ ] The public article exposes the tier so the site and the video worker can tell them apart. Not done: see Notes.

## Steps

- [x] Migration 0152: `news_candidates.tier`, settings for the daily deep caps.
- [x] `tiering.py`: score and choose deep candidates (pure function over title, source kind, evidence, today's count).
- [x] `related.py`: gather 2-6 pages from other sites (recent candidates and evidence of the same story), plus site history from `duplicates`.
- [x] `DEEP_WRITER_INSTRUCTIONS` and the tier-aware gates in `policy.hard_policy_problems`.
- [x] Tests, and `docs/news-automation.md`.

## How to verify

`cd apps/api && uv run pytest tests/test_news_tiering.py tests/test_news_ai.py tests/test_news_pipeline.py tests/test_news_policy.py`,
then ruff and mypy. After deploy: shadow five deep stories and read them before turning auto-publish on for the tier.

## Notes

- Draft PR #2061 (codex, 2026-11-10, never merged) adds `news_automation/supplemental.py` and `freshness.py` for
  "reader value". Read it before writing `related.py`; do not merge it wholesale (it is +32k lines and a month behind main).
- Four older tickets hold parts of `news_automation` (`fetch.py`, `sources.json`, two with wider scope from October).
  This ticket's scope avoids `fetch.py`, `scanner.py` and `sources.json`.
- Claimed with `--force` on 2026-12-11: the three tickets the tool named (`2026-10-11-news-fetcher-is-refused-by-cloudflare`,
  `2026-10-29-news-automation-drafts-notable-new-ai`, `2026-10-29-news-automation-reads-taiwan-tech-media`) shipped in
  PR #1516 (merged 2026-10-15) and PR #1917 (merged 2026-10-29) and were never closed; no worktree or open PR holds them.
- Built differently from the plan in four places, on purpose:
  - Deep candidates are chosen by a deterministic score over the stored evidence
    (`tiering.deep_score`), not by a judge-model call: it costs nothing, and it can be tested.
  - Related pages come from other candidates' stored evidence (`related.gather_related`), not
    from new fetches, so `fetch.py` and `scanner.py` are untouched. The other outlets' versions
    of a story were already in the table, closed as duplicates.
  - The length floors are not in `policy.hard_policy_problems`: that runs per locale and on old
    saved bundles, where a character floor for Traditional Chinese would refuse English text
    and September's drafts. They live in `tiering.draft_shortfalls` and steer one rewrite.
  - The whole feature sits behind `deep_enabled`, off by default, including the brief floor;
    with it off the existing pipeline tests pass unchanged.
- Dropped: converting prices to TWD (no rate source the verifier could check) and linking the
  site's earlier stories (a translated article would link to the zh-TW page). Both are in the
  writer's rules as "never convert a currency" and left for a later ticket.
- Not done: the tier is not on the public article or the admin settings page. `featured` was
  considered as the public marker and rejected, because it reorders the whole /life listing.
- After deploy: run `settings_cli` dry run, turn the switch on with the owner's go-ahead, read
  the first five deep stories, and check `news_evidence_changed` holds do not pile up.
