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
