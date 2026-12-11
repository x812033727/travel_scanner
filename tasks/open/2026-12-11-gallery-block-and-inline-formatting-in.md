---
id: 2026-12-11-gallery-block-and-inline-formatting-in
title: Gallery block and inline formatting in list items and table cells
status: open
priority: P3
area: web
owner:
claimed_at:
created_at: 2026-12-11T01:01:30Z
completed_at:
branch:
depends_on: []
scope:
  - apps/web/components/guides/gallery.tsx
---

# Gallery block and inline formatting in list items and table cells

## Why

Left out of the article-blocks ticket on 2026-12-11. A hands-on review wants several
screenshots side by side, and a comparison table wants a bold winner or a link in a cell.
Both change the type of fields that every published document, the translation tooling and
the admin editor already read as plain strings.

## Definition of done

- [ ] A `gallery` block draws two to six images in a grid and opens one large on click.
- [ ] List items and table cells may carry bold text and links, without changing how the 2,000 published documents read.

## Steps

- [ ] Decide the wire shape (a parallel `rich_items` field, or inline nodes) and list every reader of `items` and `rows`.
- [ ] Schema, pack lint and image file checks for gallery images.
- [ ] Web renderer, admin editor, translation tooling.

## How to verify

Component tests, and one article on desktop and a phone.

## Notes

Readers to update are listed by `grep -rn '"faq"' apps/api/app apps/web/lib apps/web/components`.
