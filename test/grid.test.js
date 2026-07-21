// Seam A — the pure Grid core (public/grid.js).
//
// The Grid is a square or hex cell overlay in Scene Space that also sets the
// Scene's measurement scale. These assert the two things that can be wrong: the
// px↔feet conversions the DM View, Viewer and (later) measurements all read
// distance through, and that a stored config is always normalized to something
// sane. Pure functions, no DOM — the highest-value, deterministic tests (spec,
// Seam A: "square/hex scale conversions").

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_FEET_PER_CELL,
  defaultGrid,
  normalizeGrid,
  pixelsPerFoot,
  pixelsToFeet,
  feetToPixels,
  gridPath,
} from '../public/grid.js';

// --- Defaults & normalization -----------------------------------------------

test('a fresh Grid is a visible 5 ft square', () => {
  const g = defaultGrid();
  assert.equal(g.type, 'square');
  assert.equal(g.feetPerCell, DEFAULT_FEET_PER_CELL);
  assert.equal(g.feetPerCell, 5);
  assert.equal(g.showOnViewer, true);
});

test('normalizeGrid coerces junk to a sane, complete config', () => {
  const g = normalizeGrid({ type: 'triangle', orientation: 'sideways', cell: -10, feetPerCell: 0 });
  assert.equal(g.type, 'square'); // unknown type → square
  assert.equal(g.orientation, 'pointy'); // unknown orientation → pointy
  assert.ok(g.cell > 0, 'a non-positive cell falls back to a legible default');
  assert.equal(g.feetPerCell, DEFAULT_FEET_PER_CELL); // non-positive scale → default
  assert.equal(g.showOnViewer, true); // absent → visible
});

test('normalizeGrid clamps a tiny cell up to the legible minimum', () => {
  assert.ok(normalizeGrid({ cell: 1 }).cell >= 4, 'cell never drops below the minimum');
});

test('normalizeGrid keeps valid hex config and canonicalizes the offset', () => {
  const g = normalizeGrid({
    type: 'hex',
    orientation: 'flat',
    cell: 90,
    offsetX: 12,
    offsetY: -6, // periodic: wraps into [0, cell) so storage matches the UI slider
    feetPerCell: 10,
    showOnViewer: false,
  });
  assert.deepEqual(g, {
    type: 'hex',
    cell: 90,
    offsetX: 12,
    offsetY: 84, // -6 mod 90
    orientation: 'flat',
    feetPerCell: 10,
    unit: 'ft', // absent → default
    showOnViewer: false,
    color: '#ffffff', // absent → default
    lineWidth: 1, // absent → default
    opacity: 0.5, // absent → default
  });
});

test('normalizeGrid keeps a valid hex colour and clamps line thickness', () => {
  const g = normalizeGrid({ color: '#A1B2C3', lineWidth: 3 });
  assert.equal(g.color, '#a1b2c3', 'a valid hex colour is kept (lower-cased)');
  assert.equal(g.lineWidth, 3);
  assert.equal(normalizeGrid({ lineWidth: 0 }).lineWidth, 1, 'below the minimum clamps up');
  assert.equal(normalizeGrid({ lineWidth: 99 }).lineWidth, 8, 'above the maximum clamps down');
});

test('normalizeGrid clamps line opacity into 0..1, defaulting when absent or junk', () => {
  assert.equal(normalizeGrid({}).opacity, 0.5, 'absent → default');
  assert.equal(normalizeGrid({ opacity: 0.25 }).opacity, 0.25);
  assert.equal(normalizeGrid({ opacity: -1 }).opacity, 0, 'below 0 clamps up');
  assert.equal(normalizeGrid({ opacity: 5 }).opacity, 1, 'above 1 clamps down');
  assert.equal(normalizeGrid({ opacity: 'x' }).opacity, 0.5, 'junk → default');
});

test('normalizeGrid rejects a malformed colour, falling back to the default', () => {
  assert.equal(normalizeGrid({ color: 'red' }).color, '#ffffff');
  assert.equal(normalizeGrid({ color: '#abc' }).color, '#ffffff'); // shorthand not accepted
  assert.equal(normalizeGrid({ color: 42 }).color, '#ffffff');
});

test('normalizeGrid wraps an offset larger than a cell into [0, cell)', () => {
  const g = normalizeGrid({ cell: 100, offsetX: 250, offsetY: -30 });
  assert.equal(g.offsetX, 50); // 250 mod 100
  assert.equal(g.offsetY, 70); // -30 mod 100
});

test('a missing grid normalizes to the default', () => {
  assert.deepEqual(normalizeGrid(undefined), defaultGrid());
  assert.deepEqual(normalizeGrid(null), defaultGrid());
});

// --- px ↔ feet: square -------------------------------------------------------

test('a square grid converts pixels to feet through its cell scale', () => {
  // 70 px cell at 5 ft/cell → 14 px per foot.
  const grid = { type: 'square', cell: 70, feetPerCell: 5 };
  assert.equal(pixelsPerFoot(grid), 14);
  assert.equal(pixelsToFeet(grid, 70), 5); // one cell is 5 ft
  assert.equal(pixelsToFeet(grid, 140), 10); // two cells, 10 ft
  assert.equal(feetToPixels(grid, 5), 70); // and back
});

test('a square grid honours a non-default feet-per-cell', () => {
  const grid = { type: 'square', cell: 50, feetPerCell: 10 }; // 5 px per foot
  assert.equal(pixelsPerFoot(grid), 5);
  assert.equal(pixelsToFeet(grid, 100), 20);
  assert.equal(feetToPixels(grid, 30), 150);
});

// --- px ↔ feet: hex ----------------------------------------------------------

test('a hex grid converts pixels to feet through its cell scale', () => {
  // `cell` is the across-flats / centre-to-centre step, so the scale reads the
  // same way as a square: 80 px cell at 5 ft/cell → 16 px per foot.
  const grid = { type: 'hex', orientation: 'pointy', cell: 80, feetPerCell: 5 };
  assert.equal(pixelsPerFoot(grid), 16);
  assert.equal(pixelsToFeet(grid, 80), 5); // one hex step is 5 ft
  assert.equal(pixelsToFeet(grid, 160), 10);
  assert.equal(feetToPixels(grid, 15), 240);
});

test('orientation does not change a hex grid’s distance scale', () => {
  const pointy = { type: 'hex', orientation: 'pointy', cell: 60, feetPerCell: 5 };
  const flat = { type: 'hex', orientation: 'flat', cell: 60, feetPerCell: 5 };
  assert.equal(pixelsPerFoot(pointy), pixelsPerFoot(flat));
  assert.equal(pixelsToFeet(flat, 120), pixelsToFeet(pointy, 120));
});

test('round-tripping feet → px → feet is lossless', () => {
  for (const grid of [
    { type: 'square', cell: 64, feetPerCell: 5 },
    { type: 'hex', orientation: 'flat', cell: 100, feetPerCell: 10 },
  ]) {
    assert.equal(pixelsToFeet(grid, feetToPixels(grid, 30)), 30);
  }
});

// --- geometry ----------------------------------------------------------------

test('a square grid path draws the right number of lines across the Scene', () => {
  // cell 100, no offset, over 300×200: verticals at 0,100,200,300 and horizontals
  // at 0,100,200 — a vertical is a "V" command, a horizontal an "H".
  const d = gridPath({ type: 'square', cell: 100, offsetX: 0, offsetY: 0 }, 300, 200);
  assert.equal((d.match(/V/g) || []).length, 4, 'four vertical lines');
  assert.equal((d.match(/H/g) || []).length, 3, 'three horizontal lines');
});

test('a square grid offset shifts where the lines fall', () => {
  const d = gridPath({ type: 'square', cell: 100, offsetX: 30, offsetY: 0 }, 300, 200);
  assert.ok(d.startsWith('M30 0V200'), `first vertical is at the offset, got ${d.slice(0, 12)}`);
});

test('a hex grid path is a set of closed hexagons and differs by orientation', () => {
  const pointy = gridPath({ type: 'hex', orientation: 'pointy', cell: 80 }, 400, 300);
  const flat = gridPath({ type: 'hex', orientation: 'flat', cell: 80 }, 400, 300);
  assert.ok(pointy.includes('Z'), 'hexes are closed subpaths');
  assert.ok((pointy.match(/Z/g) || []).length > 1, 'more than one hex is drawn');
  assert.notEqual(pointy, flat, 'orientation changes the geometry');
});

test('normalizeGrid defaults the scale unit to ft and validates it', () => {
  assert.equal(normalizeGrid({}).unit, 'ft', 'absent → ft');
  assert.equal(normalizeGrid({ unit: 'mi' }).unit, 'mi', 'a supported unit is kept');
  assert.equal(normalizeGrid({ unit: 'furlong' }).unit, 'ft', 'an unsupported unit falls back to ft');
});
