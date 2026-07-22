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
  snapPointToGrid,
  snapPointToCell,
  snapLengthToGrid,
  snapActive,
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

// --- Shift-snap (ticket 03 follow-up) ----------------------------------------

test('snapPointToGrid snaps to the half-cell lattice on square grids, offset-aware', () => {
  const g = { type: 'square', cell: 70, offsetX: 10, offsetY: 0 };
  // Half-cell step of 35 from the offset: 47 → 45 (10 + 35), 30 → 35.
  assert.deepEqual(snapPointToGrid(g, { x: 47, y: 30 }), { x: 45, y: 35 });
  // Cell corners and centres are both on the lattice.
  assert.deepEqual(snapPointToGrid(g, { x: 81, y: 71 }), { x: 80, y: 70 });
});

test('snapPointToGrid lands on hex centres on hex grids', () => {
  const g = { type: 'hex', orientation: 'pointy', cell: 70, offsetX: 0, offsetY: 0 };
  const step = 1.5 * (70 / Math.sqrt(3)); // the staggered row spacing
  const p = snapPointToGrid(g, { x: 72, y: 62 });
  // Row j=1 is nudged half a cell; the nearest centre to (72, 62) is (105, step).
  assert.equal(p.x, 105);
  assert.ok(Math.abs(p.y - step) < 1e-9);
});

test('snapLengthToGrid rounds to half-cell multiples and never collapses', () => {
  const g = { type: 'square', cell: 70 };
  assert.equal(snapLengthToGrid(g, 100), 105);
  assert.equal(snapLengthToGrid(g, 10), 35, 'clamped to one half-cell');
});

test('snapPointToGrid takes a lattice fraction of the cell — the DM snap-size choice', () => {
  const g = { type: 'square', cell: 80, offsetX: 10, offsetY: 0 };
  // Full cells only: 47 is nearest the offset corner at 10.
  assert.deepEqual(snapPointToGrid(g, { x: 47, y: 47 }, 1), { x: 10, y: 80 });
  // Quarter cells (step 20): 47 → 50, 47 → 40.
  assert.deepEqual(snapPointToGrid(g, { x: 47, y: 47 }, 0.25), { x: 50, y: 40 });
  // Eighth cells (step 10): 47 → 50 on both axes.
  assert.deepEqual(snapPointToGrid(g, { x: 47, y: 47 }, 0.125), { x: 50, y: 50 });
  // Unspecified stays the half-cell lattice — the long-standing default.
  assert.deepEqual(snapPointToGrid(g, { x: 47, y: 47 }), { x: 50, y: 40 });
});

test('a hex grid ignores the fraction — centres are the only honest lattice', () => {
  const g = { type: 'hex', orientation: 'pointy', cell: 70, offsetX: 0, offsetY: 0 };
  assert.deepEqual(snapPointToGrid(g, { x: 72, y: 62 }, 0.125), snapPointToGrid(g, { x: 72, y: 62 }));
});

test('snapPointToCell lands a square-grid point on the CENTRE of its cell, offset-aware', () => {
  const g = { type: 'square', cell: 70, offsetX: 10, offsetY: 0 };
  // (47, 30) sits in the first cell (10..80 on x, 0..70 on y): centre (45, 35).
  assert.deepEqual(snapPointToCell(g, { x: 47, y: 30 }), { x: 45, y: 35 });
  // A point in the next cell along lands on that cell's centre, never a corner.
  assert.deepEqual(snapPointToCell(g, { x: 100, y: 100 }), { x: 115, y: 105 });
});

test('snapPointToCell never lands a chip on a cell corner (the straddle a Token must avoid)', () => {
  const g = { type: 'square', cell: 80, offsetX: 0, offsetY: 0 };
  // Exactly on a corner: the cell to the upper-right owns it → its centre.
  assert.deepEqual(snapPointToCell(g, { x: 80, y: 80 }), { x: 120, y: 120 });
});

test('snapPointToCell reuses hex centres on hex grids', () => {
  const g = { type: 'hex', orientation: 'pointy', cell: 70, offsetX: 0, offsetY: 0 };
  // Same result as snapPointToGrid, which already snaps hexes to centres.
  assert.deepEqual(snapPointToCell(g, { x: 72, y: 62 }), snapPointToGrid(g, { x: 72, y: 62 }));
});

test('snapLengthToGrid follows the fraction, still never collapsing below one step', () => {
  const g = { type: 'square', cell: 80 };
  assert.equal(snapLengthToGrid(g, 47, 0.25), 40);
  assert.equal(snapLengthToGrid(g, 3, 0.25), 20, 'clamped to one quarter-cell');
  assert.equal(snapLengthToGrid(g, 100, 1), 80);
});

// --- snapActive: the Snap-to-Grid mode gate (ticket 01) ----------------------

// The one place every snappable gesture asks "do I snap this event?". The
// statusbar toggle sets the default; Shift always yields the opposite of the
// current mode, so Shift keeps meaning "the other thing" in both modes.
test('snapActive: mode off is the historic feel — only Shift snaps', () => {
  assert.equal(snapActive(false, false), false, 'no mode, no Shift: raw');
  assert.equal(snapActive(false, true), true, 'no mode, Shift: snap');
});

test('snapActive: mode on snaps by default — Shift releases to raw', () => {
  assert.equal(snapActive(true, false), true, 'mode on, no Shift: snap');
  assert.equal(snapActive(true, true), false, 'mode on, Shift: raw');
});
