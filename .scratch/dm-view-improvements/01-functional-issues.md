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
- Locks and pan/zoom are view-local (per DM window, reset on reload / Scene
  change). No schema/server change.
- Measurements & Pings re-key to `editingSceneId`; broadcasts tagged with that id
  are ignored by the Viewer unless that Scene is also the Presented Scene, which
  is the correct behaviour (you only reach players with what's On Air).
