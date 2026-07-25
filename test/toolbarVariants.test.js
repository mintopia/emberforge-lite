// Seam A — the pure toolbar variant-dropdown core (public/toolbarVariants.js).
//
// A "variant family" groups several tool variants under one toolbar button: the
// button shows the family's current (last-picked) variant and activates it; a
// caret opens a dropdown revealing the full set to switch between. Measurement
// (ruler/cone/circle/square) is the first adopter (issue #97); Effect Regions
// reuse the same control for their shapes and kinds (ADR-0020, dependent issues).
//
// app.js is the browser entry module and can't be imported under node (see
// app-load.test.js), so the grouping and the menu keyboard-navigation logic live
// here as DOM-free functions and are exercised directly.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toolbarItems, variantMenuKey } from '../public/toolbarVariants.js';

// A slice of the real TOOLS list: two singletons around a three-tool family.
const TOOLS = [
  { id: 'select', group: 'select' },
  { id: 'ruler', group: 'measure' },
  { id: 'cone', group: 'measure' },
  { id: 'circle', group: 'measure' },
  { id: 'ping', group: 'ping' },
];

// --- toolbarItems: collapsing a family into one item -------------------------

test('a non-family group stays one item per tool', () => {
  const items = toolbarItems(TOOLS, [], {});
  assert.equal(items.length, TOOLS.length);
  assert.ok(items.every((it) => it.kind === 'tool'));
  assert.deepEqual(
    items.map((it) => it.tool.id),
    ['select', 'ruler', 'cone', 'circle', 'ping'],
  );
});

test('a family group collapses to a single family item at its first position', () => {
  const items = toolbarItems(TOOLS, ['measure'], { measure: 'cone' });
  // select | (measure family) | ping
  assert.deepEqual(
    items.map((it) => it.kind),
    ['tool', 'family', 'tool'],
  );
  const family = items[1];
  assert.equal(family.group, 'measure');
  assert.deepEqual(
    family.variants.map((v) => v.id),
    ['ruler', 'cone', 'circle'],
  );
});

test('the family item carries the current variant from currentByGroup', () => {
  const items = toolbarItems(TOOLS, ['measure'], { measure: 'circle' });
  assert.equal(items[1].current.id, 'circle');
});

test('an unknown/absent current falls back to the first variant', () => {
  assert.equal(toolbarItems(TOOLS, ['measure'], {}).at(1).current.id, 'ruler');
  assert.equal(toolbarItems(TOOLS, ['measure'], { measure: 'ghost' }).at(1).current.id, 'ruler');
});

test('every item carries its group so callers can still compute separators', () => {
  const items = toolbarItems(TOOLS, ['measure'], { measure: 'ruler' });
  assert.deepEqual(
    items.map((it) => it.group),
    ['select', 'measure', 'ping'],
  );
});

test('order is preserved and family tools are not re-emitted as singletons', () => {
  const items = toolbarItems(TOOLS, ['measure'], { measure: 'ruler' });
  // No standalone 'tool' item should carry a measure-group tool.
  const strays = items.filter((it) => it.kind === 'tool' && it.tool.group === 'measure');
  assert.equal(strays.length, 0);
});

// --- variantMenuKey: dropdown keyboard navigation ----------------------------

test('Down/Up move focus and wrap around the ends', () => {
  assert.deepEqual(variantMenuKey('ArrowDown', 0, 4), { index: 1, action: 'move' });
  assert.deepEqual(variantMenuKey('ArrowDown', 3, 4), { index: 0, action: 'move' }); // wrap to top
  assert.deepEqual(variantMenuKey('ArrowUp', 1, 4), { index: 0, action: 'move' });
  assert.deepEqual(variantMenuKey('ArrowUp', 0, 4), { index: 3, action: 'move' }); // wrap to bottom
});

test('Home and End jump to the ends', () => {
  assert.deepEqual(variantMenuKey('Home', 2, 4), { index: 0, action: 'move' });
  assert.deepEqual(variantMenuKey('End', 1, 4), { index: 3, action: 'move' });
});

test('Enter and Space select the focused variant', () => {
  assert.deepEqual(variantMenuKey('Enter', 2, 4), { index: 2, action: 'select' });
  assert.deepEqual(variantMenuKey(' ', 1, 4), { index: 1, action: 'select' });
});

test('Escape and Tab close the menu without changing the index', () => {
  assert.deepEqual(variantMenuKey('Escape', 2, 4), { index: 2, action: 'close' });
  assert.deepEqual(variantMenuKey('Tab', 2, 4), { index: 2, action: 'close' });
});

test('an unrelated key is a no-op', () => {
  assert.deepEqual(variantMenuKey('a', 2, 4), { index: 2, action: null });
});

test('navigation is safe on a degenerate (empty) menu', () => {
  assert.deepEqual(variantMenuKey('ArrowDown', 0, 0), { index: 0, action: 'move' });
});
