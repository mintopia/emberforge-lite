# 04 — Vertex editing and selection: the Google Maps grips

Type: task
Status: resolved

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
  - ~~pointerdown on a segment + movement past the threshold → drag the whole
    wall (every point translates)~~ — *superseded by ticket 08: a Wall never
    moves as a unit; Alt-click on a segment deletes it instead*
- Vertex-drag never fuses walls (ADR-0010) — snapping/merging is draw-time
  only (ticket 03).
- Marquee & groups: walls join marquee hit-testing (region from segments).
  ~~multi-select drag translates all points~~ — *superseded by ticket 08:
  walls sit out of group-move translation; marquee selection serves bulk
  delete/hide/lock.* No per-object rotate/scale gizmo
  for walls. ~~group rotation rotates them (pure point math)~~ — *dropped:
  group rotation doesn't exist and never will (user decision, 2026-07-21);
  walls simply don't rotate.*
- Locked walls: no grips, unpickable on the stage, still block light.
- Mind the stage-gesture and inspector-repaint traps: measure rects after
  render, register new chrome with the select dispatcher, and don't let echo
  repaints eat grip drags.

Blocked by: 03 — Wall tool: drawing, snapping, fusing.

Done when:

- [x] Insert / delete / move vertices work from both Select and Wall tools,
      with Shift grid-snap on drags *(whole-wall drag shipped here, then
      removed by ticket 08 — walls never move whole)*
- [x] Deleting down to the minimum refuses (wall intact); closed loops keep
      ≥3 points, open chains ≥2
- [x] Marquee catches walls; Locked walls sit out of all of it *(group rotate
      struck — see Answer; group drag shipped here, then removed by ticket 08)*
- [x] Point-math helpers (insert-on-segment, delete-with-minimum) covered by
      `node --test` *(rotate struck — walls never rotate)*

## Answer

The grips land, identical under Select and Wall tools. The pure core
(`public/wall.js`) grew `nearestPointOnSegment`, `insertWallVertex` (the new
point projects ONTO the segment, so the shape holds until dragged),
`removeWallVertex` (null = refusal, at the 2-open/3-closed floor and on bad
indices), `moveWallVertex`, `translateWall`,
`wallHitsRect` (proper segment-vs-rect crossing — the marquee
region is the chain, not the bbox and not a loop's interior) and `wallPathD`
(one path-string builder shared by render and mid-drag repaint). 25 new tests,
388 total green.

Picking: each chain now renders an invisible 14px `wall-hit` stroke twin;
CSS arms its pointer-events only under `.is-select`/`.is-wall-edit`, and
`:not(.is-locked)` keeps Locked walls row-pick only (they still block light —
`blockingSegments` filters hidden only). `objectAtPoint` learned
`data-wall-id`. In the Wall tool, a press picks a wall only when NOT mid-trace
and NOT within the 10px open-end snap — **the fuse target outranks the pick**
(otherwise a fuse could never be aimed at an existing end); mid-trace every
click stays a vertex. Deliberate consequence to sign off: in the Wall tool the
few px around an open end won't line-pick — use the line's middle, or Select.

One gesture state (`wallEdit`) serves both halves, meaning decided by
movement: past 4 screen px it's a drag (vertex follows absolutely / whole
chain translates, Shift = grid), released still it's a tap (grip → delete with
core refusal; picked wall's line → insert at `WALL_PICK_PX = 10` ≥ the hit
stroke's half-width, so a press that landed on the stroke always resolves a
segment). Vertex drags never fuse (ADR-0010). Group move: walls joined
`beginGroupMove`/`onObjMove`/`paintObjItem`/`sendObjDrag` as a points
translate; marquee via `wallHitsRect`. Mid-drag, `paintWallObject` repaints
both paths, the grips and the illumination with the patched blocker set;
`renderStage` and the light clock bow out on `wallEdit`.

**Group rotation: dropped for good.** The ticket originally asked walls to
join "group rotation", but no group-rotate gesture exists anywhere in the app
(objects-and-tools 03 deferred it) and the user ruled post-review that it
never will exist. A `rotateWall` helper was shipped speculatively, then
deleted the same day — walls don't rotate, full stop: their orientation is
their points, and reshaping happens vertex by vertex.

Extras worth knowing: Delete/Backspace now also deletes the pick under the
Wall tool (the Light-tool precedent); starting a trace drops a stale pick;
drive-by fix — a group-moved Light as the Shift-snap lead item no longer
snaps against `undefined`.

Verified live against a sandbox copy on :4599 with playwright-cli (pick from
both tools, insert, delete, floor refusal, vertex/body/group drags, marquee —
console clean), plus the pre-existing 73-vertex dungeon wall picked fine.
