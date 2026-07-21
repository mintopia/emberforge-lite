// Seam A — the pure Wall core: the normalise gate for a Wall's point chain
// (junk points dropped, the min 2 open / 3 closed floor enforced by emptying
// the chain — a shapeless Wall is nothing, and the store refuses it), the
// segment list both views' occlusion will walk (ticket 02), the point-near-
// segment test the editing gestures lean on (tickets 03-04), the bounds a
// selection outline wraps, and the SVG chain the DM View draws (ADR-0010).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeWall,
  wallSegments,
  distToSegment,
  wallHitSegment,
  wallBounds,
  wallSvg,
  castRay,
  visibilityPolygon,
  blockingSegments,
  WALL_MIN_OPEN,
  WALL_MIN_CLOSED,
} from '../public/wall.js';

const CHAIN = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 80 },
];

// --- normalizeWall -----------------------------------------------------------

test('junk input coerces to an empty, open Wall', () => {
  for (const junk of [null, undefined, 42, 'wall', {}, { points: 'zigzag' }]) {
    const w = normalizeWall(junk);
    assert.deepEqual(w.points, []);
    assert.equal(w.closed, false);
  }
});

test('good points survive, rounded to 0.01 px', () => {
  const w = normalizeWall({ points: [{ x: 1.006, y: 2.333333 }, { x: 3, y: 4 }] });
  assert.deepEqual(w.points, [{ x: 1.01, y: 2.33 }, { x: 3, y: 4 }]);
  assert.equal(w.closed, false);
});

test('junk points are dropped, never zero-filled — a phantom corner would occlude wrongly', () => {
  const w = normalizeWall({
    points: [{ x: 0, y: 0 }, null, { x: 'a', y: 5 }, { x: 5, y: NaN }, 7, { x: 100, y: 0 }],
  });
  assert.deepEqual(w.points, [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
});

test('closed is only the literal true', () => {
  assert.equal(normalizeWall({ points: CHAIN, closed: true }).closed, true);
  assert.equal(normalizeWall({ points: CHAIN, closed: 'yes' }).closed, false);
  assert.equal(normalizeWall({ points: CHAIN, closed: 1 }).closed, false);
});

test('the minimum is enforced by emptying the chain: 2 open / 3 closed', () => {
  assert.equal(WALL_MIN_OPEN, 2);
  assert.equal(WALL_MIN_CLOSED, 3);
  // One good point can't be an open chain.
  assert.deepEqual(normalizeWall({ points: [{ x: 1, y: 1 }] }).points, []);
  // Two good points can't be a loop — the claimed shape's floor applies.
  assert.deepEqual(normalizeWall({ points: CHAIN.slice(0, 2), closed: true }).points, []);
  // At the floor, the chain stands.
  assert.equal(normalizeWall({ points: CHAIN.slice(0, 2) }).points.length, 2);
  assert.equal(normalizeWall({ points: CHAIN, closed: true }).points.length, 3);
});

test('dropping junk below the floor empties the chain too', () => {
  const w = normalizeWall({ points: [{ x: 0, y: 0 }, { x: NaN, y: 2 }], closed: false });
  assert.deepEqual(w.points, []);
});

// --- wallSegments -------------------------------------------------------------

test('an open chain yields n-1 segments, a loop yields n (last back to first)', () => {
  const open = wallSegments({ points: CHAIN });
  assert.equal(open.length, 2);
  assert.deepEqual(open[0], { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } });
  assert.deepEqual(open[1], { a: { x: 100, y: 0 }, b: { x: 100, y: 80 } });

  const loop = wallSegments({ points: CHAIN, closed: true });
  assert.equal(loop.length, 3);
  assert.deepEqual(loop[2], { a: { x: 100, y: 80 }, b: { x: 0, y: 0 } });
});

test('an empty or shapeless Wall yields no segments', () => {
  assert.deepEqual(wallSegments(null), []);
  assert.deepEqual(wallSegments({ points: [{ x: 1, y: 1 }] }), []);
});

// --- distToSegment / wallHitSegment -------------------------------------------

test('distToSegment measures perpendicular drop, endpoint reach, and a degenerate point', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 10, y: 0 };
  assert.equal(distToSegment({ x: 5, y: 3 }, a, b), 3); // perpendicular
  assert.equal(distToSegment({ x: -4, y: 3 }, a, b), 5); // past the end → to the endpoint
  assert.equal(distToSegment({ x: 3, y: 4 }, a, a), 5); // zero-length segment
});

test('wallHitSegment returns the nearest segment index inside the tolerance, else -1', () => {
  const w = { points: CHAIN }; // (0,0)→(100,0)→(100,80)
  assert.equal(wallHitSegment(w, { x: 50, y: 4 }, 5), 0);
  assert.equal(wallHitSegment(w, { x: 97, y: 40 }, 5), 1);
  assert.equal(wallHitSegment(w, { x: 50, y: 40 }, 5), -1); // nowhere near
  // The closing segment of a loop is hittable too.
  assert.equal(wallHitSegment({ points: CHAIN, closed: true }, { x: 50, y: 40 }, 5), 2);
});

// --- wallBounds ----------------------------------------------------------------

test('wallBounds wraps the points; a shapeless Wall has a zero box at the origin', () => {
  assert.deepEqual(wallBounds({ points: CHAIN }), { x: 0, y: 0, w: 100, h: 80 });
  assert.deepEqual(wallBounds({ points: [{ x: 20, y: 30 }, { x: 60, y: 90 }] }), { x: 20, y: 30, w: 40, h: 60 });
  assert.deepEqual(wallBounds({}), { x: 0, y: 0, w: 0, h: 0 });
});

// --- wallSvg -------------------------------------------------------------------

test('wallSvg draws the chain as one path — open stays open, a loop closes with Z', () => {
  const open = wallSvg({ id: 'w1', points: CHAIN });
  assert.match(open, /class="wall-object"/);
  assert.match(open, /data-wall-id="w1"/);
  assert.match(open, /d="M 0 0 L 100 0 L 100 80"/);
  assert.doesNotMatch(open, /Z"/);

  const loop = wallSvg({ id: 'w2', points: CHAIN, closed: true });
  assert.match(loop, /d="M 0 0 L 100 0 L 100 80 Z"/);
});

test('wallSvg carries the caller’s state classes and renders nothing for a shapeless Wall', () => {
  assert.match(wallSvg({ id: 'w1', points: CHAIN }, 'is-selected'), /class="wall-object is-selected"/);
  assert.equal(wallSvg({ id: 'w1', points: [{ x: 1, y: 1 }] }), '');
});

// --- castRay -------------------------------------------------------------------
//
// The nearest-intersection primitive under the visibility solve (ticket 02).

const ORIGIN = { x: 50, y: 50 };

test('castRay hits the nearest segment, not just any', () => {
  const near = { a: { x: 70, y: 0 }, b: { x: 70, y: 100 } };
  const far = { a: { x: 90, y: 0 }, b: { x: 90, y: 100 } };
  const hit = castRay(ORIGIN, 0, [far, near]); // due east
  assert.ok(hit);
  assert.equal(Math.round(hit.x), 70);
  assert.equal(Math.round(hit.y), 50);
  assert.equal(Math.round(hit.dist), 20);
});

test('castRay ignores segments behind the origin and misses cleanly', () => {
  const behind = { a: { x: 20, y: 0 }, b: { x: 20, y: 100 } };
  assert.equal(castRay(ORIGIN, 0, [behind]), null); // east; the segment is west
  const aside = { a: { x: 70, y: 60 }, b: { x: 90, y: 60 } }; // below the eastward ray
  assert.equal(castRay(ORIGIN, 0, [aside]), null);
});

// --- visibilityPolygon ---------------------------------------------------------

// Shoelace area — the polygon is angle-sorted (counter-clockwise in screen
// coords), so the absolute value is the lit area.
function polyArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) / 2;
}

const BOUNDS = { x: 0, y: 0, w: 100, h: 100 };

test('no occluders: the polygon is the whole bounds rect (the wall-free identity)', () => {
  const poly = visibilityPolygon(ORIGIN, [], BOUNDS);
  assert.ok(poly.length >= 4);
  assert.ok(Math.abs(polyArea(poly) - 100 * 100) < 1);
});

test('a closed room clips the polygon to the room', () => {
  const room = wallSegments({
    points: [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }],
    closed: true,
  });
  const poly = visibilityPolygon(ORIGIN, room, { x: 0, y: 0, w: 200, h: 200 });
  assert.ok(Math.abs(polyArea(poly) - 60 * 60) < 1);
  for (const p of poly) {
    assert.ok(p.x >= 19.9 && p.x <= 80.1 && p.y >= 19.9 && p.y <= 80.1);
  }
});

test('a gap in the wall leaks a light wedge through it', () => {
  // A wall along x=60 with a doorway from y=40 to y=60.
  const gapped = [
    { a: { x: 60, y: 0 }, b: { x: 60, y: 40 } },
    { a: { x: 60, y: 60 }, b: { x: 60, y: 100 } },
  ];
  const poly = visibilityPolygon(ORIGIN, gapped, BOUNDS);
  const area = polyArea(poly);
  // More than the left half (the wedge leaks through), less than everything.
  assert.ok(area > 6000, `area ${area} should exceed the unblocked left half`);
  assert.ok(area < 10000, `area ${area} should stay clipped by the wall`);
  // Through the gap the polygon reaches the far bounds edge…
  assert.ok(poly.some((p) => p.x > 99.9));
  // …but a ray aimed past the wall's blocked stretch stops at x=60.
  const blocked = castRay(ORIGIN, Math.atan2(10 - 50, 90 - 50), gapped); // toward (90,10)
  assert.ok(blocked);
  assert.ok(Math.abs(blocked.x - 60) < 0.01);
});

test('rays graze wall endpoints: the polygon holds both the corner and the peek past it', () => {
  const stub = [{ a: { x: 60, y: 40 }, b: { x: 60, y: 60 } }]; // a floating wall stub
  const poly = visibilityPolygon(ORIGIN, stub, BOUNDS);
  // The corner itself is a polygon vertex…
  assert.ok(poly.some((p) => Math.hypot(p.x - 60, p.y - 40) < 0.5));
  // …and the ±epsilon ray just past it runs on to the bounds — the ray through
  // (60,40) extended lands at (100,0).
  assert.ok(poly.some((p) => Math.hypot(p.x - 100, p.y - 0) < 1));
});

test('the bounds stretch to include an origin outside them, so the solve never collapses', () => {
  const poly = visibilityPolygon({ x: -50, y: 50 }, [], BOUNDS);
  assert.ok(poly.length >= 4);
  assert.ok(polyArea(poly) > 100 * 100); // grew to cover the outside origin
});

// --- blockingSegments ----------------------------------------------------------

test('blockingSegments takes every visible Wall and nothing else', () => {
  const objects = [
    { type: 'wall', points: CHAIN }, // 2 segments
    { type: 'wall', points: CHAIN, closed: true, locked: true }, // 3 — locked still blocks
    { type: 'wall', points: CHAIN, visible: false }, // hidden blocks nothing
    { type: 'light', x: 1, y: 2 },
    { type: 'drawing', strokes: [] },
    null,
  ];
  assert.equal(blockingSegments(objects).length, 5);
  assert.deepEqual(blockingSegments(null), []);
  assert.deepEqual(blockingSegments([{ type: 'wall', points: [{ x: 1, y: 1 }] }]), []);
});
