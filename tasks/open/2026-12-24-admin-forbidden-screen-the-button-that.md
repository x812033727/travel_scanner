---
id: 2026-12-24-admin-forbidden-screen-the-button-that
title: Admin forbidden screen: the button that leaves is named after the overview
status: open
priority: P3
area: web
owner:
claimed_at:
created_at: 2026-12-24T18:28:19Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/components/admin-access-state.tsx
  - apps/web/lib/admin-operations-copy.ts
---

# Admin forbidden screen: the button that leaves is named after the overview

## Why

`AdminAccessState` is what the console shows a signed-in account that may not open an admin
address ("你沒有這個後台的權限"). Its one button links to `/`, the public home page, and is
labelled with the name of the admin overview (`copy.overview`, 營運總覽 / "Operations overview").
The link is right: an account with no admin capability would land on the same screen again at
`/admin`. The label is wrong: it promises a page the button does not open.

Seen while moving the sidebar labels to the message catalog
(`2026-12-24-admin-navigation-merge-the-pages-that`), which kept the label as it was.

## Definition of done

- [ ] The button on the forbidden screen says where it goes (the home page) in the five locales.
- [ ] An account that reads some admin pages but not the requested one is offered the overview
      as well, and that link opens `/admin`.

## Steps

- [ ] Decide whether the component reads the message catalog (it renders in the server layout
      and in the client `template.tsx`) or keeps the five-locale table in
      `apps/web/lib/admin-operations-copy.ts`; `npm run check:i18n` refuses new Han characters
      in `.ts` files.
- [ ] Pass the screen whether the account has any admin page, and add a test.

## How to verify

```bash
cd apps/web && npx vitest run components/admin-access-state
npx playwright test e2e/admin-operations.spec.ts -g "fail closed"
```

## Notes

- `copy.overview` exists only for this button.
