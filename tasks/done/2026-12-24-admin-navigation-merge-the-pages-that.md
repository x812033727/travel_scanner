---
id: 2026-12-24-admin-navigation-merge-the-pages-that
title: Admin navigation: merge the pages that are one component, 24 items to 18
status: done
priority: P2
area: web
owner: claude-cloud-blissful-noether
claimed_at: 2026-12-24T17:54:22Z
created_at: 2026-12-24T14:17:29Z
completed_at: 2026-12-24T18:52:10Z
branch: claude/blissful-noether-4pcrqc
depends_on: []
scope:
  - apps/api/app/admin/operations_schemas.py
  - apps/api/app/admin/operations_service.py
  - apps/api/tests/test_admin_operations.py
  - apps/web/app/globals.css
  - apps/web/components/admin-access-state.tsx
  - apps/web/components/admin-catalog-review-panel.tsx
  - apps/web/components/admin-domain-workspaces.test.tsx
  - apps/web/components/admin-foods-workspace.tsx
  - apps/web/components/admin-hotspots-workspace.tsx
  - apps/web/components/admin-nav.tsx
  - apps/web/components/admin-nav.test.tsx
  - apps/web/components/admin-shell.tsx
  - apps/web/components/admin-video-settings.test.tsx
  - apps/web/components/admin-shell.test.tsx
  - apps/web/components/travel-services/admin.tsx
  - apps/web/components/travel-services/hotel-admin.test.tsx
  - apps/web/e2e/admin-domains.spec.ts
  - apps/web/e2e/admin-operations.spec.ts
  - apps/web/e2e/site-pages.spec.ts
  - apps/web/e2e/admin-operations-full-stack.spec.ts
  - apps/web/lib/admin-hotels-copy.ts
  - apps/web/lib/admin-operations.ts
  - apps/web/lib/admin-operations.test.ts
  - apps/web/lib/admin-operations-copy.ts
  - apps/web/messages/en/admin.json
  - apps/web/messages/ja/admin.json
  - apps/web/messages/ko/admin.json
  - apps/web/messages/zh-CN/admin.json
  - apps/web/messages/zh-TW/admin.json
  - tools/e2e-runtime-api.mjs
  - docs/admin-operations-center.md
  - docs/ui-text-overrides.md
  - docs/videos/long-form/review.json
  - docs/videos/long-form/review.md
  - .agents/skills/backend-conventions/SKILL.md
  - .agents/skills/backend-conventions/references/admin-pages.md
  - .claude/skills/backend-conventions/SKILL.md
---

# Admin navigation: merge the pages that are one component, 24 items to 18

## Why

Phase 4 of the admin plan (owner, 2026-12-24: the admin is cluttered and too complicated). The
sidebar has 24 items, and several are one component under different names.

## Definition of done

- [x] 飯店, 旅遊服務 and 合作夥伴 are one sidebar entry, 飯店與旅遊服務, and tabs of each other
      (all three render `travel-services/admin.tsx` with a different `workspace`).
- [x] Provider 與金鑰, 系統設定 and 版面管理 are one entry, 設定, with the three as tabs (all
      three render `AdminSettingsPanel` with a different `scope`).
- [x] 前台文案 and 網站資訊 are one entry, 網站內容.
- [x] 寵物友善 is a tab under 社群, beside 社群管理.
- [x] 內容審核 leaves the sidebar: the AI 審核 sections of 景點 and 美食 link to it under the
      name its page has, AI 工作紀錄, and it links back to both.
- [x] Old addresses keep working, and nav labels and page titles agree (Provider 與金鑰 is
      API 與供應商設定, 內容審核 is AI 工作紀錄, 旅遊服務 is 其他旅行服務, 合作夥伴 is
      合作夥伴與品牌). The addresses do not redirect, because they did not change: see Notes.
- [x] 25 sidebar entries (24 and 雲端硬碟) become 18.

## Steps

- [x] The API registry and the web fallback carry `menu` and `hidden`; the sidebar groups by
      menu and the shell draws the tabs.
- [x] The four registrations (`NAVIGATION_REGISTRY`, `fallbackAdminNavigation`, `admin-nav.tsx`,
      five locales) and the e2e lists (`OWNER_NAVIGATION`, `ROLE_NAVIGATION`, `ADMIN_PAGES`,
      `tools/e2e-runtime-api.mjs`).
- [x] One change for all five merges instead of one pull request each: they are one mechanism
      and five registry rows, so splitting would have shipped the mechanism five times.

## How to verify

```bash
npm run lint:web && npm run check:i18n && npm run typecheck:web && npm run test:web
cd apps/api && uv run pytest tests/test_admin_operations.py
cd apps/web && npx playwright test e2e/admin-operations.spec.ts e2e/admin-domains.spec.ts e2e/site-pages.spec.ts
```

## Notes

- Decision (2026-12-24): the pages were not moved onto one address. Each workspace already owns
  `?tab=` and `?section=` with its own meanings, its own old-bookmark table and, for hotels, a
  draft kept per address, and the app, the tests and the docs link to these addresses by name.
  One address would have needed a redirect for every old link and a second meaning for `tab`.
  Instead a registry row may name a `menu`: rows with the same menu are one sidebar entry
  (where the first of them is, with their waiting counts added) and the shell draws them as a
  row of link tabs above the page. A row may be `hidden`: allowed, not listed, reached by links.
  What the owner sees is 18 entries and tabs; what a bookmark sees is nothing new.
- The API still returns every page, so an older web build during a deploy shows the old 25
  entries rather than losing access, and `canAccessAdminPath` is unchanged.
- Pages of one menu must be adjacent, in one group and under one capability in the registry;
  `test_the_sidebar_has_eighteen_entries_and_every_page_keeps_its_address` holds that. A menu a
  role sees one page of is shown as that page, under the page's own name.
- 合作夥伴 moved from 營運 to 內容, and API 與供應商設定 and 版面管理 from 營運 to 系統, to sit with
  the rest of their menus.
- The sidebar labels come from `messages/*/admin.json` `navigation.*` only. The five-locale
  table in `admin-operations-copy.ts` is gone; the catalog entries that had gone stale (會員與次數
  for 使用者, 景點候選審核 for 景點, Gemini 目錄審核 for the review log) now say what the sidebar
  said. The video settings notice that names the users page reads it from the same key.
- The row of buttons in the hotel, services and partners workspaces that led to the other two
  is removed: the tabs are that row. The unsaved-settings guard of the hotel workspace listens
  for any link in the document, so it holds for the tabs (`hotel-admin.test.tsx`).
- The sidebar search finds a menu by the name of a page in it. It still does not find the tabs
  inside a page: `2026-12-24-admin-sidebar-search-find-the-tabs`.
- The forbidden screen's button is named after the overview and opens the home page:
  `2026-12-24-admin-forbidden-screen-the-button-that`.
- `e2e/site-pages.spec.ts` reached 網站資訊 by a sidebar link; it now uses the command list, where
  a tab is listed as "Site content · Site information".
- Capabilities did not differ inside any of the five menus, so no tab had to be hidden by role.
