# 05 — Door Object and tool: free-standing Doors that open and close

Type: task
Status: ready-for-agent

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

- [ ] Door drawn across a wall gap seals the room's light on DM View and
      (sandbox) Viewer; double-click opens it and the light spills through
- [ ] Single click never toggles; header chip and double-click stay in sync
- [ ] Open/Closed state legible at a glance (solid vs gapped) without
      selection; Viewer never renders door geometry
- [ ] New Doors are Closed; normalizer strips `shared`, enforces exactly two
      points; `node --test` coverage green
