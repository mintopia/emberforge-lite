# Group interactions: create, ungroup, drag in/out, move as a unit, delete

Type: feature
Status: resolved
Needs: 05 (and 03 for clipboard interplay)

## Confirmed design

- **Create**: a Group button on the existing multi-select actions panel +
  Ctrl+G. The new Group lands at the topmost selected member's slot in the
  main stack; members keep their relative order inside it. Grouping a
  selection that includes a grouped member pulls it from its old Group
  (one-level rule).
- **Ungroup**: Ctrl+Shift+G / inspector action — splices children back into
  the main stack at the Group's slot, in order. Non-destructive.
- **Delete**: deleting a Group deletes it and every child — after an
  in-app modal confirmation (the existing dialog idiom, Enter/Space
  confirms).
- **Canvas (OBS model)**: clicking a grouped Object selects that Object
  directly, exactly as ungrouped. Selecting the Group's *row* selects the
  unit: move/nudge as one (Walls/Doors sit out of translation, standing
  ruling), toggles apply to the Group's own axes.
- **List drag**: dragging a row into a Group inserts at the drop position in
  its children; dragging out splices into the main stack at the drop
  position. Collapsed Groups accept drops (append at top of their stack).
- **Clipboard**: copying a Group copies it whole; pasted Group arrives
  unlocked, children keep their own state (ticket 03).
