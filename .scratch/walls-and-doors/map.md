# Walls & Doors — light-blocking geometry with Google Maps-style editing

**Wall** and **Door** Objects that block placed Lights (never Ambient), drawn
and edited like the Google Maps polygon tool. Grilled with the user
(`/grill-with-docs`, 2026-07-21); this map is the confirmed design and phasing.
Decisions live in **ADR-0010**; vocabulary in `CONTEXT.md` (Wall, Door, and the
amended Object entry).

## The model (confirmed with user)

- **Wall = Object**: `{ id, type:'wall', visible, locked, name, points:[{x,y}…],
  closed }`. Open chain or closed loop (min 2 / 3 points), infinitely thin,
  z-slot inert. **No `shared` field** — first Object without the axis: lines
  are DM chrome players never see; a visible Wall occludes **both** views,
  Hidden blocks nothing.
- **Door = Object**: `{ id, type:'door', visible, locked, name, points:[2],
  open }`. One segment; **Closed blocks exactly like a wall, Open blocks
  nothing** while keeping its DM marker. Born **Closed**. No `shared` either.
  "A wall that can block/unblock is a Door."
- **Occlusion**: clips placed Lights only — Ambient is positionless and never
  blocked (sealed rooms keep moonlight; fake daylight with wide-radius Lights
  placed outside). Hard shadows, per-Light visibility clip inside the existing
  reduced-res lighting buffer. ADR-0009's exemption matrix untouched. Vision
  (future) reuses these occluders.
- **Drawing**: click places vertices; double-click or clicking the start
  vertex closes the loop; **Enter** finishes open; **Escape** cancels. Shift
  snaps to grid. ~10 screen-px snap: open wall ends + Door ends first (fuse
  aim), then **any wall vertex** (ticket 09 — a weld: exact shared
  coordinates, Objects stay separate; the schema can't branch at a T).
- **Fusing (draw-finish only)**: an end landing on another wall's open end
  fuses the chains — older wall's id/name/axes survive; both ends onto the
  same wall's two open ends closes it. Endpoint-to-endpoint only (no
  T-junction welding); vertex-drag never fuses; Locked walls never merge.
- **Editing** (single selection, Select tool or Wall tool): drag vertex moves;
  click segment inserts a vertex; click vertex deletes it (refuses below the
  minimum — no undo exists); **Alt-click a segment deletes it** — a loop opens
  at the cut, a chain trims at an end or splits in two inside (ticket 08).
  **A Wall never moves as a unit** (user ruling, 2026-07-21): no body drag,
  and walls sit out of group-move translation — marquee selection is for bulk
  delete/hide/lock only. No per-object rotate/scale gizmo, and **Walls/Doors
  never rotate** (group rotation doesn't exist and never will — user decision,
  2026-07-21).
- **Door tool**: press-drag-release draws a free-standing Door; click a
  hover-highlighted wall segment converts it to a Door **in place**, splitting
  the Wall (closed loop → one open chain; open chain → two walls). Deleting
  the Door leaves the gap — accepted; bridging the gap re-fuses. Toggle =
  double-click on stage or the Open/Closed chip in the selection header.
- **Rendering**: dedicated colours (orange/red walls, amber Doors — never the
  azure/DM signal palette). Open Doors fade to a near-invisible dashed ghost,
  and every Door wears a midpoint door-in-a-circle marker (solid border
  Closed, dashed Open — ticket 10; superseded the original gapped-dash-only
  look). View-local, unsynced
  **"show wall lines"** toggle hides the chrome without touching occlusion;
  Wall/Door tools force lines on while active.

## Tickets

Frontier: 01 → (02 ∥ 03) → 04 → … ; 05 needs 02+03; 06 needs 04+05; 07 needs 03+05.

1. `01-wall-object-core` — schema, store, DM render, list row. No tool.
2. `02-walls-block-light` — occlusion clip in the lighting buffer, both views.
3. `03-wall-tool-draw-snap-fuse` — drawing gestures + endpoint snap + fusing.
4. `04-vertex-editing-and-selection` — grips, insert/delete, marquee/rotate.
5. `05-door-object-and-tool` — free-standing Doors, Open/Closed, occlusion.
6. `06-segment-to-door-conversion` — click segment → Door, wall splits.
7. `07-show-wall-lines-toggle` — local chrome toggle.
8. `08-no-whole-wall-move-segment-delete` — user ruling post-04: walls never
   move whole; Alt-click deletes a segment (loop opens / chain splits).
9. `09-snap-to-any-wall-vertex` — user request: a drawn end lands exactly on
   any wall vertex (weld, not merge); open ends still outrank (fuse).
10. `10-open-door-legibility` — user report post-05: dashes are illegible at
    table zoom; Open fades hard, every Door gets a midpoint marker chip.

## Notes

- Seam-A (ADR-0005): pure `wall.js` core (normalize, snap, fuse, split,
  visibility geometry) next to `light.js`; DOM glue in app.js / viewer.
- Jess uses the live app while this ships: throwaway test objects only,
  restart the server after `server/*` or shared-core edits; verify the Viewer
  via the sandbox copy, never the live server.
- Commit straight to `main`, one ticket per commit, tests green each ticket.

## Decisions-so-far

- 01 resolved: wall core + store + DM chrome landed. `public/wall.js` owns
  normalize (junk points *dropped*, never zero-filled — a phantom (0,0) corner
  would occlude wrongly; a chain below its floor of 2 open / 3 closed empties
  and the store refuses it, like a strokeless Drawing), `wallSegments`,
  `distToSegment`/`wallHitSegment`, `wallBounds`, `wallSvg` (colour/width in
  CSS only — `--wall`, a burnt red-orange between ember and danger).
  `normalizeObject` omits `shared` for walls (absent, not false) and
  `#setObjectFlag` re-normalises, so `object/set-shared` on a Wall is a no-op.
  Walls land on top of the stack; the DM `wall-layer` SVG sits under the Light
  markers; hidden = removed outright, no ghost. Deferred to 04: marquee, group
  move, any stage gesture (walls excluded from `marqueeHits`/`beginGroupMove`
  for now).
- 02 resolved: occlusion clips both views. `wall.js` grew the pure solve —
  `castRay` (nearest parametric hit), `visibilityPolygon` (rays to every
  endpoint ± 1e-4 to peek past corners, world closed by the Scene rect
  stretched to cover an outside origin), `blockingSegments` (every visible
  Wall; Closed Doors join in 05). `light-canvas.js` clips each Light's glow
  with `ctx.clip()` inside the buffer, after the Ambient fill — Ambient is
  never blocked. Per-Light polygon memo keyed on (id, x, y, blocking-segment
  fingerprint) and bounded by the Scene rect, not the radius, so
  flicker/pulse animation never re-runs the solve. No blockers → no clip
  path at all → wall-free scenes byte-identical. Blockers reach all five
  paint sites (three DM in app.js via the shared `dmIlluminationArgs`, two
  Viewer in viewer.html).
- 03 resolved: the Wall tool traces chains (`W`, own toolbar group after
  Light). Core grew `openWallEnds`/`nearestOpenEnd`/`fuseDraw` — the fuse is a
  pure draw-finish plan (add / absorb / close-gapped / bridge-two, older id
  survives, locked+hidden never merge, endpoint-to-endpoint only), tested.
  Gestures: click places, dblclick or click-the-start-dot closes, Enter open,
  Esc cancels, sub-minimum cancels; snap resolves open-end (10 screen px via
  the live rect — never cached) → Shift grid → raw. NB pointerdown `detail`
  carries no click count — the double-click close must ride `dblclick`.
  Preview (dashed draft + dots + snap ring) rebuilds inside renderStage so
  mid-trace echo re-renders repaint it. See the ticket's Answer for detail.
- 04 resolved: the Google Maps grips, identical under Select and Wall tools.
  Core grew the pure editors (`insertWallVertex` projects onto the segment,
  `removeWallVertex` refuses at the floor, `moveWallVertex`, `translateWall`,
  `wallHitsRect` segments-vs-rect, `wallPathD`). Picking rides an
  invisible 14px `wall-hit` stroke twin, armed by CSS only under Select/Wall
  tools, `:not(.is-locked)`; in the Wall tool the open-end snap outranks the
  pick (a fuse must stay aimable) and mid-trace clicks stay vertices. One
  `wallEdit` gesture: movement past 4px = drag (vertex / whole chain, Shift =
  grid), a still release = tap (grip deletes, picked line inserts). Walls
  joined marquee (by segments — a loop's interior doesn't select) and group
  move (points translate). **Group rotation: dropped for good** (user ruling
  after review) — it doesn't exist in the app and never will; a speculative
  `rotateWall` helper was deleted the same day. Walls never rotate: their
  orientation is their points.
- 08 resolved (user ruling post-04): **walls never move as a unit** — body
  drag gone (line movement just cancels the tap; cursor `pointer`), walls
  filtered out of group-move translation again, `translateWall` deleted.
  **Alt-click on the picked wall's line deletes the segment** via the pure
  `removeWallSegment` plan: loop → opened chain rewound from the cut; end
  segment → trim; interior → split (original keeps the head, tail lands as a
  new wall, update-then-add). The split plan is the machinery ticket 06's
  Door conversion will reuse.
- 05 resolved: Doors are live. `public/door.js` owns the gate (exactly two
  points, born Closed, no `shared` — stripped in objects.js like a Wall's);
  all other geometry rides the wall core, a Door being a 2-point open chain
  to it. Occlusion is one line in `blockingSegments` (visible Closed Doors
  block, Open/hidden don't) so the views can't disagree. Door ends joined
  `wallVertices` — weld targets (second snap tier), never fuse targets. The
  Door tool (`E`, Wall's toolbar group) press-drag-releases through the same
  snap cascade; the whole Door moves by line drag (`door-body` on the
  wallEdit gesture — doors still sit out group-move like walls, so a bulk
  drag can't tear welded ends off a wall); endpoint grips weld. **The stage
  toggle is a hand-rolled double-press** (`isDoorDoublePress`, the Text
  idiom) — the tap's render() rebuilds the path mid-double, so native
  dblclick never fires; it works from any selection size, and the header
  chip sends the identical patch. A locked Door still opens via the chip
  (locking pins geometry, not the hinge — user-confirmed, 2026-07-22). Free-standing placement only —
  segment conversion is 06's half of the tool.
- 06 resolved: the Door tool's other half — click a wall segment, get a Door
  in place. `door.js` grew `segmentToDoorPlan(w, segIndex)`: the segment's
  endpoints become the Door, the wall half is `removeWallSegment`'s plan
  verbatim except the sole-segment case (removal refuses it; conversion
  returns `{ op: 'remove' }` — the Door replaces the 2-point wall outright).
  Under the Door tool the wall hit strokes arm (`:not(.is-locked)` — the
  missing hover highlight IS the lock refusing), hover lights the touched
  segment amber (`door-convert` in the preview layer, re-resolved from the
  Scene per paint), and the press converts: wall update-then-add, Door added
  last, born Closed so blocking geometry is identical at the moment of
  conversion (tested). Also fixed: selecting a Door crashed `selectionLayer`
  — ticket 05 forgot to exclude `door` from the rotation arm and
  `rotationPivot` read `o.origin` (Doors never rotate, the Wall ruling).
- 07 resolved: the `▤ Walls` status-bar toggle (beside Work light, the
  darkness-preview idiom): view-local `wallLines`, never persisted or synced.
  `wallLinesShown()` — `wallLines || isWallTool() || isDoorTool()` — is the
  one arbiter for the stage class and the button, so the Wall/Door tools
  force lines on and leaving restores the choice. Off = `no-wall-lines` on
  the canvas; one CSS rule `display:none`s `.wall-layer` + `.wall-grips`,
  which also drops the hit strokes out of hit-testing (hidden lines swallow
  no clicks). Occlusion untouched; the button hides on wall-less Scenes and
  rests disabled while a tool forces lines.
- 09 resolved: the trace snap cascade is open end → **any wall vertex** →
  Shift grid → raw (`wallVertices`/`nearestWallVertex` in the core; locked
  walls offer their vertices, hidden none). Landing on a vertex welds exact
  coordinates; Objects stay separate (no T-branching in the schema, fuse
  stays endpoint-to-endpoint). Follow-up (user: yes): **vertex drags weld
  too** — dragged corners stick to other walls' vertices (own wall excluded),
  Shift grid as fallback. Hard lesson: only the open-end fuse aim outranks
  the Wall tool's pick — a plain vertex weld doesn't, or dense hand-traced
  walls (73 corners) become unpickable; start a welded trace by pressing
  just off the line.
- 10 resolved (user report, 2026-07-22): solid-vs-dashed died at table zoom —
  a ten-screen-px door tick can't show a dash pattern, so every door read
  identical. A first cut swung the leaf 90° off the frame; **Jess's ruling
  killed the swing the same day — a Door isn't necessarily a rotating door.**
  Shipped design (hers): Open fades the line to a hard dashed ghost
  (`opacity .15` — an Open Door barely exists, like it does for the light
  math), and **every Door wears a midpoint door-in-a-circle marker chip**
  (the light-marker idiom: counter-scaled, DM-only, hidden by the Walls
  toggle; border echoes the header chip — solid Closed, dashed hollow Open).
  The marker is a span carrying `data-door-id`, NOT a button (the Select
  dispatcher steps aside for buttons), so a press on it routes exactly like
  a press on the line under Select and Door tools — pick, whole-Door drag,
  double-press toggle, zero new gesture code. `doorSvg` markup is back to
  ticket 05's; the state presentation is CSS + the app.js marker layer.
  Verified on the Icespire Hold sandbox copy (16 doors), including toggling
  via the marker itself.
