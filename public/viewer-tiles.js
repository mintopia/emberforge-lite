// The Viewer's background Tile layer: the rotation-aware half of rendering the
// Presented Scene's background from its Tile Pyramid (CONTEXT.md, ADR-0017).
//
// The DM View culls Tiles against the stage viewport (public/app.js). The Viewer
// crops instead to the Camera rect, scaled to fill a fixed 16:9 output box — and
// the Camera can be turned in 90° steps, which is the one thing this module exists
// to get right: a quarter-turn Camera frames a 9:16 rect that fills the screen on
// its side, so the displayed width/height are transposed and the on-screen density
// (which picks the Pyramid Level) must come from the post-rotation bounding box.
//
// It lives under public/ so the browser can import it (ADR-0005), and it leans on
// the shared geometry module for all Tile math (levelCount/levelScale/tilesInRect/
// selectLevel) — that math is never re-derived here, only fed the right density.
//
// Terms: Viewer, Camera, Presented Scene, Tile Pyramid, Pyramid Level, Scene Space.

import { normalizeRotation, VIEWER_ASPECT } from './camera.js';
import { selectLevelSticky, levelCount, tilesInRect, tileRenderRect } from './tile-geometry.js';

// The 16:9 output box (CSS px) the Viewer paints into, for a window of
// `innerW × innerH`. This mirrors the `.viewer-out` element sized by
// `width: min(100vw, 177.78vh); aspect-ratio: 16/9` — the largest 16:9 rect that
// fits the window, letterboxed on the off-aspect axis. Deriving it from the window
// (rather than measuring a live element) keeps the density a pure function, so the
// Level can be picked before the stage exists — on the very first frame of a Scene.
export function viewerOutputBox(innerW, innerH) {
  const w = Math.min(innerW, innerH * VIEWER_ASPECT);
  return { w, h: w / VIEWER_ASPECT };
}

// Device pixels per Scene-Space pixel across the Camera rect, per Scene-Space axis
// — ROTATION-AWARE. Upright (0/180) the Camera rect is 16:9 and maps straight onto
// the box: X spans the box width, Y spans the box height. On a quarter turn (90/270)
// the rect is 9:16 and the box is transposed before the turn, so Scene-Space X spans
// the box HEIGHT and Scene-Space Y spans the box WIDTH. Feeding these to selectLevel
// is what makes the Pyramid Level density-correct at every Camera rotation; the
// naive (un-transposed) mapping decodes the wrong Level on a turned Viewer.
export function viewerTileDensity(cam, box, dpr = 1) {
  const transposed = normalizeRotation(cam.rotation) % 180 !== 0;
  const spanX = transposed ? box.h : box.w; // display px along Scene-Space X (cam.w)
  const spanY = transposed ? box.w : box.h; // display px along Scene-Space Y (cam.h)
  return { x: (spanX / cam.w) * dpr, y: (spanY / cam.h) * dpr };
}

// The culled Tile set for the Viewer at the current Camera and window: the
// display-matched detail Level, the coarser `L+1` fallback under it as a gap-
// filler, and the single coarsest Tile as an always-on base beneath both — each
// detail/fallback Tile restricted to those whose render rects intersect the Camera
// rect in Scene Space. Mirrors the DM View's cull (app.js): the Level is picked
// with hysteresis off the rotation-aware density (a slow DM zoom parked on a Level
// boundary must not flip-flop the whole Tile set), and the base Tile guarantees
// full coverage so a Level change can never expose a gap. `native` is the
// background's native pixel size `{ w, h }`; `prevLevel` is the Level chosen last
// cull (null on the first, or after a background swap) for the hysteresis to hold.
// Returns `{ level, fallbackLevel, base, detail, fallback }`, each Tile
// `{ col, row, rect, level }` ready to drop onto an SVG <image>.
export function viewerBackgroundTiles(native, cam, box, dpr = 1, prevLevel = null) {
  const density = viewerTileDensity(cam, box, dpr);
  const maxLevel = levelCount(native) - 1;
  const level = selectLevelSticky(native, density.x, density.y, prevLevel);
  const fallbackLevel = Math.min(level + 1, maxLevel);
  const rect = { x: cam.x, y: cam.y, w: cam.w, h: cam.h };
  // The coarsest Tile covers the whole background in one small image; keyed on
  // maxLevel it never swaps out on a Level change, so it stays decoded underneath
  // as a permanent cover — no blank ever shows through mid-transition.
  const base = [{ level: maxLevel, col: 0, row: 0, rect: tileRenderRect(native, maxLevel, 0, 0) }];
  const detail = tilesInRect(native, level, rect).map((t) => ({ ...t, level }));
  const fallback =
    fallbackLevel !== level
      ? tilesInRect(native, fallbackLevel, rect).map((t) => ({ ...t, level: fallbackLevel }))
      : [];
  return { level, fallbackLevel, base, detail, fallback };
}

// The URL of one background Tile, served from its nested Pyramid path by the
// hardened multi-segment /assets resolver (issue #81) — the same scheme the DM
// View uses (ADR-0017).
export function tileUrl(campaignId, sceneId, baseId, level, col, row) {
  return `/assets/${campaignId}/${sceneId}/tiles/${encodeURIComponent(baseId)}/${level}/${col}_${row}.webp`;
}

// The Viewer's renderSeq supersede pattern as a reusable async gate (ADR-0017).
// Each `run` captures a monotonically increasing token, awaits its decode, and
// applies ONLY if no newer `run` has started since — so a Camera move whose Tiles
// decode slowly can never land its older, coarser frame over a newer one. Returns
// whether the update applied. This is the same pattern the Viewer already uses to
// order its fog/lighting frames, scoped here to the Tile layer.
export function createSupersedeGate() {
  let seq = 0;
  return {
    async run(decode, apply) {
      const token = ++seq;
      await decode();
      if (token !== seq) return false; // a newer update superseded this one
      apply();
      return true;
    },
  };
}
