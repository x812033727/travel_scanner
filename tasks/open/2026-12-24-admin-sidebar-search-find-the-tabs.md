---
id: 2026-12-24-admin-sidebar-search-find-the-tabs
title: Admin sidebar search: find the tabs inside a page, as its placeholder says
status: open
priority: P3
area: web
owner:
claimed_at:
created_at: 2026-12-24T18:28:20Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/components/admin-nav.tsx
  - apps/web/components/admin-shell.tsx
---

# Admin sidebar search: find the tabs inside a page, as its placeholder says

## Why

The search field at the top of the admin sidebar has the placeholder 「輸入頁面、分頁或操作名稱…」
("Type a page, section, or action…"). It finds a sidebar entry by its name and, since
`2026-12-24-admin-navigation-merge-the-pages-that`, by the name of a page inside a menu
(typing 寵物 shows 社群). It does not find the tabs inside a page (景點 → 審核 → AI 審核) or any
action, and the Cmd/Ctrl-K command list in `admin-shell.tsx` is a second search with its own
list: every page plus four hand-written deep links (`deepLinks`, with labels in five languages
in the component).

## Definition of done

- [ ] One list of destinations feeds both searches, so they find the same things.
- [ ] Either the list includes the tabs of the workspaces (hotspots, foods, hotels, videos, news,
      drive), or the placeholder stops promising tabs and actions.
- [ ] Selecting a page inside a menu from the sidebar search opens that page, not the first page
      of the menu.

## Steps

- [ ] Move `deepLinks` out of `admin-shell.tsx` into the message catalog and a shared list.
- [ ] Decide where a workspace declares its tabs so the list can be built without mounting it
      (`hotspotWorkspace` and `foodWorkspace` are already exported configs).

## How to verify

```bash
cd apps/web && npx vitest run components/admin-nav.test.tsx components/admin-shell.test.tsx
```

## Notes

- The sidebar search lives in `AdminNav`, the command list in `AdminShell`; both read
  `visibleAdminNavigation(bootstrap)`.
