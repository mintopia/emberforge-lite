# Groups are a one-level nested stack; the map picks members, the list picks the Group

A Group is a new Object type whose `children` is an ordered array of Objects —
a stack within the stack. The Group occupies one slot in `scene.objects[]`
(that slot is its "z"), and its members' order within `children` orders them
inside it, so the array-order stacking rule of ADR-0007 extends unchanged:
render walks the main stack and, at a Group, walks its children in place.
There are no numeric z-index values anywhere, before or after.

Three deliberate boundaries:

- **One level only.** A Group never contains a Group, Fog, or the Camera.
  This keeps override resolution a single hop (group setting → member
  setting), keeps the object list two levels deep, and keeps drag-in/drag-out
  a splice between exactly two stacks. Arbitrary nesting was considered and
  rejected as organizational power the table doesn't need at the cost of
  chain-walk overrides and subtle drop targets. It can be added later without
  breaking this schema; removing it later would break scenes.
- **The OBS model, not the Figma model.** Clicking a grouped Object on the
  map selects that Object directly, exactly as if it were ungrouped; the
  Group is picked only by its list row (which grabs all members as one unit
  for move/toggle/delete). Grouping is list organization and shared axes,
  not a canvas selection unit. The rejected alternative — click selects the
  Group, double-click drills in — makes every mid-session tweak a two-step.
- **Overrides are restrictive-wins.** A locked / DM-only / hidden Group
  imposes that on every member; an unlocked / Shared / visible Group defers
  to each member's own setting. The Shared override simply has nothing to
  attach to on Wall and Door members (no Shared axis, ADR-0010).

Consequences worth naming: deleting a Group deletes its members (after a
modal confirmation) — Ungroup is the non-destructive dissolve, splicing
children back into the main stack at the Group's slot; a member's *effective*
lock/share/visibility is now a two-place function (member + group), so every
render and hit-test site must resolve through the Group rather than read the
member's flags raw; and standing rulings survive grouping — Walls and Doors
still sit out of group-move translation (2026-07-21 ruling), so dragging a
Group moves everything except them.
