---
id: 2026-12-24-admin-video-pools-cores-e2e-fails
title: admin-video-pools-cores e2e fails locally and is not in CI: its fixture does not serve drive-sync
status: open
priority: P3
area: web
owner:
claimed_at:
created_at: 2026-12-24T14:17:27Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/e2e/admin-video-pools-cores.spec.ts
  - .github/workflows/ci.yml
---

# admin-video-pools-cores e2e fails locally and is not in CI: its fixture does not serve drive-sync

## Why

`apps/web/e2e/admin-video-pools-cores.spec.ts` fails on a clean checkout (seen 2026-12-24 on the
built app, desktop project): the page logs two 404s, and the spec's guard refuses any browser
error. The pools tab reads `GET /admin/video-pools/drive-sync` since 2026-12-06
(`apps/web/components/admin-video-pools.tsx`), and the spec's route handler only answers
`/api/travel/admin/video-pools`; everything else falls through to `tools/e2e-runtime-api.mjs`,
which has no pools routes. Nobody noticed because the spec is not in the list
`.github/workflows/ci.yml` runs.

## Definition of done

- [ ] The spec passes on both projects with the drive-sync read answered by its fixture.
- [ ] It runs in CI, or the ticket says why it should stay local-only.

## Steps

- [ ] Answer `/api/travel/admin/video-pools/drive-sync` in the spec's route handler.
- [ ] Add the spec to the CI list (a workflow change).

## How to verify

```bash
cd apps/web && npm run build && PLAYWRIGHT_SERVE_BUILD=true npx playwright test e2e/admin-video-pools-cores.spec.ts
```

## Notes

- Not caused by the tab removal: the failing requests are the pools tab's own.
