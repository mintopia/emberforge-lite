# Objects & Tools — Text, Drawing, and a vector-tool inspector

Two new tools (**Text**, **Drawing**) plus a reworked non-config inspector that turns
the Scene's contents into a **vector-tool object list**. Grilled with the user
(`/grill-with-docs`, 2026-07-21); this map is the confirmed design and the phasing.

Everything rides on one refactor: a Scene's content becomes a single ordered
`objects[]` array of typed Objects (ADR-0007), with Fog a movable layer inside it
(ADR-0008). Ship in five tickets, each committed to `main` in sequence.

## The model (confirmed with user)

- **Unified Objects.** One ordered `Scene.objects[]`; each `{ id, type:
  overlay|text|drawing|measurement, visible, shared, locked, …typeSpecific }`. Array
  order = z-order; **top of the inspector list = front of the stack**. `overlay/*`
  reducer messages generalise to `object/*`. Existing overlays migrate `type:'overlay',
  shared:true`. See ADR-0007.
- **Two axes on every Object.** `visible` (off ⇒ hidden for DM *and* Viewer) and
  `shared` (off ⇒ Viewer never sees it; DM sees it **semi-opaque**, *except*
  Measurements, which recolour to `--dm` violet instead of dimming). New Objects
  default **not-shared** (compose then reveal). Azure = shared, violet `--dm` = DM-only.
- **Measurements now persist** (overturns the old ephemeral rule): they're Objects, no
  longer cleared on scene change, keep `highlight`. Drawn via the ruler/cone/circle/square
  tools. See ADR-0007.
- **Fog is a draggable row** in the stack (no eye/lock/share); Objects below it are
  occluded by fog on the Viewer, above it float over. Grid stays the status-bar toggle;
  background/canvas aren't rows. See ADR-0008.
- **Camera** is a pinned top row: eye = hide the DM-stage frame, padlock = `cameraLocked`,
  no share, no drag. Pings **stay ephemeral** (not Objects).
- **Inspector (non-config)** = context section on top + object-list accordion below. Tool
  and selection are **mutually exclusive**: active creation/brush tool → its settings up
  top; a selection → that Object's config up top; neither → empty. Config keeps its tabbed
  panel. **Select = the neutral pointer state**; the old Overlays tool collapses into "just
  select the overlay"; adding an image is an upload action, not a persistent mode.
- **Selection.** Unified selection with **multi-select** (shift-click + marquee on empty-canvas
  drag; pan stays space/middle-drag). Group move/delete/lock/show/share/reorder; **resize only
  when one Object is selected**. Selected Objects show an outline + drag/resize handles.
  **Locked** Objects: not selectable on the canvas, only via their list row; handles inert
  while locked.
- **Text.** Inline on-canvas editing (double-click); SVG `<text>` when idle. Corners scale the
  font (inspector size updates live), side edges set wrap width, height auto-fits. Fonts:
  bundled three + a couple of themed display faces (sourced at build). Formatting: font, fill
  (colour picker), outline (colour + width), size (Scene-Space px), alignment (L/C/R), bold
  (heavier bundled weight). Creation tools stay active after creating.
- **Drawing.** One Object per drawing *pass* (strokes join until tool switch or colour/thickness
  change); smoothed SVG polyline(s), stroke colour + Scene-Space thickness, points simplified
  before persist. Handles scale the path (thickness scales with it). v1: no eraser / node
  editing (delete + redraw); no new global undo beyond today's fog undo.

## Tickets (sequential — each depends on the prior)

1. `01-unified-object-model` — server `objects[]` + migration + `object/*` reducer; overlays→objects;
   Measurements persisted; Fog's stack position; `--dm` token; docs already landed (ADR-0007/0008,
   CONTEXT, DESIGN). Parity only — no new user-facing feature. **Foundation.**
2. `02-inspector-object-list` — the two-section non-config inspector: context section + object-list
   accordion with per-row eye/padlock/shared signal, drag-reorder, pinned Camera row, Fog row.
3. `03-selection-and-handles` — unified multi-select (shift-click + marquee), outline + drag/resize
   handles for every Object type, group bulk-actions (resize single-only), locked-selectable-only-via-list.
4. `04-text-tool` — Text Object + tool: inline editing, corner-scale/edge-wrap resize, formatting panel,
   themed display fonts.
5. `05-drawing-tool` — Drawing Object + tool: freehand capture + simplify, per-pass grouping, colour +
   thickness panel, scale-on-resize.

## Notes

- Vocabulary from `CONTEXT.md` (Object, Text, Drawing, Measurement, Fog); ADR-0007/0008 are the
  decisions not to re-litigate. Design tokens/conventions from `DESIGN.md` (`--dm`, layer cake, the
  two-section inspector).
- Pure cores stay Seam-A (ADR-0005): new `text.js` / `drawing.js` join `overlays.js` / `measure.js`;
  a shared list-core owns common Object fields + reorder.
- `node --test` stays green each ticket; Seam-A tests cover new geometry (text box scale/wrap, drawing
  simplify, measurement-as-Object).
- Commit straight to `main` per repo convention; client changes are live on reload, `server/*` needs a
  restart of the workspace-managed instance.
