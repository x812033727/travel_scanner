---
id: 2026-12-03-add-google-ads-scripts-cloud-bridge
title: Add Google Ads Scripts Cloud Bridge snapshot sync and guardrail command queue (PR 2)
status: done
priority: P2
area: api
owner: antigravity
claimed_at: 2026-12-03T08:04:01Z
created_at: 2026-12-03T08:02:23Z
completed_at: 2026-12-03T08:10:00Z
branch: feat/video-ads-cloud-bridge-pr2
depends_on: []
scope:
  - apps/api/app/video_ads
  - apps/api/migrations/versions/0150_video_ads_cloud_bridge.py
  - apps/api/tests/test_video_ads_bridge.py
  - apps/web/app/api/video/ads
---

# Add Google Ads Scripts Cloud Bridge snapshot sync and guardrail command queue (PR 2)

## Why

Enable 100% cloud-automated Google Ads reporting and guardrail-enforced campaign mutations (`set_status`, `set_budget`, `set_end_date`) without waiting for GCP Explorer Access review, using an hourly Google Ads Script Cloud Bridge pushing snapshots and executing approved queued commands via `Bearer mkv_...`.

## Definition of done

- [x] Migration `0150_video_ads_cloud_bridge.py` creates `video_ads_snapshots` and `video_ads_commands`.
- [x] `POST /api/v1/video/ads/bridge/sync` upserts live snapshots, processes execution acks, and enforces Kill Switch before dispatching pending commands.
- [x] `GET /campaigns`, `GET /commands`, `POST /campaigns/{customer_id}/{campaign_id}/status|budget|end-date`, and `POST /commands/{id}/cancel` enforce `ads_read_access` / `ads_operate_access`, Kill Switch, and single/total daily budget hard caps (including pending commands).

## Steps

- [x] Add migration `0150_video_ads_cloud_bridge.py`, models, schemas, `bridge.py`, router endpoints, and `test_video_ads_bridge.py`.
- [x] Extend `apps/web/app/api/video/ads/[...path]/route.ts` and `route.test.ts` for GET/POST Cloud Bridge routes.

## How to verify

- `cd apps/api && uv run alembic heads && uv run ruff check . && uv run mypy app && uv run mypy tests/test_video_ads_bridge.py && uv run pytest tests/test_schema.py tests/test_migration_sql_dialect.py tests/test_video_ads.py tests/test_video_ads_bridge.py -q`
- `npm run lint:web && npm run typecheck:web && npm run check:i18n && npm run check:tasks`
- `cd apps/web && npx vitest run app/api/video/ads/route.test.ts`

## Notes

- Double Kill Switch enforcement: mutations with `dry_run=false` are refused with `403` when `autopilot_enabled=false`, AND `bridge/sync` returns `pending_commands=[]` when `autopilot_enabled=false`.
- Paired Google Ads Script saved in Drive SSOT: `scripts/cloud-bridge-guardrail.js`.
