// The pure Camera core (Seam A). No DOM, no network, no disk — just the geometry
// of the Camera: a 16:9 rectangle in Scene Space that the DM frames and the
// Viewer renders through.
//
// This is the one module the DM View (interactive pan/resize), the server store
// (defensive clamping of inbound state) and the Viewer (the Scene→Viewer
// transform) all share, so the rules that decide what players see live in exactly
// one place (spec: "given the Viewer aspect and Scene bounds, produce a valid
// Camera rect on pan/resize, clamped inside the Scene; produce the Scene→Viewer
// transform"). It lives under public/ because the browser can only import static
// assets from there; the server imports it by relative path (ADR-0005).
//
// A Camera is { x, y, w, h } in Scene-Space pixels. Height is always derived from
// width so the 16:9 lock can never drift — callers may pass a stale h and get a
// corrected one back.

// The Viewer's fixed aspect (spec: 16:9, a deliberate v1 simplification).
export const VIEWER_ASPECT = 16 / 9;

// The smallest Camera width we allow, so resizing can't collapse the frame to
// nothing (the deepest zoom). Never larger than what the Scene can hold.
const MIN_CAMERA_W = 120;

// The Camera may zoom out past the Scene's edges (to letterbox a map in the Viewer)
// up to this multiple of the fitting width — so the widest frame is 3× the largest
// 16:9 that fits. Panning still keeps the whole Scene inside the frame (below).
const MAX_OVERSCAN = 3;

function clampNum(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

// The largest 16:9 Camera width that fits inside a Scene of (sw, sh): the full
// width unless that would overflow vertically, in which case the height binds. This
// is the "100%" zoom reference and the default frame — the fit, not the outer cap.
export function maxCameraWidth(sw, sh) {
  return Math.min(sw, sh * VIEWER_ASPECT);
}

// The widest 16:9 Camera the DM may pull to — bigger than the Scene, so they can
// frame the map with margins in the Viewer.
function outerCameraWidth(sw, sh) {
  return maxCameraWidth(sw, sh) * MAX_OVERSCAN;
}

// The largest 16:9 Camera, centred — a Scene's Camera before the DM touches it.
export function defaultCamera(scene) {
  const w = maxCameraWidth(scene.w, scene.h);
  const h = w / VIEWER_ASPECT;
  return { x: (scene.w - w) / 2, y: (scene.h - h) / 2, w, h };
}

// Snap any rect to a valid Camera for `scene`: exactly 16:9, no smaller than the
// minimum and no larger than fits, positioned wholly inside the Scene. Idempotent
// — the single gate every produced Camera passes through.
export function clampCamera(cam, scene) {
  const maxW = outerCameraWidth(scene.w, scene.h);
  const minW = Math.min(MIN_CAMERA_W, maxW);
  const w = clampNum(cam.w, minW, maxW);
  const h = w / VIEWER_ASPECT;
  // Position: when the frame is smaller than the Scene it stays inside it (x in
  // [0, sw-w]); when it's larger, the Scene stays inside the frame (x in [sw-w, 0]).
  // One expression covers both — the bounds just swap sign as w crosses sw.
  const x = clampNum(cam.x, Math.min(0, scene.w - w), Math.max(0, scene.w - w));
  const y = clampNum(cam.y, Math.min(0, scene.h - h), Math.max(0, scene.h - h));
  return { x, y, w, h };
}

// Pan (move) the Camera by (dx, dy) Scene-Space pixels, clamped at the edges.
export function panCamera(cam, dx, dy, scene) {
  return clampCamera({ ...cam, x: cam.x + dx, y: cam.y + dy }, scene);
}

// Which point of the Camera a resize handle holds fixed, as a fraction of the
// Camera's own extent (0 = left/top, 1 = right/bottom): the opposite corner or
// edge stays anchored while the dragged one moves.
const ANCHOR = {
  nw: { fx: 1, fy: 1 },
  ne: { fx: 0, fy: 1 },
  sw: { fx: 1, fy: 0 },
  se: { fx: 0, fy: 0 },
  e: { fx: 0, fy: 0.5 },
  w: { fx: 1, fy: 0.5 },
  n: { fx: 0.5, fy: 1 },
  s: { fx: 0.5, fy: 0 },
};

// Resize (zoom) the Camera by dragging `handle` by (dx, dy). Width is driven by
// the horizontal drag (or the vertical drag through the aspect, for the n/s
// edges); height follows from the 16:9 lock; the handle's opposite anchor stays
// put; then the whole rect is clamped back inside the Scene.
export function resizeCamera(cam, handle, dx, dy, scene) {
  const anchor = ANCHOR[handle] ?? ANCHOR.se;

  // Signed change in width: east grows with +dx, west with -dx; a pure vertical
  // handle maps its drag through the aspect so 16:9 is preserved.
  let dW;
  if (handle.includes('e')) dW = dx;
  else if (handle.includes('w')) dW = -dx;
  else dW = (handle.includes('s') ? dy : -dy) * VIEWER_ASPECT;

  const maxW = outerCameraWidth(scene.w, scene.h);
  const minW = Math.min(MIN_CAMERA_W, maxW);
  const w = clampNum(cam.w + dW, minW, maxW);
  const h = w / VIEWER_ASPECT;

  // Keep the anchored point fixed while the size changes, then clamp into bounds.
  const anchorX = cam.x + anchor.fx * cam.w;
  const anchorY = cam.y + anchor.fy * cam.h;
  const x = anchorX - anchor.fx * w;
  const y = anchorY - anchor.fy * h;
  return clampCamera({ x, y, w, h }, scene);
}

// --- Scene→Viewer transform --------------------------------------------------

// The SVG viewBox that crops a layer to the framed region. Because every Viewer
// layer shares this viewBox over a 16:9 surface, the crop is declarative and
// identical across layers, with no distortion or letterboxing (DESIGN.md).
export function cameraViewBox(cam) {
  return `${cam.x} ${cam.y} ${cam.w} ${cam.h}`;
}

// Map a Scene-Space point into the Viewer's normalized output square: the framed
// region's top-left is (0,0) and its bottom-right (1,1). Points outside the frame
// fall outside [0,1]. The pixel-free form of the Scene→Viewer transform that
// later features (pings, measurements) reuse.
export function projectToViewer(cam, px, py) {
  return { u: (px - cam.x) / cam.w, v: (py - cam.y) / cam.h };
}
