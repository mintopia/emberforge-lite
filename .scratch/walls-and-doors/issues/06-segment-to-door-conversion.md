# 06 — Segment-to-Door conversion: click a wall segment, get a Door

Type: task
Status: resolved

With the Door tool, the DM hovers a wall of a closed room — the segment
lights up — and one click turns it into a Door in place: the room now has a
working entrance, and the Wall has split around it.

- Door tool + hover over a wall segment → highlight that segment (the
  "click converts *this*" affordance must be legible before commit).
- Click converts: a new Door takes the segment's two endpoints (born
  Closed, so lighting is unchanged at the moment of conversion), and the
  Wall splits (ADR-0010):
  - closed loop → **one open chain** (the loop minus that edge)
  - open chain, mid-segment → **two Walls**; the piece containing the
    original first point keeps the Wall's id/name/axes, the other piece is
    a new Object
  - open chain, end segment → the chain just shortens (no second piece)
- A 2-point wall's only segment converting leaves no wall — the Wall is
  removed, only the Door remains.
- **Locked walls refuse conversion** (conversion is an edit); hover shows no
  highlight on them.
- Deleting the Door afterwards leaves the gap — accepted known issue; the
  repair is drawing a bridging wall, which re-fuses via ticket 03. Verify
  that round-trip works end to end.
- Split logic lives in the pure core with tests.

Blocked by: 04 — Vertex editing (segment hit-testing); 05 — Door Object and
tool.

Done when:

- [x] Converting an edge of a closed rectangle yields one open 4-point chain
      plus a Closed Door; the room's lighting is unchanged until the Door
      opens
- [x] Mid-segment conversion of an open chain yields two Walls with correct
      identity survival; end-segment and 2-point-wall cases behave as above
- [x] Locked walls: no highlight, no conversion
- [x] Delete the Door, bridge the gap with the Wall tool → one fused Wall
      again; split core covered by `node --test`

## Answer

The pure half is `segmentToDoorPlan(w, segIndex)` in `door.js`: the touched
segment's endpoints become the Door, and the wall half is
`removeWallSegment`'s plan verbatim (the doorway IS a segment removal,
ticket 08's machinery) — except the sole-segment case, where removal refuses
but conversion means it: `{ op: 'remove' }`, the Door replaces the wall
outright. 8 new tests, including blocking-geometry-identical-at-conversion
and the convert → delete → bridge → fuse round trip.

Glue: under the Door tool the wall hit strokes arm via CSS
(`:not(.is-locked)`, cursor `pointer` — so a locked wall can't even hover),
the tool's pointermove resolves the touched segment (`doorConvertTarget`,
the WALL_PICK_PX pick) into a `door-convert` highlight painted in the door
preview layer (re-resolved live per paint, so an echo mid-hover repaints the
truth), and the press converts on the spot — wall update-then-add on the
socket, Door added last, born Closed so lighting cannot change.

Verified against a sandbox on :4599 with playwright-cli: rectangle → rewound
open chain + Closed Door; interior segment → split with the original id on
the head; 2-point wall → door only; locked → no highlight, pointer-events
none, click converts nothing; delete-door + bridge re-fused into the old id.
Also fixed en passant: selecting a Door under the Select tool crashed
`selectionLayer` (ticket 05 missed excluding `door` from the rotation arm,
and `rotationPivot` read an `origin` a Door doesn't have) — Doors never
rotate, same ruling as Walls.
