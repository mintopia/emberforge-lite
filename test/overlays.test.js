// Seam A — the pure Overlay core. Deterministic geometry, no I/O: given a
// placement and a drag, assert the rect that comes back. These lock the aspect
// lock and anchoring that keep an overlay from distorting or drifting.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultOverlay,
  normalizeOverlay,
  moveOverlay,
  scaleOverlay,
} from '../public/overlays.js';

const SCENE = { w: 1600, h: 1000 };

// --- defaultOverlay ---------------------------------------------------------

test('a small image is placed at native size, centred in the Scene', () => {
  const rect = defaultOverlay(SCENE, { w: 400, h: 200 });
  assert.deepEqual(rect, { x: 600, y: 400, w: 400, h: 200 });
});

test('an image wider than the Scene is scaled down to fit, preserving aspect', () => {
  const rect = defaultOverlay(SCENE, { w: 3200, h: 1600 }); // 2:1, twice the width
  assert.equal(rect.w, 1600);
  assert.equal(rect.h, 800); // aspect preserved
  assert.equal(rect.w / rect.h, 2);
  assert.deepEqual([rect.x, rect.y], [0, 100]); // centred
});

test('an image taller than the Scene is bound by height', () => {
  const rect = defaultOverlay(SCENE, { w: 500, h: 2000 }); // 1:4, taller than Scene
  assert.equal(rect.h, 1000);
  assert.equal(rect.w, 250);
  assert.deepEqual([rect.x, rect.y], [(1600 - 250) / 2, 0]);
});

// --- normalizeOverlay -------------------------------------------------------

test('normalizeOverlay defaults visibility on and fills sane geometry', () => {
  const o = normalizeOverlay({ id: 'o1', file: 'ov-1.png' });
  assert.equal(o.visible, true);
  assert.equal(o.x, 0);
  assert.equal(o.y, 0);
  assert.ok(o.w >= 24 && o.h >= 24, 'a minimum legible size');
});

test('normalizeOverlay clamps a collapsed size and preserves an explicit hide', () => {
  const o = normalizeOverlay({ id: 'o1', file: 'f.png', x: 10, y: 20, w: 2, h: 0, visible: false });
  assert.equal(o.visible, false);
  assert.deepEqual([o.x, o.y], [10, 20]);
  assert.ok(o.w >= 24 && o.h >= 24);
});

test('normalizeOverlay rejects NaN geometry back to defaults', () => {
  const o = normalizeOverlay({ id: 'o1', file: 'f.png', x: NaN, y: 'oops', w: undefined, h: null });
  assert.deepEqual([o.x, o.y], [0, 0]);
  assert.ok(Number.isFinite(o.w) && Number.isFinite(o.h));
});

// --- moveOverlay ------------------------------------------------------------

test('moveOverlay translates without touching the size and allows off-map', () => {
  const moved = moveOverlay({ x: 100, y: 100, w: 200, h: 150 }, -300, 40);
  assert.deepEqual(moved, { x: -200, y: 140, w: 200, h: 150 });
});

// --- scaleOverlay -----------------------------------------------------------

test('dragging the SE handle grows width and height keeps aspect, NW anchored', () => {
  const rect = { x: 100, y: 100, w: 200, h: 100 }; // 2:1
  const next = scaleOverlay(rect, 'se', 100, 999); // dy ignored for corner (width-driven)
  assert.equal(next.w, 300);
  assert.equal(next.h, 150); // 2:1 preserved
  assert.deepEqual([next.x, next.y], [100, 100], 'NW corner stays put');
});

test('dragging the NW handle keeps the SE corner anchored', () => {
  const rect = { x: 100, y: 100, w: 200, h: 100 };
  const next = scaleOverlay(rect, 'nw', -100, 0); // widen leftwards by 100
  assert.equal(next.w, 300);
  assert.equal(next.h, 150);
  // SE corner (300, 200) fixed → new x/y shift up-left.
  assert.equal(next.x + next.w, 300);
  assert.equal(next.y + next.h, 200);
});

test('a vertical edge drag scales through the aspect', () => {
  const rect = { x: 0, y: 0, w: 200, h: 100 }; // 2:1
  const next = scaleOverlay(rect, 's', 0, 50); // drag bottom down 50px
  assert.equal(next.h, 150);
  assert.equal(next.w, 300); // width follows aspect (2:1)
});

test('scaling cannot collapse the overlay below the minimum', () => {
  const rect = { x: 0, y: 0, w: 200, h: 100 };
  const next = scaleOverlay(rect, 'se', -1000, 0);
  assert.ok(next.w >= 24 && next.h >= 12, 'clamped to a minimum, aspect held');
});

test('opacity defaults to fully opaque, clamps to 0..1, and shrugs off junk', () => {
  assert.equal(normalizeOverlay({ file: 'a.png' }).opacity, 1);
  assert.equal(normalizeOverlay({ file: 'a.png', opacity: 0.4 }).opacity, 0.4);
  assert.equal(normalizeOverlay({ file: 'a.png', opacity: 7 }).opacity, 1);
  assert.equal(normalizeOverlay({ file: 'a.png', opacity: -2 }).opacity, 0);
  assert.equal(normalizeOverlay({ file: 'a.png', opacity: 'clear' }).opacity, 1);
});

test('rotation defaults to 0, wraps mod 360, and shrugs off junk (ticket 03)', () => {
  assert.equal(normalizeOverlay({ file: 'a.png' }).rotation, 0);
  assert.equal(normalizeOverlay({ file: 'a.png', rotation: 450 }).rotation, 90);
  assert.equal(normalizeOverlay({ file: 'a.png', rotation: -90 }).rotation, 270);
  assert.equal(normalizeOverlay({ file: 'a.png', rotation: 'spin' }).rotation, 0);
});
