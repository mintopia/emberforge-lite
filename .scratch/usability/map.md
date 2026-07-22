# Usability round — clipboard, nudge, snap mode, filter, Groups, routing, remembered state, chrome fixes, Camera rotation

Eleven usability features grilled with the user (`/grill-with-docs`,
2026-07-22); this map is the confirmed design and phasing. Decisions live in
**ADR-0011** (Group model) and **ADR-0012** (per-scene DM View state in
localStorage); vocabulary in `CONTEXT.md` (new **Group** term; amended
**Object** Locked/Hidden bullets; **Camera** gains 90° rotation).

## Confirmed decisions (one line each — detail in the tickets)

- **Copy/Paste**: internal in-memory clipboard, cross-scene, lost on reload;
  Ctrl+C/V; paste at cursor on canvas, else DM view centre; all Object types;
  multi-select keeps relative layout (bbox centre anchor); copies keep all
  state **except lock — pastes always arrive unlocked**; land on top, become
  the selection. No Ctrl+X.
- **Arrow nudge**: arrows nudge the selection outright — the toolbar loses
  arrow/Home/End navigation. Step follows snap mode: snap on → one snap step
  (statusbar ½/¼/⅛ of a cell), off → 1 Scene Space px; Shift inverts. Mixed
  selections nudge unlocked members only; Walls/Doors sit out (the
  no-group-move ruling).
- **Snap to Grid toggle**: statusbar; inverts the *default* of every snappable
  gesture (move, resize, rotate 45°, Wall/Door vertex placement, nudge);
  Shift always yields the opposite of the current mode; existing snap-size
  fraction keeps defining the lattice. Default **off** (today's feel).
- **Type filter**: icon row atop the object list, one icon per type,
  independent toggles; none lit = all, several = union; list-only, never the
  canvas; pinned Camera/Fog rows unaffected; group rows show when any child
  matches; loud active-state so remembered filters can't silently hide rows.
- **Groups**: ADR-0011 — one-level nested stack, OBS model (map picks the
  member, list row picks the Group), restrictive-wins overrides, delete =
  group + children after modal confirm, Ungroup dissolves in place. Create:
  Group button on the multi-select panel + Ctrl+G; Ungroup Ctrl+Shift+G.
- **Routing**: hash (`#/campaign/<id>/scene/<id>`) via the history API;
  back/forward walk scene switches; stale ids fall back to today's reconcile;
  zero server changes.
- **Remembered per scene** (ADR-0012, localStorage by scene id): worklight,
  darkness preview, wall lines, snap toggle + size, DM pan/zoom, group
  collapse, type filter.
- **Hidden Lights/Doors**: faded ghost marker in *all* tools (Doors still obey
  the Walls toggle); hidden Walls stay unrendered.
- **Locked Lights/Doors**: canvas-clickable to select (state access), still
  immovable; every other locked type stays click-transparent.
- **Light On/Off**: action chip top-right of the selection panel (Door
  Open/Close idiom); switch row goes away; double-press on marker toggles.
- **Camera rotation**: `rotation ∈ {0,90,180,270}` about the rect centre
  (w/h swap at 90/270); CW/CCW chips in the Camera panel; frame marks the
  Viewer's top edge; DM View never rotates; server clamp learns the swap.
- **Undo**: none of this integrates with undo — fog-stroke undo stays as-is.

## Tickets

Frontier: 01 → 02; 05 → 06; 08 after 01+04+05; rest independent.

1. `01-snap-to-grid-toggle`
2. `02-arrow-key-nudge` — needs 01
3. `03-copy-paste`
4. `04-object-list-type-filter`
5. `05-group-object-core`
6. `06-group-interactions` — needs 05 (and 03 for clipboard interplay)
7. `07-hash-routing-scene-restore`
8. `08-per-scene-view-state` — needs 01, 04, 05
9. `09-hidden-light-door-ghosts`
10. `10-locked-light-door-canvas-select`
11. `11-light-on-off-chip`
12. `12-camera-rotation`

## Notes

- Jess uses the live app while this ships: throwaway test objects only,
  restart the server after `server/*` or shared-core edits; verify the Viewer
  via the sandbox copy (:4599), never the live server.
- Commit straight to `main`, one ticket per commit, tests green each ticket.
- Standing rulings that bind this round: Walls/Doors never move as a unit and
  sit out of group-move translation; group rotation does not exist and never
  will; no new physical metaphors for state chrome — chips/markers/opacity.

## Decisions-so-far

- **07 hash-routing**: pure `public/hashRoute.js` exports `parseHash`/`formatHash` (11 tests); `openForEditing` pushes `history.pushState({sceneId}, '', formatHash(campaignId, sceneId))`; `onState` reads the hash on first load (`editingSceneId === null`) to restore the scene before `reconcileEditing` picks a fallback; `popstate` handler mirrors `openForEditing` body without pushing — no loop; stale/unknown ids fall through to existing reconcile.

- **01 snap-to-grid-toggle**: statusbar `#snap-mode` toggle flips the default of
  every snappable gesture. The gate is one pure fn `snapActive(snapMode, shiftKey)`
  (XOR) in `grid.js`, wrapped by `shouldSnap(e)` in app.js reading the module-level
  `snapMode` — the single source ticket 02/08 consume (02 reads `snapMode` straight;
  08 persists it). Every `e.shiftKey` snap site now routes through `shouldSnap`
  (move/resize/rotate-45/measure-endpoint/light-move/wall+door vertex via
  `resolveWallPoint`/door-body). Wall/Door tool hints and the rotate-grip tooltip
  went mode-aware (`gridSnapHint()`) so they never claim the wrong thing Shift does.
  Default off. Measurement *creation* never snapped historically and still doesn't
  (not in the ticket's covered-gesture list).
- **02 arrow-key-nudge**: `nudgeStep(grid, snapMode, shiftKey, fraction)` pure fn in
  `grid.js` (14 tests); global keydown handler in app.js nudges unlocked non-Wall/Door
  selected objects. Toolbar Arrow/Home/End tab-nav removed (letter shortcuts kept).
  Step: snap active → cell × fraction; snap off → 1 Scene-Space px. Shift inverts.
- **03 copy-paste**: pure `public/clipboard.js` — `copyPayload(objects)` snapshots the
  selection (ids stripped, bbox centre recorded, all state kept) and `pastePayload(payload,
  anchor, newId)` re-anchors + mints fresh ids + forces `locked:false`; Ctrl+C/V global
  keydown in app.js (respects focus, tool-agnostic), anchor = cursor-on-canvas else DM view
  centre via `pasteAnchor()`. New server command `object/paste` (store.js): trusts the full
  descriptor through `normalizeObject`, accepts a fresh client UUID (Drawing-pass rule) else
  mints, forces unlocked, lands on top — the ONE seam ticket 06 extends for Group paste. The
  paste pre-selects client-side and skips an optimistic render (render prunes ids absent from
  state; the echo carries them). No Ctrl+X. In-memory only, cross-scene, lost on reload.
- **05 group-object-core**: `type:'group'` Object `{name,visible,shared,locked,children[]}` — one
  slot in the stack, one level (normalizeObject drops a Group/Fog/Camera child). Pure
  `flattenResolved(objects)` in `objects.js` dissolves each Group into its members with
  restrictive-wins axes (`visible = g&&m`, `shared = g&&m`, `locked = g||m`; walls/doors keep no
  shared) — the single render/hit-test/lighting view. DM view routes every paint/pick/light site
  through `renderObjects(scene)` (flatten of `sceneObjects`) while list/selection/edit keep the raw
  stack; the Viewer flattens `p.scene.objects` at the render entry. Store: `object/add`+`object/paste`
  (recurses fresh child ids), `object/group` (gather ≥2 top-level into a Group at the frontmost slot),
  `object/ungroup` (splice members back in place); a new `locateObject` one level deep lets
  set-visible/shared/lock, update, rename and remove target a grouped member. List: Group row (folder,
  collapse chevron, eye/share/lock on the Group id) + indented child rows; `selectedGroupId` shows the
  Group panel (override toggles + Ungroup + Delete-with-modal). Create via multi-panel Group button +
  Ctrl+G, Ungroup Ctrl+Shift+G. Collapse is view-local (`collapsedGroups` Set — 08 persists).
  'group' added to FILTERABLE_TYPES/icons/labels; a Group row survives a filter when any child matches.
- **04 type-filter**: pure `public/typeFilter.js` — `filterObjectListRows(rows, activeTypes)`
  + frozen `FILTERABLE_TYPES` array (10 tests). UI: `let activeTypeFilters = new Set()` in
  app.js is the single source; `typeFilterBarHtml()` renders the icon toggle row between the
  Camera pinned row and the stack; `objectListSection` filters via `filterObjectListRows` before
  rendering rows — badge count stays total. Fog row always passes through. Ticket 08 persists
  `activeTypeFilters` by reassigning the Set around this one variable.
- **08 per-scene-view-state**: pure `public/sceneViewState.js` — `serializeViewState`/`deserializeViewState`
  (defaults, type-coercion, snap-fraction/pan-zoom clamping, string-only id Sets) + a versioned localStorage
  store `loadSceneViewState`/`saveSceneViewState`/`pruneViewState` taking a Storage-shaped handle (DOM-free,
  null-safe; 20 tests). One blob under `emberforge.dmViewState` `{version,scenes}` keyed by scene id. app.js:
  `viewStore` captures `window.localStorage` (try/catch → null on private-mode); `liveViewState()`/`saveViewState()`/
  `restoreViewState()` own the live fields; restore is hooked into all three editingSceneId entry points AFTER
  their `resetView()` (openForEditing, popstate, reconcileEditing) plus the first-load hash branch in `onState`;
  save-through fires on every toggle (worklight/darkness/wall-lines/snap/snap-size/type-filter/group-collapse)
  and pan/zoom (onPanUp + zoom buttons immediate, wheel coalesced via `scheduleSaveViewState` 250ms). Prune
  runs on each `onState` against `allSceneIds()`. Nothing enters the scene doc or the Viewer (ADR-0012). Suite 516 → 536.
- **06 group-interactions**: group-move as a unit rides a new `moveTargets()` in app.js (members
  of `selectedGroupId`, else the plain selection) that `beginGroupMove` + the arrow-nudge consume —
  `selectedObjects()` stays selection-only so a Group pick never grows resize handles; pointerdown
  gains an early "press a member of the picked Group → group move" branch (Walls/Doors sit out via
  beginGroupMove's filter). List drag: child rows now `draggable`; pure `objectListDropTarget(objects,
  collapsed, dragId, rowIndex)` in objects.js (+`visibleObjectRows`) turns the flat drop index into a
  top-level `object/reorder`, a drop into a Group's children, or a splice back out — routed to a new
  store `object/move` (the one splice-between-two-stacks command; refuses Group-nesting + Fog-into-Group,
  no-op on unchanged). Collapsed Group rows are their own drop target (`data-group-drop`, append at child
  0). Clipboard: `objectBounds`/`translateObject` gained a group case (union bounds, recurse children);
  Ctrl+C of a `selectedGroupId` snapshots the whole Group, paste re-selects it into `selectedGroupId`
  (store `object/paste` already fans fresh child ids). Suite 488 → 503.
- **09 hidden-light-door-ghosts**: removed the tool-gated early-return guards from `lightMarkerLayer`
  and `doorMarkerLayer` in app.js (two one-line deletions). Hidden Lights and Doors now always emit
  their `is-hidden` ghost marker (opacity 0.35 via CSS) regardless of active tool. Hidden Door ghost
  suppression when the Walls toggle is off relies on the pre-existing
  `.scene-canvas.no-wall-lines .door-markers { display:none }` CSS rule, which covers the whole
  marker layer. The Viewer is unaffected (markers are DM chrome only). Suite 546 → 546.

- **10 locked-light-door-canvas-select**: two CSS changes + one JS branch. Light markers: added
  `.is-select .light-marker.is-locked { pointer-events: auto }` (higher specificity than the
  general lock-out, so the handler fires under Select only). Door markers: collapsed the two
  `is-select` clauses into `.scene-canvas.is-select .door-marker` (all door markers clickable under
  Select; locked guard stays on the Door-tool clause). JS: select pointerdown gained a locked-door/
  light early branch before the belt-and-braces `return` — selects and returns (no drag), and routes
  a locked Door's double-press through `isDoorDoublePress` so the hinge toggle still works. The light
  marker's own handler already selected-then-returned on locked; only the CSS gate needed lifting.
  Suite 546 → 546.

- **06 follow-up multi-select list drag**: dragging one row of a multi-selection now moves the WHOLE
  selection as one contiguous block, relative order kept. `object/move` (store.js) grew an optional
  `objectIds` array — resolves each id (skips unknowns, refuses Fog and a dup id), refuses the whole
  batch if any member is a Group/Fog into a Group, lifts the set out via new `liftObjects(objects, movingIds)`
  and splices it in array order at the drop. `objectListDropTarget` (objects.js) takes a Set/array of drag
  ids (measures with every block row lifted; a multi-drag always resolves to `object/move`, never a plain
  reorder). Client: `enableReorder` gained an optional `companions(id)` hook — `listDragCompanions` returns
  the selection in STACK order (back→front) so the block's z-order survives the splice; the block marks every
  row `dragging` and rides to `onDrop`. Collapsed-group drop (`wireCollapsedGroupDrops`) also takes the block.
  Verified in-browser (sandbox :4599): drag into a group, out to top level, into a collapsed group, and a
  z-order edge case (grab the non-backmost selected row). Suite 536 → 546.

- **11 light-on-off-chip**: `lightSelectionBody` in app.js replaces the `objectSwitch('lit', …)` checkbox
  row with a `chip chip--light` button (`data-light-toggle`) in the `sel-focus` header — identical position
  and idiom to the Door's `chip--door` / `data-door-toggle`. `is-on` class and `aria-pressed` track state;
  Off gets a dashed `--border-strong` border (ember fill when On). A new `inspectorEl` click handler for
  `[data-light-toggle]` patches `{ lit: o.lit === false }` (locked is no bar — locking pins geometry, not
  state). `isLightDoublePress` / `lastLightPress` (the `isDoorDoublePress` idiom, same thresholds) added near
  its door counterpart; wired into the light-marker `pointerdown` handler after the select-and-render block,
  before the drag gate — first press selects, second press within 450 ms / 6 px toggles On/Off. Works on locked
  Lights (the `isLightDoublePress` block precedes `if (o.locked) return`). CSS: `chip--light` / `chip--light:not(.is-on)`
  added after `chip--door`. Suite 546 → 546.

- **12 camera-rotation**: `public/camera.js` (the ADR-0005 pure core) grows `rotation ∈
  {0,90,180,270}` — `normalizeRotation` snaps any inbound angle to a legal 90° step,
  `cameraAspect(rotation)` returns 16:9 upright / 9:16 on its side, and `defaultCamera`
  seeds `rotation:0`. `maxCameraWidth`/`clampCamera`/`resizeCamera` all took a rotation
  arg so they derive height from the *swapped* aspect (a rotated frame is 9:16 in Scene
  Space, keeping the Viewer's 16:9 undistorted); a new `rotateCamera(cam,'cw'|'ccw',scene)`
  turns the rect literally about its centre (w/h swap) + clamps back in-bounds. `projectToViewer`
  grew the rotation too (turns the normalized point so it lands where players see it); new
  `viewerTopEdge(rotation)` names the frame edge at screen-top (top/right/bottom/left per CW step).
  Server `scene/set-camera` (store.js) re-clamps through the core so a rotated frame can't be
  "corrected" back to 16:9, and its no-op check compares rotation. Viewer (viewer.html): a
  `rot-{90,180,270}` class on `.viewer-layer` spins the whole crop on the fixed 16:9 screen —
  90/270 size the SVG to the screen's transpose then quarter-turn it, so a 9:16 rect fills 16:9
  with no distortion (CSS in app.css). DM View never rotates: the frame gains a `cam-top` ember
  bar riding the Viewer's-top edge, and a new Camera selection panel (`cameraSelectionBody`,
  routed through `contextSection` when `cameraSelected`) carries CW/CCW `chip--cam` action chips
  (the chip idiom — no free rotation) that send `scene/set-camera` with the turned rect; chips
  fall away on a locked Camera. Verified in-browser (sandbox :4599): rotate CW→90 turns the
  Viewer crop undistorted, top marker moves to the frame's right edge, CCW returns to upright.
  Suite 546 → 561.
