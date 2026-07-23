// The pure tile-geometry core (public/tile-geometry.js).
//
// This is the one module the server Tile generator and both renderers (DM View,
// Viewer) share, so the Tile Pyramid math — Pyramid Level dimensions, per-Tile
// crop and render rectangles, axis-independent scale, and the Level-selection
// rule — lives in exactly one place and cannot drift (ADR-0017). Pure functions,
// no I/O — the highest-value, deterministic tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  TILE_SIZE,
  OVERLAP,
  levelDimensions,
  levelCount,
  levelScale,
  tileGrid,
  tileContentBox,
  tileCropBox,
  tileRenderRect,
  tilesInRect,
  selectLevel,
  selectLevelSticky,
  backgroundThumbnailTile,
} from '../public/tile-geometry.js';

// A square power-of-two map (clean halving), a wide map (one axis fits a single
// Tile long before the other), and a prime-dimensioned map (ceil rounds the two
// axes apart, so scaleX and scaleY genuinely differ).
const SQUARE = { w: 1024, h: 1024 };
const WIDE = { w: 2000, h: 100 };
const PRIME = { w: 1031, h: 1027 };

// Tolerance for floating scale/Scene-Space comparisons.
const EPS = 1e-9;

// --- Constants ---------------------------------------------------------------

test('a Tile is 512 px with a 1 px overlap', () => {
  assert.equal(TILE_SIZE, 512);
  assert.equal(OVERLAP, 1);
});

// --- Pyramid Level dimensions ------------------------------------------------

test('Level 0 is the native resolution', () => {
  assert.deepEqual(levelDimensions(SQUARE, 0), { w: 1024, h: 1024 });
});

test('each Level halves the one below, rounding up (ceil)', () => {
  assert.deepEqual(levelDimensions(SQUARE, 1), { w: 512, h: 512 });
  assert.deepEqual(levelDimensions(SQUARE, 2), { w: 256, h: 256 });
  // Odd source: 1031 -> 516 -> 258; 1027 -> 514 -> 257. Ceil, per axis.
  assert.deepEqual(levelDimensions(PRIME, 1), { w: 516, h: 514 });
  assert.deepEqual(levelDimensions(PRIME, 2), { w: 258, h: 257 });
});

// --- Level count -------------------------------------------------------------

test('levels run 0..L for the smallest L where both axes fit a single Tile', () => {
  // 1024 -> 512 at L1: both axes <= 512, so L1 is the last Level. Count = 2.
  assert.equal(levelCount(SQUARE), 2);
});

test('a background already smaller than a Tile is a single Level', () => {
  assert.equal(levelCount({ w: 300, h: 200 }), 1);
  assert.equal(levelCount({ w: 512, h: 512 }), 1);
});

test('the coarsest axis-binding Level count uses whichever axis is larger', () => {
  // WIDE: h fits a Tile at L0, but w (2000) forces halving: 2000 -> 1000 -> 500.
  // L2 is first with both axes <= 512, so count = 3.
  assert.equal(levelCount(WIDE), 3);
  // Prime: 1031 -> 516 (L1, still > 512) -> 258 (L2). Count = 3.
  assert.equal(levelCount(PRIME), 3);
});

// --- Axis-independent scale --------------------------------------------------

test('scaleX and scaleY are each (level dim / native dim)', () => {
  assert.deepEqual(levelScale(SQUARE, 0), { x: 1, y: 1 });
  assert.deepEqual(levelScale(SQUARE, 1), { x: 0.5, y: 0.5 });
});

test('odd/prime dimensions make scaleX and scaleY differ — they are computed independently', () => {
  const s = levelScale(PRIME, 1);
  assert.equal(s.x, 516 / 1031);
  assert.equal(s.y, 514 / 1027);
  assert.notEqual(s.x, s.y, 'the two axes must not be collapsed into one scale');
});

// --- Tile content boxes (pure, pre-bleed grid) -------------------------------

test('a full interior Tile content box is 512x512 at its grid position', () => {
  // A 2000-wide map at L0 has interior columns; column 1 sits at x=512.
  assert.deepEqual(tileContentBox({ w: 2000, h: 2000 }, 0, 1, 1), {
    x: 512,
    y: 512,
    w: 512,
    h: 512,
  });
});

test('edge Tiles report their true sub-512 size, never full-size', () => {
  // 1024 wide => two columns: [0..512) and [512..1024). Both are exactly 512 here,
  // so use a map with a remainder: 1200 wide => columns at 0, 512, 1024; the last
  // is 1200-1024 = 176 wide.
  const box = tileContentBox({ w: 1200, h: 700 }, 0, 2, 1);
  assert.equal(box.x, 1024);
  assert.equal(box.w, 176, 'last column is the remainder, not 512');
  assert.equal(box.y, 512);
  assert.equal(box.h, 700 - 512, 'last row is the remainder, not 512');
  assert.ok(box.w < TILE_SIZE && box.h < TILE_SIZE);
});

test('content boxes tile each Level exactly — no gaps, no overlaps', () => {
  // For several maps and every Level, the union of content boxes must partition
  // the Level exactly: contiguous columns/rows, last reaching the Level edge, and
  // total area equal to the Level area.
  for (const native of [SQUARE, WIDE, PRIME, { w: 1200, h: 700 }, { w: 4001, h: 2999 }]) {
    for (let level = 0; level < levelCount(native); level++) {
      const dim = levelDimensions(native, level);
      const { cols, rows } = tileGrid(native, level);
      let area = 0;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const box = tileContentBox(native, level, col, row);
          // Position is exactly the grid step.
          assert.equal(box.x, col * TILE_SIZE, `x at ${col},${row} L${level}`);
          assert.equal(box.y, row * TILE_SIZE, `y at ${col},${row} L${level}`);
          // Contiguity: this box's far edge is the next box's near edge, and the
          // last box reaches the Level edge exactly.
          const expectedW = col === cols - 1 ? dim.w - col * TILE_SIZE : TILE_SIZE;
          const expectedH = row === rows - 1 ? dim.h - row * TILE_SIZE : TILE_SIZE;
          assert.equal(box.w, expectedW, `w at ${col},${row} L${level}`);
          assert.equal(box.h, expectedH, `h at ${col},${row} L${level}`);
          area += box.w * box.h;
        }
      }
      assert.equal(area, dim.w * dim.h, `content covers L${level} with no gap/overlap`);
    }
  }
});

// --- Overlap bleed (crop box in Level pixels) --------------------------------

test('interior Tiles bleed 1 px outward on every interior edge', () => {
  // A 2000x2000 map at L0: column/row 1 is interior on all four sides.
  const content = tileContentBox({ w: 2000, h: 2000 }, 0, 1, 1);
  const crop = tileCropBox({ w: 2000, h: 2000 }, 0, 1, 1);
  assert.equal(crop.x, content.x - OVERLAP);
  assert.equal(crop.y, content.y - OVERLAP);
  assert.equal(crop.w, content.w + 2 * OVERLAP);
  assert.equal(crop.h, content.h + 2 * OVERLAP);
});

test('outer-boundary edges have no bleed; only interior edges do', () => {
  // 1200x700 at L0: columns 0,1,2 rows 0,1. Top-left Tile (0,0) is outer on its
  // left and top, interior on its right and bottom.
  const tl = tileCropBox({ w: 1200, h: 700 }, 0, 0, 0);
  assert.equal(tl.x, 0, 'no left bleed on the outer-left column');
  assert.equal(tl.y, 0, 'no top bleed on the outer-top row');
  assert.equal(tl.w, 512 + OVERLAP, 'right bleed only');
  assert.equal(tl.h, 512 + OVERLAP, 'bottom bleed only');

  // Bottom-right Tile (2,1) is outer on its right and bottom, interior left/top.
  const brContent = tileContentBox({ w: 1200, h: 700 }, 0, 2, 1);
  const br = tileCropBox({ w: 1200, h: 700 }, 0, 2, 1);
  assert.equal(br.x, brContent.x - OVERLAP, 'left bleed');
  assert.equal(br.y, brContent.y - OVERLAP, 'top bleed');
  assert.equal(br.w, brContent.w + OVERLAP, 'right edge is outer: no right bleed');
  assert.equal(br.h, brContent.h + OVERLAP, 'bottom edge is outer: no bottom bleed');
});

test('a single-Tile Level has no bleed at all — every edge is outer', () => {
  const crop = tileCropBox({ w: 400, h: 300 }, 0, 0, 0);
  assert.deepEqual(crop, { x: 0, y: 0, w: 400, h: 300 });
});

// --- Render rect (Scene Space) -----------------------------------------------

test('the render rect is the crop box mapped into Scene Space by the per-axis scale', () => {
  const native = PRIME;
  const level = 1;
  const crop = tileCropBox(native, level, 1, 1);
  const scale = levelScale(native, level);
  const rect = tileRenderRect(native, level, 1, 1);
  assert.ok(Math.abs(rect.x - crop.x / scale.x) < EPS);
  assert.ok(Math.abs(rect.y - crop.y / scale.y) < EPS);
  assert.ok(Math.abs(rect.w - crop.w / scale.x) < EPS);
  assert.ok(Math.abs(rect.h - crop.h / scale.y) < EPS);
});

test('at Level 0 the render rect equals the crop box (scale is 1:1 with Scene Space)', () => {
  const crop = tileCropBox({ w: 1200, h: 700 }, 0, 1, 0);
  const rect = tileRenderRect({ w: 1200, h: 700 }, 0, 1, 0);
  assert.deepEqual(rect, crop);
});

// --- Level selection ---------------------------------------------------------

test('selectLevel returns the coarsest Level whose scale still meets both densities', () => {
  // SQUARE has Levels 0 (scale 1) and 1 (scale 0.5). A density of 0.5 is met by
  // both, so the coarsest — Level 1 — is chosen.
  assert.equal(selectLevel(SQUARE, 0.5, 0.5), 1);
  // A density of 0.75 is met only by Level 0.
  assert.equal(selectLevel(SQUARE, 0.75, 0.75), 0);
});

test('selectLevel is axis-aware: the stricter axis binds', () => {
  // Level 1 scale is { x: 0.5, y: 0.5 }. If the vertical density demands more than
  // 0.5, Level 1 fails on Y even though X would allow it — Level 0 is chosen.
  assert.equal(selectLevel(SQUARE, 0.4, 0.6), 0);
  assert.equal(selectLevel(SQUARE, 0.4, 0.4), 1);
});

test('selectLevel clamps to native (Level 0) when the density exceeds full resolution', () => {
  // A hi-DPI viewer zoomed past native demands density > 1; nothing is sharper
  // than native, so Level 0 is the floor.
  assert.equal(selectLevel(SQUARE, 2, 2), 0);
});

test('selectLevel clamps to the coarsest available Level when zoomed far out', () => {
  // A tiny density (zoomed way out) would prefer a Level below the pyramid floor;
  // it clamps to the last Level.
  const last = levelCount(WIDE) - 1;
  assert.equal(selectLevel(WIDE, 1e-6, 1e-6), last);
});

// --- selectLevelSticky: hysteresis that stops a hovering zoom from flip-flopping

test('selectLevelSticky with no previous Level matches bare selectLevel', () => {
  // The first cull has nothing to be sticky about.
  assert.equal(selectLevelSticky(SQUARE, 0.5, 0.5, null), selectLevel(SQUARE, 0.5, 0.5));
  assert.equal(selectLevelSticky(SQUARE, 0.75, 0.75, null), selectLevel(SQUARE, 0.75, 0.75));
});

test('selectLevelSticky holds the previous Level inside the deadband', () => {
  // SQUARE's Level 0/1 boundary is density 0.5. Sitting on Level 1, a nudge to 0.55
  // (which bare selectLevel would answer 0) is inside the 20% deadband — stay on 1.
  assert.equal(selectLevel(SQUARE, 0.55, 0.55), 0); // bare would flip
  assert.equal(selectLevelSticky(SQUARE, 0.55, 0.55, 1), 1); // sticky holds
  // Symmetrically, sitting on Level 0, a nudge to 0.45 stays on 0.
  assert.equal(selectLevel(SQUARE, 0.45, 0.45), 1); // bare would flip
  assert.equal(selectLevelSticky(SQUARE, 0.45, 0.45, 0), 0); // sticky holds
});

test('selectLevelSticky commits the change once the density clears the deadband', () => {
  // Zoom in decisively (density well past 0.5 + margin): Level 1 → 0.
  assert.equal(selectLevelSticky(SQUARE, 0.7, 0.7, 1), 0);
  // Zoom out decisively (density well below 0.5 − margin): Level 0 → 1.
  assert.equal(selectLevelSticky(SQUARE, 0.38, 0.38, 0), 1);
});

test('selectLevelSticky does not oscillate while the zoom hovers on a boundary', () => {
  // A slow zoom parked around the 0.5 boundary must never flip Level — that flip is
  // the flicker. Track the chosen Level frame to frame across a hovering sweep.
  let level = selectLevel(SQUARE, 0.5, 0.5); // start where bare selection lands (1)
  for (const d of [0.5, 0.52, 0.48, 0.55, 0.45, 0.51, 0.49, 0.53, 0.47]) {
    level = selectLevelSticky(SQUARE, d, d, level);
    assert.equal(level, 1, `hovering density ${d} must not swap the Tile set`);
  }
});

// --- Culling: the Tiles intersecting a visible Scene-Space rect ---------------

test('tilesInRect returns every Tile of a Level for a full-Scene rect', () => {
  // At Level 0 of a 1600×1000 map the grid is 4×2 = 8 Tiles; a rect covering the
  // whole Scene must select all of them.
  const native = { w: 1600, h: 1000 };
  const { cols, rows } = tileGrid(native, 0);
  const all = tilesInRect(native, 0, { x: 0, y: 0, w: 1600, h: 1000 });
  assert.equal(all.length, cols * rows);
});

test('tilesInRect selects only the Tiles overlapping a small viewport', () => {
  // A 100×100 window at the top-left of a 1600×1000 map at Level 0 sits wholly
  // inside Tile (0,0) — only that Tile is decoded.
  const native = { w: 1600, h: 1000 };
  const sel = tilesInRect(native, 0, { x: 10, y: 10, w: 100, h: 100 });
  assert.deepEqual(
    sel.map((t) => [t.col, t.row]),
    [[0, 0]],
  );
});

test('tilesInRect includes the neighbour when the viewport straddles a Tile seam', () => {
  // A window straddling the 512 px column boundary must select both columns so
  // the seam is covered (the overlap bleed hides it).
  const native = { w: 1600, h: 1000 };
  const sel = tilesInRect(native, 0, { x: 500, y: 10, w: 40, h: 40 });
  const cols = new Set(sel.map((t) => t.col));
  assert.ok(cols.has(0) && cols.has(1), 'both sides of the seam are present');
});

test("tilesInRect's rects are the Tiles' render rects (drift-free with tileRenderRect)", () => {
  const native = { w: 1200, h: 700 };
  const sel = tilesInRect(native, 0, { x: 0, y: 0, w: 1200, h: 700 });
  for (const t of sel) {
    assert.deepEqual(t.rect, tileRenderRect(native, 0, t.col, t.row));
  }
});

test('tilesInRect returns nothing for a rect off the Scene', () => {
  const native = { w: 1600, h: 1000 };
  assert.deepEqual(tilesInRect(native, 0, { x: 5000, y: 5000, w: 100, h: 100 }), []);
});

// --- backgroundThumbnailTile (issue #86) -----------------------------------
//
// A Scene background thumbnail (library row, Scene header) must render from a low
// Pyramid-Level Tile, never the whole original (ADR-0017: no browser-rendered
// whole-background consumers remain). The thumbnail is the coarsest Level's single
// Tile — the Level at which the whole background fits one Tile — at col 0, row 0.

test('backgroundThumbnailTile picks the coarsest single Tile of the Pyramid', () => {
  for (const native of [SQUARE, WIDE, { w: 1600, h: 1000 }, { w: 4099, h: 3001 }]) {
    const levels = levelCount(native);
    const tile = backgroundThumbnailTile({ tiles: { levels } });
    assert.deepEqual(tile, { level: levels - 1, col: 0, row: 0 });
    // That Level really is a single Tile — the whole background in one image, so a
    // thumbnail from it never decodes more than one coarse Tile.
    const { cols, rows } = tileGrid(native, tile.level);
    assert.deepEqual([cols, rows], [1, 1], 'the coarsest Level fits a single Tile');
  }
});

test('backgroundThumbnailTile returns null for a background with no Pyramid', () => {
  // A pre-tiling legacy background (no `tiles`) has no Tile to render — the caller
  // shows an empty placeholder rather than fall back to the whole original.
  assert.equal(backgroundThumbnailTile({ file: 'bg.png', w: 100, h: 100 }), null);
  assert.equal(backgroundThumbnailTile(null), null);
  assert.equal(backgroundThumbnailTile(undefined), null);
  assert.equal(backgroundThumbnailTile({ tiles: {} }), null);
});
