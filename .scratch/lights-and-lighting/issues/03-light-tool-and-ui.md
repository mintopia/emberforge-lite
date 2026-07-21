# 03 — Light tool, markers, selection, inspector, Scene-tab Ambient controls

Type: task
Status: resolved

## Answer

Light tool (key L, flame icon, own group) with view-local tool panel; click
places; markers always visible in DM View with doused/DM-only/selected states;
Select drags marker (move) and ring grip (radius, whole feet); group move
carries lights; Lit/Doused switch + emission fields + delete in the selection
panel; Ambient Light block (Level, Colour, view-local preview toggle) on the
Scene tab; "Affected by lighting" on Text/Drawing panels; list row glyph/name.
Two gesture bugs found live and fixed: rect measured off a detached canvas
(NaN patches) and the radius grip racing the marquee dispatcher. All verified
in-browser; 321 tests green.
Blocked by: 02

All the DM-facing controls.

- Toolbar: `{ id:'light', label:'Light', key:'L', group:'light' }` before
  Ping; flame/bulb icon on the shared SVG icon fabric.
- Tool panel (view-local, Drawing/Text pattern): Colour, Intensity, Radius
  (ft), Falloff, Flicker, Animation, Speed for the *next* Light. Click on the
  map places it (born Lit/Visible/Shared) and keeps the tool active.
- DM markers: always rendered in DM View (every tool), never on the Viewer.
  States: normal / doused (dimmed, struck) / DM-only (violet signal) — reuse
  the row/handle signal language. Transient editors obey the
  mousedown-open + renderInspector-guard rule (see memory: repaint races).
- Selection: Select-tool click or list row. Selected Light = marker + radius
  ring; drag marker moves (`object/update` x/y), drag ring resizes radius
  (live ft readout). No rotation, no rect frame. Locked ⇒ row-pick only,
  handles inert.
- Inspector config for a selected Light: Lit/Doused toggle + the same knobs
  as the tool panel; object-list row gets the standard eye/padlock/share.
- Scene tab (Config): Ambient Light block — Light Level slider + Colour
  picker (`scene/set-lighting`) + the view-local **full-strength preview**
  toggle (never persisted/synced).
- Text/Drawing config panels gain "Affected by lighting" (`litBy`).

Done when a DM can rig, douse/re-light, retune, and preview a scene without
touching a file, and the object list treats lights like any Object.
