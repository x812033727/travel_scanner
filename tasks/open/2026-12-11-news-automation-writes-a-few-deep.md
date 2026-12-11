---
id: 2026-12-11-news-automation-writes-a-few-deep
title: News automation writes a few deep stories a day and marks the rest as briefs
status: in-progress
priority: P1
area: api
owner: claude-fable-5-2-news-depth
claimed_at: 2026-12-11T00:02:28Z
created_at: 2026-12-11T00:00:46Z
completed_at:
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

- [ ] Each candidate carries a tier, `brief` or `deep`; at most N deep per vertical per day (setting; default AI 3, tech 2, crypto 0).
- [ ] A deep story is written from at least two independent sites, is 3,000-5,000 characters, and has the sections: what happened, background, comparison table, how a reader in Taiwan can use it, what is still unknown, what to watch.
- [ ] A deep draft that misses the gates is rewritten once with the reasons, then falls back to a brief; a brief has an 800-character floor.
- [ ] The public article exposes the tier so the site and the video worker can tell them apart.

## Steps

- [ ] Migration 0152: `news_candidates.tier`, settings for the daily deep caps.
- [ ] `tiering.py`: score and choose deep candidates (pure function over title, source kind, evidence, today's count).
- [ ] `related.py`: gather 2-6 pages from other sites (recent candidates and evidence of the same story), plus site history from `duplicates`.
- [ ] `DEEP_WRITER_INSTRUCTIONS` and the tier-aware gates in `policy.hard_policy_problems`.
- [ ] Tests, and `docs/news-automation.md`.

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
