// Seam A — the pure Measurement core (public/measure.js).
//
// A Measurement is an ephemeral shape (ruler, cone, circle, square) the DM draws
// in Scene Space, sized in feet through the Grid scale. These assert the thing the
// ticket names as Seam A: each shape's size-in-feet computation — a 30 ft cone
// drawn on the map is really 30 ft — plus the normalization gate and the geometry
// each shape renders. Pure functions, no DOM (spec, story 41; ticket 09).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SHAPES,
  normalizeMeasurement,
  measurementPixels,
  measurementFeet,
  measurementLabel,
  measurementLabelPoint,
  measurementShapeSvg,
  measurementSvg,
  measurementRegion,
  measurementAnchors,
  regionHitsRect,
  rotateAboutDeg,
  squareLocalRect,
} from '../public/measure.js';

// A 70 px / 5 ft square grid → 14 px per foot: the scale the shapes below read
// distance through (matches the Grid core's own tests).
const GRID = { type: 'square', cell: 70, feetPerCell: 5 };

// --- normalization ----------------------------------------------------------

test('normalizeMeasurement coerces junk to a sane, complete shape', () => {
  const m = normalizeMeasurement({ shape: 'blob', origin: { x: 'x' }, end: null });
  assert.equal(m.shape, 'ruler'); // unknown shape → ruler
  assert.deepEqual(m.origin, { x: 0, y: 0 }); // NaN coords → 0
  assert.deepEqual(m.end, { x: 0, y: 0 });
  assert.equal(m.shared, false); // absent → DM-only, never accidentally shared
});

test('normalizeMeasurement only shares on an explicit true', () => {
  assert.equal(normalizeMeasurement({ shared: true }).shared, true);
  assert.equal(normalizeMeasurement({ shared: 'yes' }).shared, false);
  assert.equal(normalizeMeasurement({ shared: 1 }).shared, false);
});

test('every advertised shape is accepted as-is', () => {
  for (const shape of SHAPES) {
    assert.equal(normalizeMeasurement({ shape }).shape, shape);
  }
});

// --- size in feet: ruler ----------------------------------------------------

test('a ruler measures the straight-line distance between its ends', () => {
  // 140 px horizontal at 14 px/ft = 10 ft (two 5-ft cells).
  const ruler = { shape: 'ruler', origin: { x: 10, y: 20 }, end: { x: 150, y: 20 } };
  assert.equal(measurementPixels(ruler), 140);
  assert.equal(measurementFeet(GRID, ruler), 10);
  assert.equal(measurementLabel(GRID, ruler), '10 ft');
});

test('a ruler measures a diagonal through the same scale', () => {
  // 3-4-5 triangle: 42px × 56px legs → 70px hypotenuse → 5 ft.
  const ruler = { shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 42, y: 56 } };
  assert.equal(measurementPixels(ruler), 70);
  assert.equal(measurementFeet(GRID, ruler), 5);
});

// --- size in feet: cone -----------------------------------------------------

test('a cone is sized by its length, so a 30 ft cone is really 30 ft', () => {
  // 30 ft at 14 px/ft = 420 px long, in any direction.
  const cone = { shape: 'cone', origin: { x: 100, y: 100 }, end: { x: 100, y: 520 } };
  assert.equal(measurementPixels(cone), 420);
  assert.equal(measurementFeet(GRID, cone), 30);
  assert.equal(measurementLabel(GRID, cone), '30 ft');
});

// --- size in feet: circle ---------------------------------------------------

test('a circle is sized by its radius (centre to dragged edge)', () => {
  // radius 280 px = 20 ft.
  const circle = { shape: 'circle', origin: { x: 200, y: 200 }, end: { x: 200, y: 480 } };
  assert.equal(measurementPixels(circle), 280);
  assert.equal(measurementFeet(GRID, circle), 20);
  assert.equal(measurementLabel(GRID, circle), '20 ft');
});

// --- size in feet: square ---------------------------------------------------

test('a square is sized by its side, the larger axis of the drag', () => {
  // drag 210 px across, 70 px down → the square is 210 px (15 ft) on a side.
  const square = { shape: 'square', origin: { x: 0, y: 0 }, end: { x: 210, y: 70 } };
  assert.equal(measurementPixels(square), 210);
  assert.equal(measurementFeet(GRID, square), 15);
  assert.equal(measurementLabel(GRID, square), '15 ft');
});

test('a square measures the same dragged toward any quadrant', () => {
  const base = { shape: 'square', origin: { x: 300, y: 300 } };
  for (const end of [
    { x: 440, y: 300 },
    { x: 160, y: 300 },
    { x: 300, y: 440 },
    { x: 160, y: 160 },
  ]) {
    assert.equal(measurementFeet(GRID, { ...base, end }), 10); // 140 px = 10 ft
  }
});

// --- scale honours the Grid -------------------------------------------------

test('a coarser Grid scale reports fewer feet for the same pixels', () => {
  // Same 140 px ruler, but 70 px cells now span 10 ft → 7 px/ft → 20 ft.
  const ruler = { shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 140, y: 0 } };
  assert.equal(measurementFeet({ type: 'square', cell: 70, feetPerCell: 10 }, ruler), 20);
});

test('a hex Grid measures Measurements through its across-flats scale', () => {
  // 80 px hex step at 5 ft → 16 px/ft; a 160 px ruler is 10 ft.
  const ruler = { shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 160, y: 0 } };
  assert.equal(measurementFeet({ type: 'hex', orientation: 'pointy', cell: 80, feetPerCell: 5 }, ruler), 10);
});

// --- geometry ---------------------------------------------------------------

test('each shape renders its own SVG primitive', () => {
  const o = { x: 0, y: 0 };
  const e = { x: 100, y: 0 };
  assert.match(measurementShapeSvg({ shape: 'ruler', origin: o, end: e }), /^<line /);
  assert.match(measurementShapeSvg({ shape: 'circle', origin: o, end: e }), /^<circle /);
  assert.match(measurementShapeSvg({ shape: 'square', origin: o, end: e }), /^<rect /);
  assert.match(measurementShapeSvg({ shape: 'cone', origin: o, end: e }), /^<polygon /);
});

test('a circle renders centred on its origin with the dragged radius', () => {
  const svg = measurementShapeSvg({ shape: 'circle', origin: { x: 200, y: 200 }, end: { x: 200, y: 480 } });
  assert.match(svg, /cx="200"/);
  assert.match(svg, /cy="200"/);
  assert.match(svg, /r="280"/);
});

test('a square rubber-bands from its origin corner toward the drag', () => {
  // dragging up-left, the rect grows up-left from the origin corner.
  const svg = measurementShapeSvg({ shape: 'square', origin: { x: 300, y: 300 }, end: { x: 160, y: 160 } });
  assert.match(svg, /x="160"/);
  assert.match(svg, /y="160"/);
  assert.match(svg, /width="140"/);
  assert.match(svg, /height="140"/);
});

test('a cone is a triangle whose end is as wide as it is long', () => {
  // 400 px straight down: base corners sit ±200 px either side of the base centre.
  const svg = measurementShapeSvg({ shape: 'cone', origin: { x: 500, y: 100 }, end: { x: 500, y: 500 } });
  const pts = svg.match(/points="([^"]+)"/)[1].split(' ').map((p) => p.split(',').map(Number));
  assert.deepEqual(pts[0], [500, 100]); // apex at origin
  const xs = pts.map((p) => p[0]).sort((a, b) => a - b);
  assert.equal(xs[0], 300); // left base corner, 200 px left of centre
  assert.equal(xs[2], 700); // right base corner, 200 px right of centre
  assert.ok(pts.slice(1).every((p) => p[1] === 500)); // both base corners at the far end
});

test('measurementSvg tags shared vs DM-only and carries the size label', () => {
  const base = { shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 140, y: 0 } };
  const shared = measurementSvg(GRID, { ...base, shared: true });
  const dm = measurementSvg(GRID, { ...base, shared: false });
  assert.match(shared, /class="measure measure--shared"/);
  assert.match(dm, /class="measure measure--dm"/);
  assert.match(shared, />10 ft<\/text>/);
});

test('the size label sits at the shape’s centre', () => {
  assert.deepEqual(
    measurementLabelPoint({ shape: 'circle', origin: { x: 200, y: 150 }, end: { x: 400, y: 150 } }),
    { x: 200, y: 150 },
  );
  assert.deepEqual(
    measurementLabelPoint({ shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 100, y: 200 } }),
    { x: 50, y: 100 },
  );
});

// --- measurementRegion (grid-highlight geometry) ----------------------------

test('measurementRegion describes each shape with a correct bounding box', () => {
  const circle = measurementRegion({ shape: 'circle', origin: { x: 100, y: 100 }, end: { x: 130, y: 140 } });
  assert.equal(circle.kind, 'circle');
  assert.equal(circle.r, 50); // 3-4-5 → dist 50
  assert.deepEqual(circle.bbox, [50, 50, 150, 150]);

  const square = measurementRegion({ shape: 'square', origin: { x: 20, y: 20 }, end: { x: 120, y: 60 } });
  assert.equal(square.kind, 'rect');
  assert.equal(square.w, 100); // side = larger drag axis
  assert.deepEqual(square.bbox, [20, 20, 120, 120]);

  const ruler = measurementRegion({ shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 40, y: 30 } });
  assert.equal(ruler.kind, 'seg');
  assert.deepEqual(ruler.bbox, [0, 0, 40, 30]);

  const cone = measurementRegion({ shape: 'cone', origin: { x: 0, y: 0 }, end: { x: 100, y: 0 } });
  assert.equal(cone.kind, 'tri');
  assert.equal(cone.pts.length, 3);
  // apex at origin; base corners at (100, ±50) → the 5e cone as wide as it is long.
  assert.deepEqual(cone.bbox, [0, -50, 100, 50]);
});

// --- measurementAnchors ------------------------------------------------------

test('anchors sit on the raw endpoints for ruler/cone/circle', () => {
  const m = { shape: 'ruler', origin: { x: 10, y: 20 }, end: { x: 110, y: 40 } };
  assert.deepEqual(measurementAnchors(m), { origin: { x: 10, y: 20 }, end: { x: 110, y: 40 } });
});

test('a square’s far anchor is its rendered corner, not the raw end', () => {
  // Dragged 100 right but only 30 down: the side rubber-bands to 100, so the
  // rendered far corner is (100, 100) from the origin — the raw end sits inside.
  const m = { shape: 'square', origin: { x: 0, y: 0 }, end: { x: 100, y: 30 } };
  assert.deepEqual(measurementAnchors(m).end, { x: 100, y: 100 });
  // Dragged into the opposite quadrant: the corner follows the drag's direction.
  const back = { shape: 'square', origin: { x: 100, y: 100 }, end: { x: 40, y: 90 } };
  assert.deepEqual(measurementAnchors(back).end, { x: 40, y: 40 });
});

// --- rotation (ticket 03) ----------------------------------------------------

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('rotation defaults to 0, wraps mod 360, and shrugs off junk', () => {
  assert.equal(normalizeMeasurement({ shape: 'square' }).rotation, 0);
  assert.equal(normalizeMeasurement({ shape: 'square', rotation: 450 }).rotation, 90);
  assert.equal(normalizeMeasurement({ shape: 'square', rotation: -90 }).rotation, 270);
  assert.equal(normalizeMeasurement({ shape: 'square', rotation: 'spin' }).rotation, 0);
});

test('rotation only sticks to squares — end-swing shapes zero it', () => {
  // Ruler/cone/circle rotate by swinging `end` about `origin` (ADR-0007); the
  // gate enforces the invariant rather than storing a second, ignored angle.
  assert.equal(normalizeMeasurement({ shape: 'ruler', rotation: 90 }).rotation, 0);
  assert.equal(normalizeMeasurement({ shape: 'cone', rotation: 45 }).rotation, 0);
  assert.equal(normalizeMeasurement({ shape: 'circle', rotation: 45 }).rotation, 0);
});

test('squareLocalRect is the unrotated local frame, whatever the spin', () => {
  const m = { shape: 'square', origin: { x: 0, y: 0 }, end: { x: 100, y: 30 }, rotation: 45 };
  assert.deepEqual(squareLocalRect(m), { x: 0, y: 0, side: 100 });
});

test('a rotated square renders with an SVG rotate about its centre', () => {
  const m = { shape: 'square', origin: { x: 0, y: 0 }, end: { x: 10, y: 10 }, rotation: 45 };
  assert.match(measurementShapeSvg(m), /transform="rotate\(45 5 5\)"/);
  // Unrotated squares keep their plain rect (no transform attribute).
  assert.doesNotMatch(measurementShapeSvg({ ...m, rotation: 0 }), /transform/);
});

test('a rotated square’s region is its spun quad; unrotated stays a rect', () => {
  const m = { shape: 'square', origin: { x: 0, y: 0 }, end: { x: 10, y: 10 }, rotation: 45 };
  const region = measurementRegion(m);
  assert.equal(region.kind, 'quad');
  assert.equal(region.pts.length, 4);
  const half = Math.sqrt(50); // half the diagonal
  close(region.bbox[0], 5 - half, 1e-6);
  close(region.bbox[2], 5 + half, 1e-6);
  assert.equal(measurementRegion({ ...m, rotation: 0 }).kind, 'rect');
});

test('regionHitsRect treats the spun quad exactly (the vacated corner misses)', () => {
  const m = { shape: 'square', origin: { x: 0, y: 0 }, end: { x: 10, y: 10 }, rotation: 45 };
  const region = measurementRegion(m);
  assert.ok(!regionHitsRect(region, 0, 0, 0.5, 0.5), 'the old corner is outside the diamond');
  assert.ok(regionHitsRect(region, 4.5, -2, 1, 1), 'the new top tip is inside');
});

test('a rotated square’s anchors spin with it about the centre', () => {
  const m = { shape: 'square', origin: { x: 0, y: 0 }, end: { x: 10, y: 10 }, rotation: 90 };
  const a = measurementAnchors(m);
  close(a.origin.x, 10);
  close(a.origin.y, 0);
  close(a.end.x, 0);
  close(a.end.y, 10);
});

test('rotateAboutDeg composes back to identity', () => {
  const p = { x: 3, y: 7 };
  const spun = rotateAboutDeg(rotateAboutDeg(p, { x: 1, y: 1 }, 123), { x: 1, y: 1 }, -123);
  close(spun.x, 3);
  close(spun.y, 7);
});
