# Group core: the Object type, overrides, and the nested list

Type: feature
Status: resolved

User request (2026-07-22): OBS-style grouping — select multiple items, group
under a nameable folder with its own lock/share/visible that override
per-item restrictively; own slot in the main stack, members ordered within;
collapsible. Full model in **ADR-0011**.

## Confirmed design

- Schema: `{ id, type: 'group', name, visible, shared, locked,
  children: [Object…] }` — one slot in `scene.objects[]`, children ordered
  within (array order is the only z, per ADR-0007). One level: a Group never
  contains a Group, Fog, or the Camera. Store rejects nesting.
- **Effective axes** resolve restrictive-wins: group locked/hidden/DM-only
  imposes on every member; group unlocked/visible/Shared defers to the
  member. Shared has nothing to attach to on Wall/Door members. Every render
  and hit-test site (both views, lighting/occlusion included) must use the
  resolved value — a hidden Group's Closed Door blocks nothing; a hidden
  Group's Light emits nothing.
- Object list: Group row with folder icon, name, and the standard
  show/hide, share, lock buttons; collapse/expand chevron (collapse state is
  view-local, remembered per scene — ticket 08); children indent beneath in
  stack order.
- Group inspector panel: rename + the three toggles.
- Renders as its children painted contiguously at the Group's slot; the
  Group itself draws nothing on canvas.

## Notes

- Store/normalize: migrate-safe (scenes without groups unchanged); fresh ids
  on paste (03) must recurse into children.
