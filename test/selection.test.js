// Seam A — the pure selection core: object bounds (rotation-aware), the combined
// bounds of a multi-selection, the marquee's hit list, and the rotation snap
// (ticket 03: unified selection & handles).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { rotateAboutDeg } from '../public/measure.js';
import { fogLayer } from '../public/objects.js';
import {
  snapAngleDeg,
  overlayCorners,
  objectBounds,
  groupBounds,
  marqueeHits,
  rangeBetween,
} from '../public/selection.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

function overlay(extra = {}) {
  return { id: 'o1', type: 'overlay', file: 'a.png', x: 10, y: 20, w: 100, h: 50, rotation: 0, ...extra };
}
function ruler(extra = {}) {
  return { id: 'm1', type: 'measurement', shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 100, y: 100 }, ...extra };
}

// --- rotateAboutDeg / snapAngleDeg -------------------------------------------

test('rotateAboutDeg spins a point clockwise (screen coords) about a pivot', () => {
  const p = rotateAboutDeg({ x: 10, y: 0 }, { x: 0, y: 0 }, 90);
  close(p.x, 0);
  close(p.y, 10, 1e-9); // y-down: +90° sends +x to +y
});

test('snapAngleDeg snaps to 45° increments, normalized to [0, 360)', () => {
  assert.equal(snapAngleDeg(47), 45);
  assert.equal(snapAngleDeg(68), 90);
  assert.equal(snapAngleDeg(-10), 0);
  assert.equal(snapAngleDeg(350), 0);
  assert.equal(snapAngleDeg(202.5 + 1), 225);
});

// --- objectBounds ------------------------------------------------------------

test('an unrotated overlay bounds are its rect; corners rotate with the object', () => {
  assert.deepEqual(objectBounds(overlay()), { x: 10, y: 20, w: 100, h: 50 });
  const corners = overlayCorners(overlay({ rotation: 90 }));
  // 90° about the centre (60, 45): the 100×50 rect becomes 50×100.
  const b = objectBounds(overlay({ rotation: 90 }));
  close(b.x, 35);
  close(b.y, -5);
  close(b.w, 50);
  close(b.h, 100);
  assert.equal(corners.length, 4);
});

test('a measurement bounds come from its region (circle radius, square spin)', () => {
  const circle = { id: 'c', type: 'measurement', shape: 'circle', origin: { x: 50, y: 50 }, end: { x: 80, y: 50 } };
  assert.deepEqual(objectBounds(circle), { x: 20, y: 20, w: 60, h: 60 });
  // A 10-side square spun 45° about its centre (5,5) spans the diagonal.
  const square = { id: 's', type: 'measurement', shape: 'square', origin: { x: 0, y: 0 }, end: { x: 10, y: 10 }, rotation: 45 };
  const b = objectBounds(square);
  const half = Math.sqrt(50);
  close(b.x, 5 - half, 1e-6);
  close(b.w, 2 * half, 1e-6);
});

test('groupBounds is the union; an empty selection has none', () => {
  const bounds = groupBounds([overlay(), ruler()]);
  assert.deepEqual(bounds, { x: 0, y: 0, w: 110, h: 100 });
  assert.equal(groupBounds([]), null);
});

test('a Group bounds wrap its members — the union of the children (ADR-0011)', () => {
  // A Group carries no geometry of its own; its footprint is its members' union,
  // so a copy of a Group anchors on where its members sit.
  const group = {
    id: 'g1',
    type: 'group',
    children: [overlay(), { id: 'l1', type: 'light', x: 200, y: 300 }],
  };
  // Overlay spans (10,20)..(110,70); the Light is a point at (200,300).
  assert.deepEqual(objectBounds(group), { x: 10, y: 20, w: 190, h: 280 });
  // An empty Group has no footprint — a zero box at the origin, never NaN.
  assert.deepEqual(objectBounds({ id: 'g2', type: 'group', children: [] }), { x: 0, y: 0, w: 0, h: 0 });
});

test('a Text bounds are its wrap box with the derived (auto-fit) height', () => {
  const t = { id: 't1', type: 'text', text: 'Bree', x: 10, y: 20, w: 300, size: 40, font: 'mono' };
  const b = objectBounds(t);
  assert.deepEqual([b.x, b.y, b.w], [10, 20, 300]);
  assert.equal(b.h, 40 * 1.25, 'one line at the shared line height');
  // Spun 90° about the box centre, width and height swap.
  const spun = objectBounds({ ...t, rotation: 90 });
  close(spun.w, 50);
  close(spun.h, 300);
});

// --- rangeBetween (shift-click range) ----------------------------------------

test('rangeBetween returns the inclusive run between anchor and target', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(rangeBetween(order, 'b', 'd'), ['b', 'c', 'd']);
});

test('rangeBetween is direction-agnostic — ranging up spans the same rows', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(rangeBetween(order, 'd', 'b'), ['b', 'c', 'd']);
});

test('rangeBetween on the same endpoint is just that one row', () => {
  assert.deepEqual(rangeBetween(['a', 'b', 'c'], 'b', 'b'), ['b']);
});

test('rangeBetween yields [] when an endpoint is off the list — caller plain-picks', () => {
  assert.deepEqual(rangeBetween(['a', 'b', 'c'], 'z', 'b'), []);
  assert.deepEqual(rangeBetween(['a', 'b', 'c'], 'b', 'z'), []);
  assert.deepEqual(rangeBetween([], 'a', 'b'), []);
  assert.deepEqual(rangeBetween(undefined, 'a', 'b'), []);
});

// --- marqueeHits -------------------------------------------------------------

test('the marquee picks intersecting Objects, skipping Fog, locked and hidden', () => {
  const objects = [
    overlay(),
    fogLayer(),
    overlay({ id: 'o2', x: 500, y: 500 }), // out of reach
    overlay({ id: 'o3', locked: true }), // locked never marquee-selects
    overlay({ id: 'o4', visible: false }), // hidden never marquee-selects
    ruler(),
  ];
  assert.deepEqual(marqueeHits(objects, { x: 0, y: 0, w: 60, h: 60 }), ['o1', 'm1']);
});

test('the marquee tests real shape geometry, not bounding boxes', () => {
  // The ruler runs the diagonal; this marquee sits inside its bbox but off the line.
  assert.deepEqual(marqueeHits([ruler()], { x: 60, y: 0, w: 20, h: 20 }), []);
  // A rotated square: the marquee overlaps the unrotated corner, now vacated.
  const square = { id: 's', type: 'measurement', shape: 'square', origin: { x: 0, y: 0 }, end: { x: 10, y: 10 }, rotation: 45 };
  assert.deepEqual(marqueeHits([square], { x: 0, y: 0, w: 0.5, h: 0.5 }), []);
  assert.deepEqual(marqueeHits([square], { x: 4.5, y: -2, w: 1, h: 1 }), ['s']);
});

test('the marquee tests a rotated overlay by its spun corners', () => {
  // 100×50 at (10,20) spun 90°: occupies x 35..85, y -5..95; the old left edge
  // band (x ≤ 30) is vacated.
  const o = overlay({ rotation: 90 });
  assert.deepEqual(marqueeHits([o], { x: 10, y: 20, w: 15, h: 15 }), []);
  assert.deepEqual(marqueeHits([o], { x: 40, y: 0, w: 10, h: 10 }), ['o1']);
});

test('walls join the marquee by their segments — the chain, not the room (ticket 04)', () => {
  const loop = {
    id: 'w1',
    type: 'wall',
    points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }],
    closed: true,
  };
  // Sweep across an edge: caught.
  assert.deepEqual(marqueeHits([loop], { x: -50, y: 50, w: 100, h: 100 }), ['w1']);
  // Sweep the walled room's interior: the region is the segments, not the bbox.
  assert.deepEqual(marqueeHits([loop], { x: 50, y: 50, w: 100, h: 100 }), []);
});

test('locked and hidden walls sit out of the marquee like every Object', () => {
  const wall = (extra) => ({
    id: 'w1',
    type: 'wall',
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    ...extra,
  });
  assert.deepEqual(marqueeHits([wall({})], { x: 40, y: -10, w: 20, h: 20 }), ['w1']);
  assert.deepEqual(marqueeHits([wall({ locked: true })], { x: 40, y: -10, w: 20, h: 20 }), []);
  assert.deepEqual(marqueeHits([wall({ visible: false })], { x: 40, y: -10, w: 20, h: 20 }), []);
});

test('a Door marquees and measures like a 2-point wall chain (ticket 05)', () => {
  const door = { id: 'd1', type: 'door', points: [{ x: 100, y: 50 }, { x: 200, y: 50 }] };
  assert.deepEqual(objectBounds(door), { x: 100, y: 50, w: 100, h: 0 });
  assert.deepEqual(marqueeHits([door], { x: 140, y: 40, w: 20, h: 20 }), ['d1']);
  // Off the segment (inside the bbox band but past the line): not caught.
  assert.deepEqual(marqueeHits([door], { x: 140, y: 60, w: 20, h: 20 }), []);
  assert.deepEqual(marqueeHits([{ ...door, locked: true }], { x: 140, y: 40, w: 20, h: 20 }), []);
});

test('a Token joins the marquee on its chip centre, like a Light (ticket 01)', () => {
  const token = { id: 't1', type: 'token', x: 300, y: 200, label: 'P', color: '#e08a3c' };
  // Sweep over the centre: caught.
  assert.deepEqual(marqueeHits([token], { x: 290, y: 190, w: 20, h: 20 }), ['t1']);
  // The chip's disc is chrome, not a footprint — a sweep near but off the centre misses.
  assert.deepEqual(marqueeHits([token], { x: 320, y: 220, w: 20, h: 20 }), []);
  // Locked and hidden Tokens sit out, like every Object.
  assert.deepEqual(marqueeHits([{ ...token, locked: true }], { x: 290, y: 190, w: 20, h: 20 }), []);
  assert.deepEqual(marqueeHits([{ ...token, visible: false }], { x: 290, y: 190, w: 20, h: 20 }), []);
});
