# Object list type filter: an icon row of independent toggles

Type: feature
Status: resolved

User request (2026-07-22): "Ability to apply a filter to the item list based
on type (icons at the top to use for the filtering — matching the icon each
item type has in the list)."

## Confirmed design

- Icon row at the top of the object list, one icon per Object type, reusing
  the row icons (Overlay cloud, Text, Drawing pen, Measurement, Light flame,
  Wall, Door — and the Group folder once 05 lands).
- **Independent toggles**: none lit = show everything (default); one lit =
  only that type; several lit = union.
- List-only — the canvas never changes. Pinned Camera and Fog rows are never
  filtered.
- Group rows show whenever any child matches the active filter; children
  inside groups filter like top-level rows.
- The active state must be loud (the filter is remembered per scene, ticket
  08 — a quiet filter reads as "my objects vanished").
