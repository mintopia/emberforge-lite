// Seam A — the pure Door core: the normalise gate for a Door's single segment
// (exactly two points — junk drops, extras trim, fewer empties, and the store
// refuses an empty Door like a shapeless Wall), the Open/Closed state (born
// Closed — a placed door seals its gap immediately, ticket 05), and the SVG
// segment the DM View draws (amber, dashed when Open; the Viewer never
// renders it). Geometry beyond the gate rides the wall core's helpers — a
// Door is shaped like a 2-point open chain.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeDoor, doorSvg, DOOR_POINTS } from '../public/door.js';
import { blockingSegments, wallVertices, nearestWallVertex } from '../public/wall.js';

const SEG = [
  { x: 10, y: 20 },
  { x: 110, y: 20 },
];

// --- normalizeDoor -----------------------------------------------------------

test('junk input coerces to an empty, Closed Door', () => {
  for (const junk of [null, undefined, 42, 'door', {}, { points: 'gap' }]) {
    const d = normalizeDoor(junk);
    assert.deepEqual(d.points, []);
    assert.equal(d.open, false);
  }
});

test('a good segment survives, rounded to 0.01 px', () => {
  const d = normalizeDoor({ points: [{ x: 1.006, y: 2.333333 }, { x: 3, y: 4 }] });
  assert.deepEqual(d.points, [{ x: 1.01, y: 2.33 }, { x: 3, y: 4 }]);
});

test('junk points are dropped, never zero-filled', () => {
  const d = normalizeDoor({ points: [{ x: 0, y: 0 }, null, { x: 'a', y: 5 }, { x: 100, y: 0 }] });
  assert.deepEqual(d.points, [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
});

test('exactly two points: extras trim, fewer empties', () => {
  assert.equal(DOOR_POINTS, 2);
  const extra = normalizeDoor({ points: [...SEG, { x: 200, y: 20 }] });
  assert.deepEqual(extra.points, SEG);
  const short = normalizeDoor({ points: [{ x: 5, y: 5 }] });
  assert.deepEqual(short.points, []);
});

test('born Closed: open defaults false and only true opens it', () => {
  assert.equal(normalizeDoor({ points: SEG }).open, false);
  assert.equal(normalizeDoor({ points: SEG, open: 'yes' }).open, false);
  assert.equal(normalizeDoor({ points: SEG, open: true }).open, true);
});

test('id passes through untouched', () => {
  assert.equal(normalizeDoor({ id: 'd1', points: SEG }).id, 'd1');
});

// --- doorSvg -----------------------------------------------------------------

test('doorSvg draws the segment with a fat hit twin and the Open/Closed state as a class', () => {
  const closed = doorSvg({ id: 'd1', points: SEG });
  assert.match(closed, /class="door-object"/);
  assert.match(closed, /data-door-id="d1"/);
  assert.match(closed, /class="door-hit"/);
  assert.match(closed, /M 10 20 L 110 20/);
  const open = doorSvg({ id: 'd1', points: SEG, open: true }, 'is-selected');
  assert.match(open, /class="door-object is-open is-selected"/);
});

test('doorSvg of a shapeless Door is nothing', () => {
  assert.equal(doorSvg({ points: [{ x: 1, y: 1 }] }), '');
});

// --- occlusion (a Door joins the blocking set) -------------------------------

test('a visible Closed Door blocks exactly like a wall', () => {
  const segs = blockingSegments([{ type: 'door', points: SEG }]);
  assert.equal(segs.length, 1);
  assert.deepEqual(segs[0], { a: SEG[0], b: SEG[1] });
});

test('an Open, hidden, or shapeless Door blocks nothing', () => {
  assert.equal(blockingSegments([{ type: 'door', points: SEG, open: true }]).length, 0);
  assert.equal(blockingSegments([{ type: 'door', points: SEG, visible: false }]).length, 0);
  assert.equal(blockingSegments([{ type: 'door', points: [SEG[0]] }]).length, 0);
});

test('a locked Closed Door still blocks — locking guards gestures, not light', () => {
  assert.equal(blockingSegments([{ type: 'door', points: SEG, locked: true }]).length, 1);
});

// --- snapping (Door ends are weld targets) -----------------------------------

test('a visible Door offers both ends as weld targets, Open or Closed; hidden offers none', () => {
  const objects = [{ id: 'd1', type: 'door', points: SEG, open: true }];
  const targets = wallVertices(objects);
  assert.equal(targets.length, 2);
  assert.deepEqual(
    targets.map((t) => ({ x: t.x, y: t.y })),
    SEG,
  );
  assert.equal(wallVertices([{ id: 'd1', type: 'door', points: SEG, visible: false }]).length, 0);
});

test('nearestWallVertex reaches a Door end like any wall corner', () => {
  const objects = [{ id: 'd1', type: 'door', points: SEG }];
  const v = nearestWallVertex({ x: 112, y: 21 }, objects, 5);
  assert.deepEqual({ x: v.x, y: v.y }, { x: 110, y: 20 });
});
