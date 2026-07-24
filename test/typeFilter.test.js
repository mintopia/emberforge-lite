// Seam A — the pure type-filter core (ticket 04). No DOM, no network, no
// server state: just the logic that decides which object-list rows survive a
// given set of active type toggles.
//
// Spec (confirmed in .scratch/usability/issues/04-object-list-type-filter.md
// and map.md):
//   - none active  → show every row (the "all" default)
//   - one active   → only that type
//   - several      → union
//   - Fog row always passes through (it's not an Object)
//   - Group rows (ticket 05) show when any child matches — tested here with a
//     stub so the seam stays clean for 05

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { filterObjectListRows, FILTERABLE_TYPES } from '../public/typeFilter.js';

// Helpers: minimal row shapes matching what objectListRows() produces.
function row(type, id = type) {
  return { entry: { id, type }, stackIndex: 0 };
}
function fogRow() {
  return { entry: { id: 'fog', type: 'fog' }, stackIndex: 0 };
}

// --- FILTERABLE_TYPES --------------------------------------------------------

test('FILTERABLE_TYPES lists every filterable object type exactly once', () => {
  assert.ok(Array.isArray(FILTERABLE_TYPES));
  // All ten object types, Effect (ADR-0019), Token and Group included.
  const expected = ['overlay', 'text', 'drawing', 'measurement', 'light', 'effect', 'wall', 'door', 'token', 'group'];
  assert.deepEqual([...FILTERABLE_TYPES].sort(), [...expected].sort());
});

test('a Group row survives a filter when any child matches an active type', () => {
  const groupRow = (children) => ({ entry: { id: 'g', type: 'group', children }, stackIndex: 0 });
  const rows = [
    groupRow([{ id: 'c1', type: 'light' }, { id: 'c2', type: 'wall' }]),
    row('overlay'),
  ];
  // Filter to lights: the Group shows because it holds a light; the overlay hides.
  const lit = filterObjectListRows(rows, new Set(['light']));
  assert.deepEqual(lit.map((r) => r.entry.id), ['g']);
  // Filter to text: the Group holds none, so it hides too.
  const texts = filterObjectListRows(rows, new Set(['text']));
  assert.deepEqual(texts.map((r) => r.entry.id), []);
  // The Group's own 'group' toggle shows it whatever its children are.
  const groups = filterObjectListRows(rows, new Set(['group']));
  assert.deepEqual(groups.map((r) => r.entry.id), ['g']);
});

// --- filterObjectListRows: empty filter = show all ---------------------------

test('no active filters returns all rows unchanged', () => {
  const rows = [row('overlay'), row('text'), row('light'), fogRow()];
  const result = filterObjectListRows(rows, new Set());
  assert.deepEqual(result, rows);
});

test('null/undefined activeTypes is treated as empty (show all)', () => {
  const rows = [row('overlay'), row('drawing')];
  assert.deepEqual(filterObjectListRows(rows, null), rows);
  assert.deepEqual(filterObjectListRows(rows, undefined), rows);
});

// --- single type active -------------------------------------------------------

test('one active type retains only rows of that type', () => {
  const ov = row('overlay', 'o1');
  const tx = row('text', 't1');
  const li = row('light', 'l1');
  const fog = fogRow();
  const rows = [ov, tx, li, fog];
  const result = filterObjectListRows(rows, new Set(['text']));
  assert.deepEqual(result, [tx, fog]);
});

test('Fog row always passes through regardless of active filter', () => {
  const rows = [row('overlay'), fogRow()];
  const result = filterObjectListRows(rows, new Set(['light']));
  // overlay filtered out; fog survives
  assert.deepEqual(result, [fogRow()]);
});

// --- union of types ----------------------------------------------------------

test('two active types shows the union of matching rows', () => {
  const ov = row('overlay', 'o1');
  const tx = row('text', 't1');
  const li = row('light', 'l1');
  const wa = row('wall', 'w1');
  const rows = [ov, tx, li, wa];
  const result = filterObjectListRows(rows, new Set(['overlay', 'wall']));
  assert.deepEqual(result, [ov, wa]);
});

// --- all types active --------------------------------------------------------

test('all types active returns every non-fog row (same as empty filter)', () => {
  const rows = [row('overlay'), row('text'), row('drawing'), row('measurement'),
                row('light'), row('wall'), row('door'), fogRow()];
  const allActive = new Set(FILTERABLE_TYPES);
  const result = filterObjectListRows(rows, allActive);
  assert.deepEqual(result, rows);
});

// --- order preserved ---------------------------------------------------------

test('result preserves the original row order', () => {
  const r1 = row('overlay', 'o1');
  const r2 = row('overlay', 'o2');
  const r3 = row('overlay', 'o3');
  const rows = [r3, r1, r2];
  const result = filterObjectListRows(rows, new Set(['overlay']));
  assert.deepEqual(result, [r3, r1, r2]);
});

// --- empty scene -------------------------------------------------------------

test('empty rows array returns empty array', () => {
  assert.deepEqual(filterObjectListRows([], new Set(['overlay'])), []);
});

// --- unknown type (future-proofing seam for Groups) --------------------------

test('unknown type is hidden when any filter is active', () => {
  // A 'group' row before ticket 05 implements it: treat unknown types as
  // non-matching when a filter is active, never silently show them.
  const gr = { entry: { id: 'g1', type: 'group' }, stackIndex: 0 };
  const ov = row('overlay', 'o1');
  const rows = [gr, ov];
  const result = filterObjectListRows(rows, new Set(['overlay']));
  assert.deepEqual(result, [ov]);
});
