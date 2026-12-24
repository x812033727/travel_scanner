---
id: 2026-12-24-admin-navigation-merge-the-pages-that
title: Admin navigation: merge the pages that are one component, 24 items to 18
status: open
priority: P2
area: web
owner:
claimed_at:
created_at: 2026-12-24T14:17:29Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/lib/admin-operations.ts
  - apps/web/lib/admin-operations-copy.ts
  - apps/web/components/admin-nav.tsx
  - apps/api/app/admin/operations_service.py
  - apps/api/tests/test_admin_operations.py
---

# Admin navigation: merge the pages that are one component, 24 items to 18

## Why

Phase 4 of the admin plan (owner, 2026-12-24: the admin is cluttered and too complicated). The
sidebar has 24 items, and several are one component under different names.

## Definition of done

- [ ] 飯店, 旅遊服務 and 合作夥伴 are one page (all three render `travel-services/admin.tsx` with
      a different `workspace`).
- [ ] Provider 與金鑰, 系統設定 and 版面管理 are one 設定 page with tabs (all three render
      `AdminSettingsPanel` with a different `scope`).
- [ ] 前台文案 and 網站資訊 are one 網站內容 page.
- [ ] 寵物友善 is a tab of 社群管理.
- [ ] 內容審核 leaves the sidebar: the same panel is the AI 審核 section of 景點 and 美食.
- [ ] Old addresses redirect; nav labels and page titles agree (today: Provider 與金鑰 /
      API 與供應商設定, 內容審核 / AI 工作紀錄, 旅遊服務 / 其他旅行服務).
- [ ] 24 items become 17, or 18 with the 雲端硬碟 page of
      `2026-12-24-admin-drive-page-backup-state-rules`.

## Steps

- [ ] One merge per pull request, each with its redirects and the four registrations
      (`NAVIGATION_REGISTRY`, `fallbackAdminNavigation`, `admin-nav.tsx`, five locales) and the
      e2e lists (`OWNER_NAVIGATION`, `ROLE_NAVIGATION`, `ADMIN_PAGES`, `tools/e2e-runtime-api.mjs`).

## How to verify

```bash
npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web
cd apps/api && uv run pytest tests/test_admin_operations.py
cd apps/web && npx playwright test e2e/admin-operations.spec.ts e2e/admin-domains.spec.ts
```

## Notes

- The labels the sidebar shows come from `apps/web/lib/admin-operations-copy.ts`;
  `messages/*/admin.json` `navigation.*` is only the fallback, and several of its entries are
  stale. Fix or remove them in the same change.
- The sidebar search and the Cmd/Ctrl-K palette in `admin-shell.tsx` are two searches; the
  sidebar one filters page labels only although its placeholder promises tabs and actions.
- Capabilities differ between merged pages (`content.read` for 合作夥伴 and 飯店,
  `settings.read` for the settings pages): a merged page must still hide the tabs a role cannot read.
