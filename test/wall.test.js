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
  openWallEnds,
  nearestOpenEnd,
  fuseDraw,
  nearestPointOnSegment,
  wallVertices,
  nearestWallVertex,
  insertWallVertex,
  removeWallVertex,
  moveWallVertex,
  removeWallSegment,
  wallHitsRect,
  traceRemoveLast,
  splitTrace,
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

// --- openWallEnds / nearestOpenEnd (ticket 03) -------------------------------

// Two open chains sharing the Scene: `west` older (earlier in the stack).
const WEST = { id: 'west', type: 'wall', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };
const EAST = { id: 'east', type: 'wall', points: [{ x: 200, y: 0 }, { x: 300, y: 0 }] };

test('openWallEnds lists both ends of every visible open Wall, nothing else', () => {
  const objects = [
    WEST,
    { id: 'loop', type: 'wall', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], closed: true },
    { id: 'ghost', type: 'wall', points: [{ x: 5, y: 5 }, { x: 6, y: 6 }], visible: false },
    { id: 'stub', type: 'wall', points: [{ x: 1, y: 1 }] }, // below the floor — no ends
    { id: 'lamp', type: 'light', x: 1, y: 2 },
    null,
  ];
  const ends = openWallEnds(objects);
  assert.deepEqual(
    ends.map((e) => ({ id: e.id, x: e.x, y: e.y })),
    [
      { id: 'west', x: 0, y: 0 },
      { id: 'west', x: 100, y: 0 },
    ],
  );
  assert.deepEqual(openWallEnds(null), []);
});

test('a Locked wall still offers its ends to snap to, flagged locked', () => {
  const ends = openWallEnds([{ ...WEST, locked: true }]);
  assert.equal(ends.length, 2);
  assert.ok(ends.every((e) => e.locked === true));
});

test('nearestOpenEnd picks the closest end within tolerance, or null', () => {
  const objects = [WEST, EAST];
  const hit = nearestOpenEnd({ x: 104, y: 3 }, objects, 10);
  assert.equal(hit.id, 'west');
  assert.deepEqual({ x: hit.x, y: hit.y }, { x: 100, y: 0 });
  assert.equal(nearestOpenEnd({ x: 150, y: 0 }, objects, 10), null); // mid-gap: nothing in reach
  // Two ends in reach: the nearer one wins.
  const near = nearestOpenEnd({ x: 195, y: 0 }, [{ id: 'a', type: 'wall', points: [{ x: 190, y: 0 }, { x: 190, y: 50 }] }, EAST], 20);
  assert.equal(near.id, 'a');
});

// --- fuseDraw (ticket 03: fusing at draw-finish only) ------------------------

test('a free chain is a plain add, normalised and open', () => {
  const plan = fuseDraw([{ x: 400, y: 0.006 }, { x: 500, y: 0 }], [WEST, EAST]);
  assert.equal(plan.op, 'add');
  assert.deepEqual(plan.points, [{ x: 400, y: 0.01 }, { x: 500, y: 0 }]);
  assert.equal(plan.closed, false);
});

test('a chain starting on an open end is absorbed into that wall', () => {
  const plan = fuseDraw([{ x: 100, y: 0 }, { x: 100, y: 50 }], [WEST, EAST]);
  assert.equal(plan.op, 'update');
  assert.equal(plan.id, 'west');
  assert.deepEqual(plan.points, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }]);
  assert.equal(plan.closed, false);
  assert.equal(plan.removeId, undefined);
});

test('a chain ending on an open end is absorbed too, the wall reoriented to follow', () => {
  // The chain runs into WEST's first point, so WEST continues from it as-is.
  const plan = fuseDraw([{ x: -50, y: 40 }, { x: 0, y: 0 }], [WEST]);
  assert.equal(plan.op, 'update');
  assert.equal(plan.id, 'west');
  assert.deepEqual(plan.points, [{ x: -50, y: 40 }, { x: 0, y: 0 }, { x: 100, y: 0 }]);
  assert.equal(plan.closed, false);
});

test('bridging two walls fuses all three chains; the older wall keeps its id', () => {
  const plan = fuseDraw([{ x: 100, y: 0 }, { x: 150, y: 30 }, { x: 200, y: 0 }], [WEST, EAST]);
  assert.equal(plan.op, 'update');
  assert.equal(plan.id, 'west'); // earlier in the stack — older
  assert.equal(plan.removeId, 'east');
  assert.deepEqual(plan.points, [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 150, y: 30 },
    { x: 200, y: 0 },
    { x: 300, y: 0 },
  ]);
  assert.equal(plan.closed, false);
});

test('the older wall survives even when the chain starts on the newer one', () => {
  const plan = fuseDraw([{ x: 200, y: 0 }, { x: 150, y: 30 }, { x: 100, y: 0 }], [WEST, EAST]);
  assert.equal(plan.op, 'update');
  assert.equal(plan.id, 'west');
  assert.equal(plan.removeId, 'east');
  // Whatever the orientation, the plan must be one connected chain over all
  // three pieces' points.
  const key = (p) => `${p.x},${p.y}`;
  assert.deepEqual(
    new Set(plan.points.map(key)),
    new Set([...WEST.points, ...EAST.points, { x: 150, y: 30 }].map(key)),
  );
  for (let i = 1; i < plan.points.length; i++) {
    const step = Math.hypot(plan.points[i].x - plan.points[i - 1].x, plan.points[i].y - plan.points[i - 1].y);
    // The fixture's longest genuine segment is 100 px (each wall's own run);
    // a mis-ordered chain would jump ≥190 px (west's far end to east's), so
    // 120 separates the two cleanly.
    assert.ok(step > 0 && step <= 120, `consecutive points should be one wall step apart, got ${step}`);
  }
});

test('a pure two-point bridge joins the gap with no interior vertex', () => {
  const plan = fuseDraw([{ x: 100, y: 0 }, { x: 200, y: 0 }], [WEST, EAST]);
  assert.equal(plan.op, 'update');
  assert.equal(plan.id, 'west');
  assert.equal(plan.removeId, 'east');
  assert.deepEqual(plan.points, [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 200, y: 0 },
    { x: 300, y: 0 },
  ]);
});

test('both ends landing on the two open ends of the same wall close it', () => {
  const gapped = { id: 'u', type: 'wall', points: [{ x: 0, y: 100 }, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] };
  const plan = fuseDraw([{ x: 100, y: 100 }, { x: 50, y: 150 }, { x: 0, y: 100 }], [gapped]);
  assert.equal(plan.op, 'update');
  assert.equal(plan.id, 'u');
  assert.equal(plan.closed, true);
  assert.deepEqual(plan.points, [
    { x: 0, y: 100 },
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 50, y: 150 },
  ]);
});

test('a Locked wall never merges — the draw lands as its own Object', () => {
  const plan = fuseDraw([{ x: 100, y: 0 }, { x: 100, y: 50 }], [{ ...WEST, locked: true }]);
  assert.equal(plan.op, 'add');
});

test('a hidden wall never merges — you cannot fuse into what you cannot see', () => {
  const plan = fuseDraw([{ x: 100, y: 0 }, { x: 100, y: 50 }], [{ ...WEST, visible: false }]);
  assert.equal(plan.op, 'add');
});

test('a closed loop has no open ends to fuse with', () => {
  const loop = { id: 'loop', type: 'wall', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], closed: true };
  const plan = fuseDraw([{ x: 100, y: 0 }, { x: 200, y: 50 }], [loop]);
  assert.equal(plan.op, 'add');
});

test('endpoint-to-endpoint only: mid-segment and interior-vertex contact stay separate', () => {
  const bent = { id: 'bent', type: 'wall', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] };
  // T-junction onto the middle of a segment…
  assert.equal(fuseDraw([{ x: 50, y: 0 }, { x: 50, y: -60 }], [bent]).op, 'add');
  // …and a landing on an interior vertex — neither is an open end.
  assert.equal(fuseDraw([{ x: 100, y: 0 }, { x: 180, y: -60 }], [bent]).op, 'add');
});

// --- vertex editing (ticket 04) ------------------------------------------------
//
// The Google Maps grips' pure half: insert a vertex ON its segment, delete one
// with the shape's floor enforced by refusal (no undo exists), move one, slide
// or slide the whole chain, and the segments-vs-rect test the marquee sweeps.

test('nearestPointOnSegment projects onto the segment, clamps past the ends', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 10, y: 0 };
  assert.deepEqual(nearestPointOnSegment({ x: 4, y: 7 }, a, b), { x: 4, y: 0 });
  assert.deepEqual(nearestPointOnSegment({ x: -3, y: 2 }, a, b), { x: 0, y: 0 }); // clamped to a
  assert.deepEqual(nearestPointOnSegment({ x: 15, y: 2 }, a, b), { x: 10, y: 0 }); // clamped to b
  assert.deepEqual(nearestPointOnSegment({ x: 3, y: 4 }, a, a), { x: 0, y: 0 }); // degenerate
});

test('insertWallVertex lands the new point ON the segment, in chain order', () => {
  const w = { points: CHAIN }; // (0,0)→(100,0)→(100,80)
  const grown = insertWallVertex(w, 0, { x: 40, y: 9 }); // a tap near, not on, the line
  assert.deepEqual(grown.points, [
    { x: 0, y: 0 },
    { x: 40, y: 0 }, // projected onto the segment — the wall's shape is unchanged
    { x: 100, y: 0 },
    { x: 100, y: 80 },
  ]);
  assert.equal(grown.closed, false);
});

test('insertWallVertex on a loop’s closing segment appends between last and first', () => {
  const grown = insertWallVertex({ points: CHAIN, closed: true }, 2, { x: 48, y: 42 });
  assert.equal(grown.points.length, 4);
  const added = grown.points[3];
  // On the closing run (100,80)→(0,0), i.e. y = 0.8x.
  assert.ok(Math.abs(added.y - 0.8 * added.x) < 0.02);
  assert.equal(grown.closed, true);
});

test('insertWallVertex refuses a segment that does not exist', () => {
  assert.equal(insertWallVertex({ points: CHAIN }, 2, { x: 0, y: 0 }), null); // open: only 0..1
  assert.equal(insertWallVertex({ points: CHAIN }, -1, { x: 0, y: 0 }), null);
});

test('removeWallVertex deletes above the floor and refuses at it', () => {
  const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const cut = removeWallVertex({ points: square }, 1);
  assert.deepEqual(cut.points, [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
  // An open pair is the floor: the wall refuses rather than die (its list row's
  // delete is how a Wall dies — there is no undo to catch a slip).
  assert.equal(removeWallVertex({ points: CHAIN.slice(0, 2) }, 0), null);
  // A loop's floor is three.
  assert.equal(removeWallVertex({ points: CHAIN, closed: true }, 1), null);
  const loop = removeWallVertex({ points: square, closed: true }, 3);
  assert.deepEqual(loop.points, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]);
  assert.equal(loop.closed, true);
});

test('removeWallVertex refuses an index that does not exist', () => {
  assert.equal(removeWallVertex({ points: CHAIN }, 3), null);
  assert.equal(removeWallVertex({ points: CHAIN }, -1), null);
});

test('moveWallVertex replaces one point, rounded like every stored coordinate', () => {
  const moved = moveWallVertex({ points: CHAIN }, 1, { x: 120.006, y: -10.333 });
  assert.deepEqual(moved.points[1], { x: 120.01, y: -10.33 });
  assert.deepEqual(moved.points[0], CHAIN[0]);
  assert.equal(moveWallVertex({ points: CHAIN }, 5, { x: 0, y: 0 }), null);
});

test('removeWallSegment opens a loop: same points, rewound to walk b → a', () => {
  const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  // Delete BC (segment 1): the chain now walks C → D → A → B.
  const plan = removeWallSegment({ points: square, closed: true }, 1);
  assert.equal(plan.op, 'update');
  assert.equal(plan.closed, false);
  assert.deepEqual(plan.points, [
    { x: 100, y: 100 },
    { x: 0, y: 100 },
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ]);
  // Deleting the closing run (segment 3, D → A) keeps the walk A → D.
  const closing = removeWallSegment({ points: square, closed: true }, 3);
  assert.deepEqual(closing.points, square);
  assert.equal(closing.closed, false);
});

test('removeWallSegment trims an end segment of an open chain', () => {
  const first = removeWallSegment({ points: CHAIN }, 0);
  assert.equal(first.op, 'update');
  assert.deepEqual(first.points, CHAIN.slice(1));
  const last = removeWallSegment({ points: CHAIN }, 1);
  assert.deepEqual(last.points, CHAIN.slice(0, 2));
});

test('removeWallSegment splits an open chain at an interior segment', () => {
  const zig = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }];
  const plan = removeWallSegment({ points: zig }, 1);
  assert.equal(plan.op, 'split');
  assert.deepEqual(plan.keep, zig.slice(0, 2)); // the original wall keeps its head
  assert.deepEqual(plan.add, zig.slice(2)); // the tail becomes a new wall
});

test('removeWallSegment refuses a 2-point wall\'s only segment and bad indices', () => {
  // Deleting the only segment would delete the wall — the list row does that.
  assert.equal(removeWallSegment({ points: CHAIN.slice(0, 2) }, 0), null);
  assert.equal(removeWallSegment({ points: CHAIN }, 2), null); // open: only 0..1
  assert.equal(removeWallSegment({ points: CHAIN }, -1), null);
});

test('removeWallSegment on a triangle loop leaves a legal 3-point chain', () => {
  const plan = removeWallSegment({ points: CHAIN, closed: true }, 2);
  assert.equal(plan.op, 'update');
  assert.equal(plan.points.length, 3);
  assert.equal(plan.closed, false);
});

// --- wallHitsRect (the marquee's segment sweep) ---------------------------------

test('wallHitsRect: a crossing segment hits even with both endpoints outside', () => {
  const w = { points: [{ x: -50, y: 50 }, { x: 150, y: 50 }] };
  assert.equal(wallHitsRect(w, { x: 0, y: 0, w: 100, h: 100 }), true);
});

test('wallHitsRect: an endpoint inside the rect hits', () => {
  const w = { points: [{ x: 40, y: 40 }, { x: 400, y: 400 }] };
  assert.equal(wallHitsRect(w, { x: 0, y: 0, w: 100, h: 100 }), true);
});

test('wallHitsRect: overlapping bounds without touching segments is a miss', () => {
  // An L-shaped chain whose corner sits far from the swept rect — its bbox
  // covers the rect, its segments never enter it.
  const w = { points: [{ x: 0, y: 200 }, { x: 200, y: 200 }, { x: 200, y: 0 }] };
  assert.equal(wallHitsRect(w, { x: 0, y: 0, w: 50, h: 50 }), false);
});

test('wallHitsRect: a rect inside a closed loop touches no segment — region is the chain, not the room', () => {
  const loop = { points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }], closed: true };
  assert.equal(wallHitsRect(loop, { x: 50, y: 50, w: 100, h: 100 }), false);
  // But sweep across its edge and the loop is caught.
  assert.equal(wallHitsRect(loop, { x: -50, y: 50, w: 100, h: 100 }), true);
});

test('wallHitsRect: a shapeless Wall hits nothing', () => {
  assert.equal(wallHitsRect({ points: [{ x: 1, y: 1 }] }, { x: 0, y: 0, w: 100, h: 100 }), false);
});

// --- vertex snap targets (ticket 09) --------------------------------------------
//
// Joining an end onto ANY vertex of another wall: the draw snap offers every
// vertex of every visible wall, so the landing is exact and the chains connect
// with no light leak. Fusing stays endpoint-to-endpoint (ADR-0010) — landing
// on an interior vertex welds coordinates, never merges Objects.

test('wallVertices lists every vertex of every visible wall — loops and interiors included', () => {
  const open = { id: 'o', type: 'wall', points: CHAIN };
  const loop = { id: 'l', type: 'wall', points: CHAIN.map((p) => ({ x: p.x + 500, y: p.y })), closed: true };
  const targets = wallVertices([open, loop]);
  assert.equal(targets.length, 6);
  // Interior vertex of the open chain is a target (not just its ends).
  assert.ok(targets.some((t) => t.id === 'o' && t.x === 100 && t.y === 0));
  // A closed loop has no open ends, but every corner is a target.
  assert.equal(targets.filter((t) => t.id === 'l').length, 3);
});

test('hidden walls offer no vertices; locked walls offer all of theirs', () => {
  assert.deepEqual(wallVertices([{ id: 'h', type: 'wall', points: CHAIN, visible: false }]), []);
  // Aiming at a locked wall edits nothing on it — the weld is the new wall's.
  assert.equal(wallVertices([{ id: 'k', type: 'wall', points: CHAIN, locked: true }]).length, 3);
});

test('nearestWallVertex picks the nearest inside the tolerance, ties keep the older', () => {
  const a = { id: 'a', type: 'wall', points: CHAIN };
  const b = { id: 'b', type: 'wall', points: [{ x: 104, y: 0 }, { x: 200, y: 0 }] };
  const hit = nearestWallVertex({ x: 103, y: 0 }, [a, b], 10);
  assert.equal(hit.id, 'b'); // (104,0) is nearer than (100,0)
  const tie = nearestWallVertex({ x: 102, y: 0 }, [a, b], 10);
  assert.equal(tie.id, 'a'); // dead heat (both 2 away) keeps the older wall
  assert.equal(nearestWallVertex({ x: 50, y: 50 }, [a, b], 10), null);
});

// --- in-progress trace: Backspace (ticket 95) --------------------------------

test('traceRemoveLast drops the last vertex and its segment, keeping the pair aligned', () => {
  const points = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
  const segTypes = ['wall', 'door'];
  const next = traceRemoveLast(points, segTypes);
  assert.deepEqual(next.points, [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
  assert.deepEqual(next.segTypes, ['wall']); // one segment left for two points
  // The source arrays are untouched — the helper is pure.
  assert.equal(points.length, 3);
  assert.equal(segTypes.length, 2);
});

test('traceRemoveLast walks a trace all the way back to empty, then no-ops', () => {
  let t = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], segTypes: ['wall'] };
  t = traceRemoveLast(t.points, t.segTypes);
  assert.deepEqual(t.points, [{ x: 0, y: 0 }]);
  assert.deepEqual(t.segTypes, []);
  t = traceRemoveLast(t.points, t.segTypes);
  assert.deepEqual(t.points, []);
  assert.deepEqual(t.segTypes, []);
  // Backspace on an empty trace is a safe no-op.
  assert.deepEqual(traceRemoveLast([], []), { points: [], segTypes: [] });
  assert.deepEqual(traceRemoveLast(undefined, undefined), { points: [], segTypes: [] });
});

// --- in-progress trace: mixed Wall/Door commit (ticket 96) -------------------

const A = { x: 0, y: 0 };
const B = { x: 10, y: 0 };
const C = { x: 20, y: 0 };
const D = { x: 30, y: 0 };

test('an open mixed trace splits into wall chains and single-segment doors', () => {
  const parts = splitTrace([A, B, C, D], ['wall', 'door', 'wall'], false);
  assert.deepEqual(parts, [
    { type: 'wall', points: [A, B], closed: false },
    { type: 'door', points: [B, C], closed: false },
    { type: 'wall', points: [C, D], closed: false },
  ]);
});

test('consecutive wall segments coalesce into one chain; each door stands alone', () => {
  const parts = splitTrace([A, B, C, D], ['wall', 'wall', 'door'], false);
  assert.deepEqual(parts, [
    { type: 'wall', points: [A, B, C], closed: false },
    { type: 'door', points: [C, D], closed: false },
  ]);
});

test('an all-door trace commits one Door per segment, no walls', () => {
  const parts = splitTrace([A, B, C], ['door', 'door'], false);
  assert.deepEqual(parts, [
    { type: 'door', points: [A, B], closed: false },
    { type: 'door', points: [B, C], closed: false },
  ]);
});

test('a closed mixed loop joins the wraparound wall run and never emits a closed Wall', () => {
  // Square A→B→C→D→A with the C→D leg a door and the rest walls (segTypes carry
  // the closing D→A segment as the 4th entry).
  const parts = splitTrace([A, B, C, D], ['wall', 'wall', 'door', 'wall'], true);
  // The D→A run and the A→B→C run share the start point A and join into one
  // open Wall; the door bridges C→D. No part is closed.
  assert.deepEqual(parts, [
    { type: 'wall', points: [D, A, B, C], closed: false },
    { type: 'door', points: [C, D], closed: false },
  ]);
  assert.ok(parts.every((p) => p.closed === false));
});

test('a closed loop with a door on the opening segment leaves the wall run open', () => {
  const parts = splitTrace([A, B, C, D], ['door', 'wall', 'wall', 'wall'], true);
  assert.deepEqual(parts, [
    { type: 'door', points: [A, B], closed: false },
    { type: 'wall', points: [B, C, D, A], closed: false },
  ]);
});
