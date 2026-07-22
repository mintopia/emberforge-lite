// Seam A — nudgeStep: the pure arrow-key nudge step size from grid.js.
//
// Spec (ticket 02): snap off → 1 Scene-Space px; snap on → one snap lattice
// step (cell × fraction). Shift inverts the current snap mode, matching the
// same rule as drag and resize (snapActive XOR).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { nudgeStep, snapActive } from '../public/grid.js';

const SQUARE_70 = { type: 'square', cell: 70, offsetX: 0, offsetY: 0, feetPerCell: 5 };
const HEX_90   = { type: 'hex',    cell: 90, offsetX: 0, offsetY: 0, feetPerCell: 5 };

// --- snapActive baseline (gate used by nudgeStep) ----------------------------

test('snapActive: off + no Shift → no snap', () => assert.equal(snapActive(false, false), false));
test('snapActive: off + Shift → snap (inverted)',  () => assert.equal(snapActive(false, true),  true));
test('snapActive: on  + no Shift → snap (default)',() => assert.equal(snapActive(true,  false), true));
test('snapActive: on  + Shift → no snap (inverted)',() => assert.equal(snapActive(true, true),  false));

// --- nudgeStep: snap off (the historic feel) ---------------------------------

test('snap off, no Shift → 1 Scene-Space px (free nudge)', () => {
  assert.equal(nudgeStep(SQUARE_70, false, false), 1);
});

test('snap off, Shift held → snap step (Shift inverts to on)', () => {
  // snap off + Shift → snapActive true → one snap lattice unit (fraction ½ default)
  assert.equal(nudgeStep(SQUARE_70, false, true), 35); // 70 × 0.5
});

// --- nudgeStep: snap on -------------------------------------------------------

test('snap on, no Shift → snap step (½ cell default)', () => {
  assert.equal(nudgeStep(SQUARE_70, true, false), 35); // 70 × 0.5
});

test('snap on, Shift held → 1 px (Shift inverts to off)', () => {
  assert.equal(nudgeStep(SQUARE_70, true, true), 1);
});

// --- snap fractions -----------------------------------------------------------

test('snap on, fraction 1 (full cell) → cell px', () => {
  assert.equal(nudgeStep(SQUARE_70, true, false, 1), 70);
});

test('snap on, fraction ¼ → quarter cell', () => {
  assert.equal(nudgeStep(SQUARE_70, true, false, 0.25), 17.5);
});

test('snap on, fraction ⅛ → eighth cell', () => {
  assert.equal(nudgeStep(SQUARE_70, true, false, 0.125), 8.75);
});

test('snap on, junk fraction → coerces to ½ (historic default)', () => {
  assert.equal(nudgeStep(SQUARE_70, true, false, 0.99), 35);
});

// --- hex grid -----------------------------------------------------------------

test('hex grid, snap on → one full cell (edge-adjacent centre step)', () => {
  assert.equal(nudgeStep(HEX_90, true, false), 90);
});

test('hex grid, snap off → 1 px regardless of cell size', () => {
  assert.equal(nudgeStep(HEX_90, false, false), 1);
});
