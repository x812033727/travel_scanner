---
id: 2026-12-02-add-google-ads-automation-oauth-card
title: Add Google Ads automation OAuth card, Ads token scopes, and read-only YouTube picks API (PR 1)
status: done
priority: P2
area: api
owner: antigravity
claimed_at: 2026-12-02T10:05:45Z
created_at: 2026-12-02T08:55:19Z
completed_at: 2026-12-02T10:22:13Z
branch: feat/video-ads-automation-pr1
depends_on: []
scope:
  - apps/api/app/video_ads
  - apps/api/migrations/versions/0149_video_ads_automation.py
  - apps/api/tests/test_video_ads.py
  - apps/web/app/api/admin-video-ads
  - apps/web/app/api/video/ads
  - apps/web/components/admin-video-ads.tsx
  - apps/web/components/admin-video-ads.test.tsx
  - apps/web/lib/video-ads-copy.ts
  - apps/web/lib/video-ads-messages
---

# Add Google Ads automation OAuth card, Ads token scopes, and read-only YouTube picks API (PR 1)

## Why

Enable zero-local-PC Google Ads & multi-channel YouTube automation by storing Google OAuth secrets encrypted in the admin backend (`video_ads_connections`) and exposing scoped `/api/video/ads/*` proxy endpoints authenticated by existing `video_tool_tokens` (`mkv_...`).

## Definition of done

- [x] Migration `0149_video_ads_automation.py` adds `ads_read_access` / `ads_operate_access` to `video_tool_tokens` and creates `video_ads_connections` + `video_ads_audit_logs`.
- [x] `/admin/videos?tab=settings` renders the Google Ads Automation card with Web OAuth PKCE link/verify/unlink and server-side guardrails (Kill Switch, daily caps, country allowlist, min publish date).
- [x] `/api/video/ads/health`, `/channels/picks`, and `/audit-logs` enforce `ads_read_access` and never return secrets.

## Steps

- [x] Add Alembic migration `0149_video_ads_automation.py` and `apps/api/app/video_ads/` backend modules + unit tests.
- [x] Add Next.js BFF OAuth + tool proxy routes, 5-locale copy JSONs, `AdminVideoAdsCard`, and `VideoToolTokens` Ads scope checkboxes + unit tests.

## How to verify

- `cd apps/api && uv run ruff check . && uv run mypy app && uv run mypy tests/test_video_ads.py && uv run pytest tests/test_schema.py tests/test_migration_sql_dialect.py tests/test_video_ads.py tests/test_video_flow_mcp.py tests/test_video_speech.py -q`
- `npm run lint:web && npm run typecheck:web && npm run check:i18n && npm run check:tasks`
- `cd apps/web && npx vitest run components/admin-video-ads.test.tsx components/video-tool-tokens.test.tsx components/admin-video-reviews.test.tsx app/api/admin-video-ads/route.test.ts app/api/video/ads/route.test.ts`

## Notes

- Reuses `video_tool_tokens` (`mkv_...`) rather than creating a second token system.
- Keeps UI copy in `apps/web/lib/video-ads-messages/*.json` (like `runpod-copy.ts`) so `messages/*/admin.json` SHA-256 bindings stay untouched.
- PR 2 will add Google Ads API campaign reporting & guardrail-enforced mutations once GCP Explorer Access is approved.
