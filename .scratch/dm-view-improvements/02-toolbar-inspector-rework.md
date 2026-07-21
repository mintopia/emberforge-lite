# DM View — toolbar / inspector rework

Seven UI issues raised against the DM View. All client-side (`public/`).

## Decisions (confirmed with user)
- **Scene actions** → the inspector Scene header (Rename / Duplicate / Delete act on
  the open scene, beside the existing "Put on air"). Campaign rename/delete become
  hover-revealed on the campaign row. `+Scene` / `+Campaign` stay in the library.
- **Select tool** → click an overlay or the Camera frame to select it (handles) and
  move/scale it directly; selecting an overlay opens & scrolls the inspector Overlays
  section. Empty-map drag pans.

## New model
- **Toolbar = canvas-interaction tools only**: `select`, `fog-reveal`, `fog-hide`,
  `ruler`, `cone`, `circle`, `square`, `ping`. Grid & Overlays are no longer tools.
  `fogBrush.mode` / `measureTool.shape` are derived from the active tool.
- **Inspector = collapsible accordion**: pinned Scene header + `<details>` sections
  Grid, Overlays, and a contextual tool-options section (fog brush size/softness,
  measure visibility + list, select/ping hints). Whole panel folds to a re-open tab;
  per-section open state persisted view-local.
- **Camera** manipulable only under Select (inert in other tools so fog/measure/ping
  gestures aren't blocked). Empty-map pan is Select-tool now (was Grid).

## Tasks (map to the 7 issues)
1. Grid + Overlays move to the inspector accordion (off the toolbar).
2. Measurement shapes → four separate toolbar icons (Ruler/Cone/Circle/Square).
3. Fog reveal/hide → two separate toolbar icons.
4. Scene-row buttons removed → scene actions in the inspector header.
5. All browser dialogs → HTML modals (`prompt()` → `promptDialog()`; confirm already done).
6. Inspector is an accordion + collapsible.
7. Select tool for picking/focusing canvas elements.

## Notes
- Hotkeys: G config, V select, L overlays, R reveal, H hide, M ruler, C cone,
  O circle, Q square, P ping.
- `node --test` must stay green.

## Follow-up round (iterated live with the user)
Toolbar/inspector reshaped further across commits 1597a3f → f7bf442:
- Toolbar: icon-only; SVG pointer (Select), SVG clouds (Reveal hollow / Hide filled),
  SVG gear (Config), SVG image (Overlays). Spans full width above stage+inspector.
  Go Live (fixed footprint, far left) · tools (left-aligned) · Config (far right).
- Config is a **tool** now; its inspector is **tabbed** (Scene = background + Camera
  lock; Grid). Every other tool shows a single context panel — no accordions. Select
  has no panel, so the inspector **collapses**. Overlays got their own tool + panel.
- Grid **show/hide** moved to the **status bar** (display controls live there).
- Scene rename/dup/delete are SVG icons in the Config scene header (fixed the missing
  emoji delete glyph). Redundant On-air labels dropped (toolbar carries it).
- **Ping**: configurable radius (ft) + colour. Colour = **swatch picker** (predefined
  row + custom row + "+"); custom colours are **server state** (`state.customColors`,
  `palette/add|update|remove`), persisted + validated + deduped. HSL composer edits a
  saved colour. Grid line colour uses the same **HSL sliders** (real gradient tracks).
- Default tool on opening a Scene = Select.

## Deploy note
Client changes (public/*) are live on browser reload. The `server/store.js` palette
handling needs a **server restart** to take effect (the running :4173 instance is
workspace-managed and still on old code).
