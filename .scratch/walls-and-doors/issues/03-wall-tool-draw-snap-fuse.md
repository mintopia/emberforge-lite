# 03 — Wall tool: drawing gestures, endpoint snapping, fusing

Type: task
Status: ready-for-agent

The DM picks the new Wall tool and traces a dungeon: click by click, closing
loops with a double-click, and healing a gapped wall by drawing a bridge that
fuses the pieces back into one Object.

- New toolbar tool (own group placement per existing tool conventions).
- Gestures: click places a vertex; double-click places the final vertex and
  closes the loop back to the start; clicking the start vertex also closes;
  **Enter** finishes as an open chain; **Escape** cancels the in-progress
  wall. Minimum 2 points open / 3 closed — finishing below minimum cancels.
- **Shift** snaps the pending vertex to grid intersections (Measurement grip
  convention).
- **Endpoint snapping**: clicks within ~10 *screen* pixels of an open wall
  end (or a Door endpoint, once Doors exist) snap to it exactly, with a
  visible snap affordance before commit.
- **Fusing at draw-finish only**: an end landing on another wall's open end
  fuses the chains into one Wall — the older wall (earlier in the stack)
  keeps id/name/axes, the newer piece is absorbed. Both ends landing on the
  two open ends of the *same* wall closes it (`closed:true`). Endpoint-to-
  endpoint only — mid-segment contact (T-junction) stays a separate Object.
  Locked walls never merge. Fuse logic lives in the pure core with tests.
- Live preview while drawing: placed segments plus a rubber-band to the
  cursor, in wall colour.
- If ticket 02 has landed, occlusion updates live as walls are finished.

Blocked by: 01 — Wall Object core.

Done when:

- [ ] Draw open chains and closed loops with every gesture (double-click,
      click-start, Enter, Escape); sub-minimum finishes cancel cleanly
- [ ] Shift-snap to grid and ~10px endpoint snap both work at any zoom
- [ ] Bridging the two open ends of a gapped wall yields ONE Wall with the
      older wall's id and name; bridging both ends of the same wall closes it
- [ ] T-junction draw stays separate; a Locked wall is never modified by a
      fuse; fuse core covered by `node --test`
