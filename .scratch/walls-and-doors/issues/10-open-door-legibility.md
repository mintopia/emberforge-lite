# 10 — Open Doors legible at any zoom: ghost line + door marker

Type: task
Status: resolved

Jess's table report (2026-07-22): "Need to be able to distinguish closed and
open doors." Ticket 05 shipped Open as the same amber segment gapped into
dashes — verified illegible in play: at table zoom a door is a ~10-screen-px
tick, and solid-vs-dashed is no distinction at all at that size. Both states
read as identical amber ticks across all 16 doors of Icespire Hold.

First cut swung the leaf 90° off the frame (the battle-map convention);
**Jess's ruling killed it the same day: a Door isn't necessarily a rotating
door.** Her design, as shipped:

- **Closed**: unchanged — the solid amber bar sealing the gap.
- **Open**: the same segment dashed and faded hard (`opacity .15`) — an Open
  Door barely exists on the map, exactly like it does for the light math.
- **Every Door wears a marker**: a small door-in-a-circle chip at the segment
  midpoint, the light-marker idiom (counter-scaled, DM-only, hidden by the
  Walls toggle). It keeps the faded Open Door findable and pickable; its
  border echoes the header chip — solid Closed, dashed hollow Open.
- The marker is a **span carrying `data-door-id`**, not a button (the Select
  dispatcher steps aside for buttons): a press on it routes exactly like a
  press on the line under both the Select and Door tools — pick, drag moves
  the whole Door, quick double-press toggles. Locked = pointer-inert
  (row-pick only); hidden ghosts only under tools that could act.

Done when:

- [x] Open and Closed doors distinguishable at fit-to-screen zoom on a real
      scene (verified on the Icespire Hold sandbox copy: hollow dashed chip
      over an open gap vs solid chip on a solid bar)
- [x] Marker selects, drags, and double-press-toggles the Door under Select
      and Door tools with zero new gesture code (verified live in sandbox)
- [x] Walls statusbar toggle hides markers with the rest of the door chrome;
      Viewer untouched
- [x] Tests green (line presentation is CSS-only; doorSvg markup unchanged
      from ticket 05)
