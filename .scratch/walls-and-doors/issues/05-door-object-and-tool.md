# 05 — Door Object and tool: free-standing Doors that open and close

Type: task
Status: resolved

The DM drags a Door across a doorway gap, and the room seals: closed, it
blocks light like a wall; double-click and light floods through the opening
on both views. The hottest interaction in the feature — toggling must be
fast and misclick-proof.

- New Object type `door`: `{ id, type:'door', visible, locked, name,
  points:[2], open }`. One segment exactly. **No `shared` field** (same
  normalizer rule as walls). Born **Closed** — a placed door seals its gap
  immediately.
- New Door tool: **press-drag-release** draws a free-standing Door
  (Measurement idiom for two-point shapes), with the same ~10 screen-px
  endpoint snapping to open wall ends so it plugs gaps exactly.
- Occlusion: a visible **Closed** Door joins the blocking-segment set of
  ticket 02 in both views; an **Open** Door doesn't exist for the light
  math. Hidden removes marker and blocking both.
- Toggling: **double-click the Door on the stage** (Select or Door tool)
  flips Open/Closed — single click only selects; plus an **Open/Closed chip
  in the selection header** (the Shared/DM-only-chip pattern).
- Rendering (DM View only, never the Viewer): Closed = solid segment in the
  door colour (amber); Open = the same segment gapped/dashed — state legible
  from across the map without selecting.
- Endpoint grips on single selection (drag to reposition ends, Shift grid
  snap); whole-door drag translates both points; joins marquee/group ops
  like walls (ticket 04 machinery).
- List row like any Object: name, Visible, Lock, delete, reorder (z inert).

Blocked by: 02 — Walls block light; 03 — Wall tool (snapping helpers).

Done when:

- [x] Door drawn across a wall gap seals the room's light on DM View and
      (sandbox) Viewer; double-click opens it and the light spills through
- [x] Single click never toggles; header chip and double-click stay in sync
- [x] Open/Closed state legible at a glance (solid vs gapped) without
      selection; Viewer never renders door geometry
- [x] New Doors are Closed; normalizer strips `shared`, enforces exactly two
      points; `node --test` coverage green

## Answer

The Door landed as designed: `public/door.js` is the pure core
(`normalizeDoor` — exactly two points, junk drops, extras trim, fewer
empties and the store refuses, born **Closed**; `doorSvg` — amber segment,
`is-open` → CSS dashes), and everything geometric rides the wall core,
because a Door IS a 2-point open chain to it. Occlusion is one line in
`blockingSegments` (visible Closed Doors join; Open/hidden don't), so both
views agree by construction — verified in the sandbox: a Door welded across
a wall gap drops the below-gap light to the DM floor / honest Viewer
ambient, and opening it floods the gap while the room stays lit.

Decisions worth knowing, made in the build and confirmed by review:

- **The stage toggle is a hand-rolled double-press** (`isDoorDoublePress`,
  the `isTextDoublePress` idiom), not the native `dblclick`: the first
  press's tap ends in a `render()` that rebuilds the door's path element
  mid-double, so the browser sees two clicks on two different elements and
  never fires `dblclick` at all. The check runs before the single-pick
  routing, so a Door riding a multi-pick still toggles. Chip and stage send
  the identical `object/update {open}` patch.
- **A locked Door still opens via the chip** — locking pins its geometry,
  not its hinge (like a locked Light still douses). The stage double-click
  is disarmed on locked Doors by the hit-stroke CSS; the chip is the
  deliberate remaining surface. Overrule if that reads wrong at the table.
- **Doors sit out of group-move translation** like walls: welded ends must
  not silently tear off a wall in a bulk drag. The whole-door move is its
  own line-drag gesture (`door-body` on the `wallEdit` machinery), and
  endpoint grips weld onto wall corners (own wall excluded), Shift-grid as
  fallback.
- **Door ends are weld targets, not fuse targets**: they joined
  `wallVertices` (second snap tier), not `openWallEnds` — a wall can't fuse
  into a Door, and open ends keep outranking vertices. The map's "Door ends
  first" phrasing collapses into ticket 09's cascade: open end → any
  wall/door vertex → Shift grid → raw.
- Tool hotkey `E`, Delete under the Door tool, and the wall toolbar group
  came along as the obvious idiom completions.
- ADR-0010's "Door tool converts a wall segment" is ticket 06's half of the
  tool — this ticket deliberately shipped free-standing placement only, and
  walls stay inert chrome under the Door tool until 06 arms them.
- Accepted review smell: the `wall || door` type checks recur across the
  sites, but each encodes a different axis (shared-axis strip, occlusion,
  weld, marquee, group-move) — one predicate would conflate them; ticket 06
  touches these sites anyway.

## Comments

- Verified via the scratchpad sandbox on :4599 (Playwright): weld-exact
  placement onto both open ends, seal/spill pixel checks on DM buffer and
  Viewer data-URL, single-click-never-toggles, chip↔stage sync both ways,
  whole-door drag, grip weld. Full `node --test`: 417 pass.
