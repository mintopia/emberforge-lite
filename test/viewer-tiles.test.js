// The Viewer's background Tile layer (public/viewer-tiles.js, ADR-0017, issue #83).
//
// The Viewer renders the Presented Scene's background from its Tile Pyramid,
// cropped to the Camera rect. Two things here are correctness-critical and are
// what these tests pin down:
//   1. Pyramid Level selection is ROTATION-AWARE — a 90°/270° Camera frames a 9:16
//      rect that fills the 16:9 screen turned on its side, so the displayed
//      width/height are transposed and the on-screen density must be computed from
//      the post-rotation bounding box. Get this wrong and a rotated Viewer decodes
//      the wrong Level (too coarse → blurry, too fine → the stall the pyramid
//      exists to remove).
//   2. Tile swaps supersede via the renderSeq pattern — a Camera move whose Tiles
//      decode slowly must never land its (older, coarser) frame over a newer one.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  viewerOutputBox,
  viewerTileDensity,
  viewerBackgroundTiles,
  tileUrl,
  createSupersedeGate,
} from '../public/viewer-tiles.js';
import {
  selectLevel,
  selectLevelSticky,
  levelCount,
  tilesInRect,
  tileRenderRect,
  levelScale,
} from '../public/tile-geometry.js';

// --- The 16:9 output box ------------------------------------------------------

test('viewerOutputBox is the largest 16:9 rect that fits the window (width binds)', () => {
  // A window narrower than 16:9: the width binds and the box letterboxes top/bottom.
  const box = viewerOutputBox(1600, 1200);
  assert.equal(box.w, 1600);
  assert.ok(Math.abs(box.h - 900) < 1e-9, '16:9 height from a width-bound box');
});

test('viewerOutputBox is the largest 16:9 rect that fits the window (height binds)', () => {
  // A window taller/wider than 16:9 (ultrawide): the height binds.
  const box = viewerOutputBox(4000, 1080);
  assert.ok(Math.abs(box.w - 1920) < 1e-9, 'width from a height-bound box (1080*16/9)');
  assert.ok(Math.abs(box.h - 1080) < 1e-9);
});

// --- Rotation-aware density (the crux) ---------------------------------------

test('viewerTileDensity is straight box/cam for an upright Camera', () => {
  const box = { w: 1920, h: 1080 };
  const cam = { x: 0, y: 0, w: 1920, h: 1080, rotation: 0 };
  const d = viewerTileDensity(cam, box, 1);
  assert.ok(Math.abs(d.x - 1) < 1e-9);
  assert.ok(Math.abs(d.y - 1) < 1e-9);
});

test('viewerTileDensity honours devicePixelRatio', () => {
  const box = { w: 1920, h: 1080 };
  const cam = { x: 0, y: 0, w: 1920, h: 1080, rotation: 0 };
  const d = viewerTileDensity(cam, box, 2);
  assert.ok(Math.abs(d.x - 2) < 1e-9);
  assert.ok(Math.abs(d.y - 2) < 1e-9);
});

test('viewerTileDensity TRANSPOSES the box on a 90° Camera', () => {
  // The framed rect is 9:16 in Scene Space; after the quarter turn its Scene-Space
  // X axis spans the SCREEN HEIGHT and its Y axis spans the SCREEN WIDTH. So the
  // per-axis density must divide box.h by cam.w and box.w by cam.h — the opposite
  // of the naive (unrotated) mapping.
  const box = { w: 1920, h: 1080 };
  const cam = { x: 0, y: 0, w: 2700, h: 4800, rotation: 90 };
  const d = viewerTileDensity(cam, box, 1);
  assert.ok(Math.abs(d.x - 1080 / 2700) < 1e-9, 'Scene-Space X spans the screen height');
  assert.ok(Math.abs(d.y - 1920 / 4800) < 1e-9, 'Scene-Space Y spans the screen width');
});

test('viewerTileDensity transposes identically at 270°', () => {
  const box = { w: 1920, h: 1080 };
  const cam = { x: 0, y: 0, w: 2700, h: 4800, rotation: 270 };
  const d = viewerTileDensity(cam, box, 1);
  assert.ok(Math.abs(d.x - 1080 / 2700) < 1e-9);
  assert.ok(Math.abs(d.y - 1920 / 4800) < 1e-9);
});

test('viewerTileDensity treats 180° like upright (no transpose)', () => {
  const box = { w: 1920, h: 1080 };
  const cam = { x: 0, y: 0, w: 1920, h: 1080, rotation: 180 };
  const d = viewerTileDensity(cam, box, 1);
  assert.ok(Math.abs(d.x - 1) < 1e-9);
  assert.ok(Math.abs(d.y - 1) < 1e-9);
});

// --- Level selection through the transpose -----------------------------------

test('viewerBackgroundTiles selects the Level from the ROTATION-AWARE density', () => {
  // native 8000² has Levels 0..4 (scales 1, .5, .25, .125, .0625).
  const native = { w: 8000, h: 8000 };
  const box = { w: 1920, h: 1080 };
  // A 9:16 rect (2700×4800) framed by a 90° Camera. The correct transposed density
  // is { x: 1080/2700, y: 1920/4800 } = { 0.4, 0.4 } → coarsest Level meeting 0.4 is
  // Level 1 (scale .5). The NAIVE (un-transposed) density would be
  // { x: 1920/2700≈0.711, y: 1080/4800=0.225 }, whose stricter axis 0.711 forces
  // Level 0 — so a bug here shows up as the wrong Level.
  const rotated = viewerBackgroundTiles(native, { x: 0, y: 0, w: 2700, h: 4800, rotation: 90 }, box, 1);
  assert.equal(rotated.level, 1, 'the transposed density picks Level 1');

  // Same rect read as UPRIGHT selects a different Level — proof the transpose is
  // load-bearing, not incidental.
  const upright = viewerBackgroundTiles(native, { x: 0, y: 0, w: 2700, h: 4800, rotation: 0 }, box, 1);
  assert.equal(upright.level, 0, 'without the transpose the same rect picks Level 0');
  assert.notEqual(rotated.level, upright.level);
});

test('viewerBackgroundTiles agrees with selectLevel fed the transposed density', () => {
  const native = { w: 8000, h: 8000 };
  const box = viewerOutputBox(1920, 1080);
  const cam = { x: 100, y: 200, w: 2700, h: 4800, rotation: 270 };
  const d = viewerTileDensity(cam, box, 1);
  const got = viewerBackgroundTiles(native, cam, box, 1);
  assert.equal(got.level, selectLevel(native, d.x, d.y));
});

// --- Culling to the Camera rect ----------------------------------------------

test('viewerBackgroundTiles culls detail + fallback to the Camera rect only', () => {
  const native = { w: 8000, h: 8000 };
  const box = { w: 1920, h: 1080 };
  const cam = { x: 0, y: 0, w: 2700, h: 4800, rotation: 90 };
  const got = viewerBackgroundTiles(native, cam, box, 1);
  const rect = { x: cam.x, y: cam.y, w: cam.w, h: cam.h };

  // Detail is exactly tilesInRect at the selected Level, tagged with that Level.
  const wantDetail = tilesInRect(native, got.level, rect).map((t) => ({ ...t, level: got.level }));
  assert.deepEqual(got.detail, wantDetail);
  // Every returned Tile's render rect intersects the Camera rect (nothing off-frame).
  for (const t of got.detail) {
    assert.ok(t.rect.x < rect.x + rect.w && t.rect.x + t.rect.w > rect.x);
    assert.ok(t.rect.y < rect.y + rect.h && t.rect.y + t.rect.h > rect.y);
  }
  // Fallback is the coarser L+1 Level (a gap-filler under the detail).
  assert.equal(got.fallbackLevel, got.level + 1);
  assert.ok(got.fallback.every((t) => t.level === got.level + 1));
});

test('viewerBackgroundTiles gives no fallback when detail is already the coarsest Level', () => {
  const native = { w: 1000, h: 1000 };
  const box = { w: 1920, h: 1080 };
  // Zoomed all the way out: the whole Scene framed, density tiny → coarsest Level.
  const cam = { x: 0, y: 0, w: 1000, h: 562.5, rotation: 0 };
  // Force the coarsest Level by asking for a huge rect at a tiny density.
  const maxLevel = levelCount(native) - 1;
  const got = viewerBackgroundTiles(native, { ...cam, w: 100000, h: 100000 }, box, 1);
  assert.equal(got.level, maxLevel, 'clamped to the pyramid floor');
  assert.equal(got.fallbackLevel, maxLevel);
  assert.deepEqual(got.fallback, [], 'no coarser Level to fall back to');
});

test('viewerBackgroundTiles always emits the single coarsest Tile as a base cover', () => {
  const native = { w: 4000, h: 3000 };
  const box = { w: 1920, h: 1080 };
  const maxLevel = levelCount(native) - 1;
  // Whatever the Camera frames, the base is always the one coarsest Tile (0,0) at
  // the pyramid floor, placed at its whole-Scene render rect — a permanent cover.
  for (const cam of [
    { x: 0, y: 0, w: 4000, h: 2250, rotation: 0 },
    { x: 1000, y: 500, w: 800, h: 450, rotation: 0 },
    { x: 200, y: 200, w: 600, h: 337.5, rotation: 90 },
  ]) {
    const got = viewerBackgroundTiles(native, cam, box, 1);
    assert.deepEqual(got.base, [
      { level: maxLevel, col: 0, row: 0, rect: tileRenderRect(native, maxLevel, 0, 0) },
    ]);
  }
});

test('viewerBackgroundTiles picks the Level with hysteresis off prevLevel', () => {
  const native = { w: 1024, h: 1024 }; // Levels 0 (scale 1) and 1 (scale 0.5)
  const box = { w: 1024, h: 576 };
  // A Camera rect + box giving a density parked just past the 0.5 boundary: bare
  // selection would flip, but with prevLevel it must hold — no whole-set swap.
  const cam = { x: 0, y: 0, w: 1024 / 0.55, h: (1024 / 0.55) * (576 / 1024), rotation: 0 };
  const density = viewerTileDensity(cam, box, 1);
  assert.ok(density.x > 0.5 && density.x < 0.6, 'density sits inside the deadband');
  // First cull (prevLevel null) matches bare selectLevel.
  const first = viewerBackgroundTiles(native, cam, box, 1, null);
  assert.equal(first.level, selectLevel(native, density.x, density.y));
  // Sitting on the coarser Level 1, the same density holds Level 1 (sticky).
  const held = viewerBackgroundTiles(native, cam, box, 1, 1);
  assert.equal(held.level, selectLevelSticky(native, density.x, density.y, 1));
  assert.equal(held.level, 1, 'hysteresis keeps the previous Level inside the deadband');
});

// --- Tile URL -----------------------------------------------------------------

test('tileUrl points at the nested Pyramid path served by /assets', () => {
  assert.equal(
    tileUrl('camp1', 'scene1', 'abc123', 2, 3, 4),
    '/assets/camp1/scene1/tiles/abc123/2/3_4.webp',
  );
});

test('tileUrl encodes the baseId segment', () => {
  assert.equal(
    tileUrl('c', 's', 'a b/c', 0, 0, 0),
    '/assets/c/s/tiles/a%20b%2Fc/0/0_0.webp',
  );
});

// --- renderSeq supersede gate (ordering) -------------------------------------

test('supersede gate applies a lone update once decoded', async () => {
  const gate = createSupersedeGate();
  const applied = [];
  const ok = await gate.run(
    () => Promise.resolve(),
    () => applied.push('one'),
  );
  assert.equal(ok, true);
  assert.deepEqual(applied, ['one']);
});

test('supersede gate does NOT apply an update overtaken by a newer one', async () => {
  // Two updates race: the FIRST (older Camera position, coarser Tiles) decodes
  // SLOWLY, the second decodes first and applies. When the slow first finally
  // resolves it must stand down — else the players' screen regresses to the older
  // frame out of order (ADR-0017 renderSeq supersede).
  const gate = createSupersedeGate();
  const applied = [];
  let resolveA;
  const decodeA = () => new Promise((r) => { resolveA = r; });
  const pA = gate.run(decodeA, () => applied.push('A'));
  const pB = gate.run(() => Promise.resolve(), () => applied.push('B'));

  assert.equal(await pB, true, 'the newer update applies');
  resolveA();
  assert.equal(await pA, false, 'the superseded update stands down');
  assert.deepEqual(applied, ['B'], 'only the newest frame ever lands');
});

test('supersede gate applies both when they run strictly in sequence', async () => {
  const gate = createSupersedeGate();
  const applied = [];
  assert.equal(await gate.run(() => Promise.resolve(), () => applied.push('A')), true);
  assert.equal(await gate.run(() => Promise.resolve(), () => applied.push('B')), true);
  assert.deepEqual(applied, ['A', 'B']);
});
