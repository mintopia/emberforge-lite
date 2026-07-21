# DM View functional improvements

Seven functional issues raised against the DM View. All client-side (the server
already supports editing a non-presented Scene — see `server/index.js:431`).

## Issues

1. **Switching a Scene should not put it On Air.** Decouple "the Scene the DM is
   editing/viewing" (`editingSceneId`, view-local) from "the Presented Scene"
   (`state.presentedSceneId`, server truth). Clicking a Scene in the library now
   *opens it for editing*; a distinct **Put on air** action presents it.

2. **Zoom & pan the Scene in the DM View.** A DM-local `view = {zoom, panX, panY}`
   applied as a CSS transform on `.scene-canvas`. Wheel zooms (anchored at the
   cursor); middle-drag or Space+drag pans. All screen→Scene-Space math already
   reads the live `getBoundingClientRect()`, which is post-transform, so pointer
   tools stay correct for free.

3. **Status bar.** Bottom strip of the stage: live cursor pixel position in Scene
   Space, plus zoom out / % (click = fit) / zoom in / Fit controls.

4. **Collapsible library.** A collapse toggle folds the Campaign/Scene rail away
   to give the stage more room; a slim re-open tab brings it back.

5. **Right-hand inspector holds Scene details + background.** A persistent Scene
   header at the top of the inspector: name, dimensions, On-air state + Put on air,
   background thumbnail + Set/Replace background, and the Camera lock. The per-tool
   panel renders below it. Removed the background button from the stage.

6. **Lock layers & the Camera.** View-local locks: a Camera lock (frame can't be
   dragged/resized) in the Scene header, and a per-Overlay lock in the Overlays
   list (locked overlays can't be moved/scaled and show no handles).

7. **Fog brush cursor.** With the Fog tool active, a ring follows the cursor over
   the map at the true brush radius (scaled by the current zoom), tinted for
   reveal vs hide.

## Notes
- Pan/zoom is view-local (per DM window, reset on reload / Scene change).
- Measurements & Pings re-key to `editingSceneId`; broadcasts tagged with that id
  are ignored by the Viewer unless that Scene is also the Presented Scene, which
  is the correct behaviour (you only reach players with what's On Air).

## Follow-ups (round 2)
- **Locks are now persistent**, not view-local. `scene.cameraLocked` +
  `scene/set-camera-lock`, and `overlay.locked` + `overlay/set-lock` — persisted
  per Scene and mirrored across DM windows (edit-only; never changes the Viewer).
- **Docked toolbar**: the floating tool pill is now a bar docked across the top of
  the stage (tools left, On-air/Put-on-air right), out of the map's pointer area.
- **Panning fix**: plain left-drag on the map now pans with the Grid tool (plus
  the existing middle-drag / Space+drag). The map shows a grab cursor.
- **Colour**: switch toggles are ember (were azure); Measurement rulers brightened
  (thicker stroke + glow, brighter labels) — ember for DM-only, azure for shared.

## Follow-ups (round 3)
- **Zoom-stable chrome.** The DM view zoom is one CSS `scale()` on the canvas, so
  chrome layered over the map used to balloon/shrink with it (a grab handle went
  12px → 29px at 244%). `applyView` now publishes `--zoom` on the canvas and the
  Camera frame border, its grab handles, the Overlay edit handles, and the
  Measurement ruler strokes + labels counter-scale by `calc(… / var(--zoom))` to
  hold a constant on-screen size. Handles re-centre on their corner via translate
  percentages so resizing them never nudges them off the frame. `var(--zoom, 1)`
  fallback leaves the Viewer (no DM zoom) untouched.

## Follow-ups (round 4)
- **Grid line: constant thickness + editable colour/thickness.** The grid line now
  counter-scales against `--zoom` like the other chrome, so it holds a constant
  on-screen thickness. `grid.color` (hex) and `grid.lineWidth` (px) are new,
  persisted grid fields (through `normalizeGrid`, so `scene/set-grid` handles them
  with no new message); the Grid inspector gains a colour swatch and a thickness
  slider. Both the DM path and the Viewer path carry them as `--grid-color` /
  `--grid-line-width` CSS vars. A fixed 0.5 base opacity keeps the grid an overlay
  whatever colour is chosen (opacity itself isn't exposed yet).

## Follow-ups (round 5)
- **Grid opacity editable.** `grid.opacity` (0..1, default 0.5) joins colour and
  thickness as a persisted grid field; the inspector adds a Line-opacity % slider
  (converted to a 0..1 fraction on the way to the store). Carried through as
  `--grid-opacity`; the DM-only (hidden-from-Viewer) grid shows at 0.6× the chosen
  opacity so the "not live" dashed cue still reads. `pxRange` now emits its unit so
  the live readout shows "%" rather than a hardcoded "px".
