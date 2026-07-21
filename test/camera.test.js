// Seam A — the pure Camera core (public/camera.js).
//
// The Camera is a 16:9 rectangle in Scene Space; these assert the geometry the
// DM View, the server store and the Viewer all share: pan and resize stay locked
// to 16:9 and clamped inside the Scene, and the Scene→Viewer transform maps a
// Scene-Space point into the Viewer's normalized output. Pure functions, no DOM
// — the highest-value, deterministic tests (spec, Seam A).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  VIEWER_ASPECT,
  maxCameraWidth,
  defaultCamera,
  clampCamera,
  panCamera,
  resizeCamera,
  cameraViewBox,
  projectToViewer,
} from '../public/camera.js';

// The 16:10 sample map used elsewhere (aspect 1.6, narrower than 16:9's 1.778,
// so its width limits the Camera) vs. a Scene far wider than 16:9 (height limits).
const MAP = { w: 1600, h: 1000 }; // 16:10 — width-limited
const WIDE = { w: 3000, h: 1000 }; // much wider than 16:9 — height-limited

// The Camera's aspect, to a hair — floating derivation must not drift.
function assertAspect(cam) {
  assert.ok(Math.abs(cam.w / cam.h - VIEWER_ASPECT) < 1e-9, `${cam.w}x${cam.h} is 16:9`);
}

function assertInside(cam, scene) {
  assert.ok(cam.x >= -1e-9 && cam.y >= -1e-9, 'top-left inside the Scene');
  assert.ok(cam.x + cam.w <= scene.w + 1e-9, 'right edge inside the Scene');
  assert.ok(cam.y + cam.h <= scene.h + 1e-9, 'bottom edge inside the Scene');
}

// An oversized (zoomed-out-past-the-Scene) Camera keeps the whole Scene framed.
function assertContainsScene(cam, scene) {
  assert.ok(cam.x <= 1e-9 && cam.y <= 1e-9, 'frame reaches the Scene top-left');
  assert.ok(
    cam.x + cam.w >= scene.w - 1e-9 && cam.y + cam.h >= scene.h - 1e-9,
    'frame covers the whole Scene',
  );
}

// --- Fitting the Scene ------------------------------------------------------

test('maxCameraWidth is limited by the Scene width when the Scene is narrower than 16:9', () => {
  // A 16:10 map (aspect 1.6): its full width gives a 16:9 rect shorter than the
  // Scene, so width is the binding limit.
  assert.equal(maxCameraWidth(MAP.w, MAP.h), MAP.w);
});

test('maxCameraWidth is limited by the Scene width when the Scene is wider than 16:9', () => {
  assert.equal(maxCameraWidth(WIDE.w, WIDE.h), WIDE.h * VIEWER_ASPECT);
});

test('the default Camera is the largest 16:9 rect, centred in the Scene', () => {
  const cam = defaultCamera(MAP);
  assertAspect(cam);
  assertInside(cam, MAP);
  // Widest 16:9 that fits a 1600x1000 map is height-limited: 1600 wide is fine
  // horizontally but 900 tall leaves 50px band top and bottom.
  assert.equal(cam.w, 1600);
  assert.equal(cam.h, 900);
  assert.equal(cam.x, 0);
  assert.equal(cam.y, 50);
});

test('a 16:9 Scene gets a Camera equal to the whole Scene', () => {
  const scene = { w: 1920, h: 1080 };
  const cam = defaultCamera(scene);
  assert.deepEqual(cam, { x: 0, y: 0, w: 1920, h: 1080 });
});

// --- Clamping keeps 16:9 and stays in-bounds --------------------------------

test('clampCamera re-derives height from width so the aspect is always exact', () => {
  // Hand it a distorted rect; it must snap back to 16:9.
  const cam = clampCamera({ x: 100, y: 100, w: 800, h: 999 }, MAP);
  assertAspect(cam);
  assert.equal(cam.h, 800 / VIEWER_ASPECT);
});

test('clampCamera pulls an out-of-bounds Camera back inside the Scene', () => {
  const cam = clampCamera({ x: 1400, y: 900, w: 800, h: 450 }, MAP);
  assertInside(cam, MAP);
  assert.equal(cam.x, 800); // 1600 - 800
  assert.equal(cam.y, 550); // 1000 - 450
});

test('clampCamera caps the width at the overscan limit (zoom out past the Scene)', () => {
  const cam = clampCamera({ x: 0, y: 0, w: 99999, h: 99999 }, MAP);
  assertAspect(cam);
  // The frame may now exceed the Scene — capped at 3× the fitting width — but it
  // still keeps the whole Scene framed.
  assert.equal(cam.w, maxCameraWidth(MAP.w, MAP.h) * 3);
  assertContainsScene(cam, MAP);
});

// --- Pan (move) --------------------------------------------------------------

test('panning a zoomed Camera moves it and clamps at the Scene edges', () => {
  const start = { x: 200, y: 200, w: 800, h: 450 };
  const moved = panCamera(start, 1000, 1000, MAP); // shove far past the edges
  assertAspect(moved);
  assertInside(moved, MAP);
  assert.equal(moved.x, 800); // 1600 - 800, clamped to the right edge
  assert.equal(moved.y, 550); // 1000 - 450, clamped to the bottom edge
});

test('panning within bounds is a pure translation (no zoom)', () => {
  const start = { x: 200, y: 200, w: 800, h: 450 };
  const moved = panCamera(start, -50, 30, MAP);
  assert.deepEqual(moved, { x: 150, y: 230, w: 800, h: 450 });
});

test('a full-width Camera cannot pan horizontally', () => {
  const full = defaultCamera(MAP); // 1600 wide — spans the Scene
  const moved = panCamera(full, 500, 0, MAP);
  assert.equal(moved.x, 0, 'no horizontal room, so x is pinned');
});

// --- Resize (zoom) -----------------------------------------------------------

test('resizing from a corner keeps 16:9 and stays in-bounds', () => {
  const start = { x: 0, y: 50, w: 1600, h: 900 }; // the default on MAP
  const smaller = resizeCamera(start, 'se', -400, 0, MAP); // drag the SE handle in
  assertAspect(smaller);
  assertInside(smaller, MAP);
  assert.equal(smaller.w, 1200);
  assert.equal(smaller.h, 675);
  // The anchored (top-left) corner stays put.
  assert.equal(smaller.x, 0);
  assert.equal(smaller.y, 50);
});

test('resizing an edge handle drives width and derives height, staying 16:9', () => {
  const start = { x: 400, y: 300, w: 800, h: 450 };
  const grown = resizeCamera(start, 'e', 200, 0, MAP); // pull the east edge out
  assertAspect(grown);
  assertInside(grown, MAP);
  assert.equal(grown.w, 1000);
  assert.equal(grown.h, 1000 / VIEWER_ASPECT);
});

test('resizing can zoom out past the Scene, capped at the overscan limit', () => {
  const start = defaultCamera(MAP);
  const huge = resizeCamera(start, 'se', 5000, 0, MAP); // yank it way out
  assertAspect(huge);
  assert.equal(huge.w, maxCameraWidth(MAP.w, MAP.h) * 3);
  assertContainsScene(huge, MAP);
});

test('resizing clamps to a minimum size (deepest zoom) rather than collapsing', () => {
  const start = { x: 700, y: 400, w: 800, h: 450 };
  const tiny = resizeCamera(start, 'se', -100000, 0, MAP);
  assertAspect(tiny);
  assertInside(tiny, MAP);
  assert.ok(tiny.w > 0, 'never collapses to zero');
});

// --- Scene→Viewer transform --------------------------------------------------

test('cameraViewBox is the SVG viewBox for the framed region', () => {
  assert.equal(cameraViewBox({ x: 480, y: 240, w: 896, h: 504 }), '480 240 896 504');
});

test('projectToViewer maps the Camera corners to the unit output square', () => {
  const cam = { x: 480, y: 240, w: 896, h: 504 };
  assert.deepEqual(projectToViewer(cam, 480, 240), { u: 0, v: 0 }); // top-left → (0,0)
  assert.deepEqual(projectToViewer(cam, 480 + 896, 240 + 504), { u: 1, v: 1 }); // bottom-right → (1,1)
  assert.deepEqual(projectToViewer(cam, 480 + 448, 240 + 252), { u: 0.5, v: 0.5 }); // centre
});

test('projectToViewer places a point outside the frame outside the unit square', () => {
  const cam = { x: 0, y: 0, w: 800, h: 450 };
  const p = projectToViewer(cam, 1200, 900); // well past the framed region
  assert.ok(p.u > 1 && p.v > 1, 'off-frame points fall beyond [0,1]');
});
