# 04 — Vertex editing and selection: the Google Maps grips

Type: task
Status: ready-for-agent

A selected Wall edits like a Google Maps polygon: drag a vertex to move it,
click the line to add a point there, click a point to remove it, drag the
body to move the whole wall — and walls ride along with marquee selections.

- Selection: clicking a wall line picks it (stage hit-testing tags), from
  the **Select tool** or the **Wall tool** (tools pick their own kind); the
  list row picks Locked walls. Single selection shows vertex grips.
- Grips (identical in both hosting tools):
  - drag a vertex past the threshold → move it (Shift = grid snap)
  - press-and-release on a segment without movement → insert a vertex there
  - press-and-release on a vertex without movement → delete it; deleting
    below the minimum (2 open / 3 closed) **refuses** — no undo exists, the
    list row's delete is how a Wall dies
  - pointerdown on a segment + movement past the threshold → drag the whole
    wall (every point translates)
- Vertex-drag never fuses walls (ADR-0010) — snapping/merging is draw-time
  only (ticket 03).
- Marquee & groups: walls join marquee hit-testing (region from segments),
  multi-select drag translates all points, group rotation rotates them (pure
  point math). No per-object rotate/scale gizmo for walls.
- Locked walls: no grips, unpickable on the stage, still block light.
- Mind the stage-gesture and inspector-repaint traps: measure rects after
  render, register new chrome with the select dispatcher, and don't let echo
  repaints eat grip drags.

Blocked by: 03 — Wall tool: drawing, snapping, fusing.

Done when:

- [ ] Insert / delete / move vertices and whole-wall drag all work from both
      Select and Wall tools, with Shift grid-snap on drags
- [ ] Deleting down to the minimum refuses (wall intact); closed loops keep
      ≥3 points, open chains ≥2
- [ ] Marquee catches walls; group drag and group rotate move their points
      correctly; Locked walls sit out of all of it
- [ ] Point-math helpers (insert-on-segment, delete-with-minimum, rotate)
      covered by `node --test`
