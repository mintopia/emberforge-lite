# 06 — Segment-to-Door conversion: click a wall segment, get a Door

Type: task
Status: ready-for-agent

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

- [ ] Converting an edge of a closed rectangle yields one open 4-point chain
      plus a Closed Door; the room's lighting is unchanged until the Door
      opens
- [ ] Mid-segment conversion of an open chain yields two Walls with correct
      identity survival; end-segment and 2-point-wall cases behave as above
- [ ] Locked walls: no highlight, no conversion
- [ ] Delete the Door, bridge the gap with the Wall tool → one fused Wall
      again; split core covered by `node --test`
