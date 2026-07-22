# 10 — Open Doors swing: state legible at any zoom

Type: task
Status: resolved

Jess's table report (2026-07-22): "Need to be able to distinguish closed and
open doors." Ticket 05 shipped Open as the same amber segment gapped into
dashes — verified illegible in play: at table zoom a door is a ~10-screen-px
tick, and solid-vs-dashed is no distinction at all at that size. Both states
read as identical amber ticks across all 16 doors of Icespire Hold.

The fix is the battle-map convention — **state reads by shape, not stroke
pattern**:

- **Closed**: unchanged — the solid amber bar sealing the gap.
- **Open**: the leaf swings 90° off the frame around the first point (the
  hinge), full door length, solid amber — a tick sticking *out of* the wall
  line, unmistakable even at fit-to-screen zoom. The frame segment stays as
  a faint dashed ghost (opacity .45) across the gap, so the doorway itself —
  the grabbable, double-clickable body — keeps its place on the map.
- Which side the leaf swings is pure chrome (always the segment's left);
  occlusion only ever reads the frame segment, and the `door-hit` pick
  surface never covers the leaf.

Done when:

- [x] Open and Closed doors distinguishable at fit-to-screen zoom on a real
      scene (verified on the Icespire Hold sandbox copy, before/after)
- [x] Leaf geometry pure in `door.js` (`doorLeafD`), presentation in CSS;
      Closed markup byte-identical to before
- [x] Double-press toggle and chip still flip state; the leaf appears and
      dies with `is-open` live over the WebSocket
- [x] Tests pin the leaf: swung 90° about the hinge when open, absent when
      closed
