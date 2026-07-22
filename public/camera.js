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
// A Camera is { x, y, w, h, rotation } in Scene-Space pixels. Height is always
// derived from width so the aspect lock can never drift — callers may pass a
// stale h and get a corrected one back. `rotation ∈ {0,90,180,270}` (default 0)
// spins the framed region on the Viewer's screen in fixed 90° steps: upright
// (0/180) the rect is 16:9, on its side (90/270) it is 9:16 in Scene Space so the
// turned region still fills the 16:9 screen undistorted.

// The Viewer's fixed aspect (spec: 16:9, a deliberate v1 simplification).
export const VIEWER_ASPECT = 16 / 9;

// The legal 90°-step rotations. Anything else is snapped to the nearest step
// (below), so a stray value can never leave the Camera at a free angle.
const ROTATIONS = [0, 90, 180, 270];

// Snap any inbound rotation to a legal step: whole 90° turns modulo 360, and a
// missing/odd value reads as upright — the defensive gate the store leans on.
export function normalizeRotation(rotation) {
  const r = Math.round(Number(rotation) / 90) * 90;
  if (!Number.isFinite(r)) return 0;
  return ((r % 360) + 360) % 360;
}

// The Scene-Space aspect of the framed rect for a rotation: 16:9 upright, its
// reciprocal (9:16) on its side. Because the Viewer turns the region, the rect
// must carry the swapped aspect so the 16:9 screen fills without distortion.
export function cameraAspect(rotation) {
  return normalizeRotation(rotation) % 180 === 0 ? VIEWER_ASPECT : 1 / VIEWER_ASPECT;
}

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

// The largest Camera width of the given aspect that fits inside a Scene of
// (sw, sh): the full width unless that would overflow vertically, in which case
// the height binds. This is the "100%" zoom reference and the default frame — the
// fit, not the outer cap. A rotated Camera frames a 9:16 rect, so its fitting
// width is smaller; pass the rotation and the swap is honoured.
export function maxCameraWidth(sw, sh, rotation = 0) {
  const aspect = cameraAspect(rotation);
  return Math.min(sw, sh * aspect);
}

// The widest Camera the DM may pull to — bigger than the Scene, so they can
// frame the map with margins in the Viewer.
function outerCameraWidth(sw, sh, rotation) {
  return maxCameraWidth(sw, sh, rotation) * MAX_OVERSCAN;
}

// The largest 16:9 Camera, centred — a Scene's Camera before the DM touches it.
// A fresh Camera is always upright.
export function defaultCamera(scene) {
  const w = maxCameraWidth(scene.w, scene.h);
  const h = w / VIEWER_ASPECT;
  return { x: (scene.w - w) / 2, y: (scene.h - h) / 2, w, h, rotation: 0 };
}

// Snap any rect to a valid Camera for `scene`: exactly the rotation's aspect (16:9
// upright, 9:16 on its side), no smaller than the minimum and no larger than fits,
// positioned wholly inside the Scene, on a legal 90° step. Idempotent — the single
// gate every produced Camera passes through, so a rotated Camera can never be
// "corrected" back to 16:9.
export function clampCamera(cam, scene) {
  const rotation = normalizeRotation(cam.rotation);
  const aspect = cameraAspect(rotation);
  const maxW = outerCameraWidth(scene.w, scene.h, rotation);
  const minW = Math.min(MIN_CAMERA_W, maxW);
  const w = clampNum(cam.w, minW, maxW);
  const h = w / aspect;
  // Position: when the frame is smaller than the Scene it stays inside it (x in
  // [0, sw-w]); when it's larger, the Scene stays inside the frame (x in [sw-w, 0]).
  // One expression covers both — the bounds just swap sign as w crosses sw.
  const x = clampNum(cam.x, Math.min(0, scene.w - w), Math.max(0, scene.w - w));
  const y = clampNum(cam.y, Math.min(0, scene.h - h), Math.max(0, scene.h - h));
  return { x, y, w, h, rotation };
}

// Pan (move) the Camera by (dx, dy) Scene-Space pixels, clamped at the edges.
// The rotation rides along untouched (clampCamera reads it off the spread cam).
export function panCamera(cam, dx, dy, scene) {
  return clampCamera({ ...cam, x: cam.x + dx, y: cam.y + dy }, scene);
}

// Rotate the Camera one 90° step about its rect centre, `dir` 'cw' or 'ccw'. The
// rect turns literally — its width and height swap — so the same pixels stay
// framed, just on their side; the aspect flips 16:9↔9:16 to match, then the whole
// rect is clamped back inside the Scene (a turned frame can poke past an edge).
// The centre is preserved when bounds allow.
export function rotateCamera(cam, dir, scene) {
  const step = dir === 'ccw' ? -90 : 90;
  const rotation = normalizeRotation(normalizeRotation(cam.rotation) + step);
  const cx = cam.x + cam.w / 2;
  const cy = cam.y + cam.h / 2;
  const w = cam.h; // literal 90° turn about the centre: width and height swap
  const h = cam.w;
  return clampCamera({ x: cx - w / 2, y: cy - h / 2, w, h, rotation }, scene);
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
  const rotation = normalizeRotation(cam.rotation);
  const aspect = cameraAspect(rotation);

  // Signed change in width: east grows with +dx, west with -dx; a pure vertical
  // handle maps its drag through the aspect so the frame's aspect is preserved.
  let dW;
  if (handle.includes('e')) dW = dx;
  else if (handle.includes('w')) dW = -dx;
  else dW = (handle.includes('s') ? dy : -dy) * aspect;

  const maxW = outerCameraWidth(scene.w, scene.h, rotation);
  const minW = Math.min(MIN_CAMERA_W, maxW);
  const w = clampNum(cam.w + dW, minW, maxW);
  const h = w / aspect;

  // Keep the anchored point fixed while the size changes, then clamp into bounds.
  const anchorX = cam.x + anchor.fx * cam.w;
  const anchorY = cam.y + anchor.fy * cam.h;
  const x = anchorX - anchor.fx * w;
  const y = anchorY - anchor.fy * h;
  return clampCamera({ x, y, w, h, rotation }, scene);
}

// --- Scene→Viewer transform --------------------------------------------------

// The SVG viewBox that crops a layer to the framed region. Because every Viewer
// layer shares this viewBox over a 16:9 surface, the crop is declarative and
// identical across layers, with no distortion or letterboxing (DESIGN.md).
export function cameraViewBox(cam) {
  return `${cam.x} ${cam.y} ${cam.w} ${cam.h}`;
}

// Map a Scene-Space point into the Viewer's normalized output square: the players'
// screen top-left is (0,0) and its bottom-right (1,1). Points outside the frame
// fall outside [0,1]. The pixel-free form of the Scene→Viewer transform that later
// features (pings, measurements) reuse — so it grows the Camera rotation: the
// framed region turns to put its marked edge at screen-top, and this returns where
// a point actually lands for the players, not just its place in the raw rect.
export function projectToViewer(cam, px, py) {
  const u0 = (px - cam.x) / cam.w;
  const v0 = (py - cam.y) / cam.h;
  switch (normalizeRotation(cam.rotation)) {
    case 90:
      return { u: 1 - v0, v: u0 };
    case 180:
      return { u: 1 - u0, v: 1 - v0 };
    case 270:
      return { u: v0, v: 1 - u0 };
    default:
      return { u: u0, v: v0 };
  }
}

// Which Camera-frame edge ends up at the top of the players' screen for a rotation
// — the DM View marks it so the orientation is always legible (ticket 12). CW
// steps walk the edge round: top at 0, right at 90, bottom at 180, left at 270.
export function viewerTopEdge(rotation) {
  return ['top', 'right', 'bottom', 'left'][normalizeRotation(rotation) / 90];
}
