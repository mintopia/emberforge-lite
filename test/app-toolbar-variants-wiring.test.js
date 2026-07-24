// Regression guard for the toolbar variant-dropdown wiring (issue #97, ADR-0020).
//
// The grouping and keyboard-navigation logic is exercised directly in
// toolbarVariants.test.js (the pure Seam-A core). app.js is the browser entry
// module and can't be imported under node (see app-load.test.js), so — the
// app-*-wiring idiom — these static checks assert that app.js actually wires that
// core to the DOM: the family renders as one dropdown button, its menu carries
// the accessibility contract, and the keyboard/dismissal paths are present. They
// go red on exactly the class of regression that unhooks the dropdown.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');

test('app.js imports the pure variant-dropdown core', () => {
  assert.match(
    src,
    /import\s*\{\s*toolbarItems\s*,\s*variantMenuKey\s*\}\s*from\s*'\.\/toolbarVariants\.js'/,
    'toolbarItems and variantMenuKey must come from the pure module',
  );
});

test('Measurement is declared a variant family', () => {
  const m = /const TOOL_FAMILIES = \{([\s\S]*?)\};/.exec(src);
  assert.ok(m, 'TOOL_FAMILIES map must exist');
  assert.match(m[1], /measure\s*:/, 'the measure group must be a family (the first adopter)');
});

test('the toolbar builds its items through toolbarItems (families collapse)', () => {
  const body = src.slice(src.indexOf('function toolbar()'));
  assert.match(
    body.slice(0, 400),
    /toolbarItems\(\s*tools\s*,\s*Object\.keys\(TOOL_FAMILIES\)/,
    'toolbar() must collapse family groups via toolbarItems',
  );
});

test('the family button exposes the menu-disclosure a11y contract', () => {
  const body = src.slice(src.indexOf('function familyButton('));
  const head = body.slice(0, 1600);
  assert.match(head, /aria-haspopup="menu"/, 'the caret opens a menu');
  assert.match(head, /aria-expanded="\$\{open\}"/, 'the caret reflects open state');
  assert.match(head, /role="menu"/, 'the dropdown is a menu');
  assert.match(head, /role="menuitemradio"/, 'each variant is a radio menu item');
  assert.match(head, /aria-checked="\$\{v\.id === current\.id\}"/, 'the current variant is checked');
});

test('selecting a dropdown item activates that variant (the named interaction)', () => {
  // The criterion "selecting one activates that variant and updates the button":
  // each menu item carries the variant's id as data-tool-tab, so a pick flows
  // through the shared tool-activation path...
  const fam = src.slice(src.indexOf('function familyButton('));
  assert.match(
    fam.slice(0, 1600),
    /role="menuitemradio"[\s\S]*?data-tool-tab="\$\{v\.id\}"/,
    'a menu item must carry its variant id so a pick activates it',
  );
  // ...and the click handler activates the in-menu variant outright, rather than
  // applying the main button's click-active-to-put-away toggle.
  const click = src.slice(src.indexOf("toolbarEl.addEventListener('click'"));
  assert.match(
    click.slice(0, 1600),
    /setActiveTool\(\s*inMenu\s*\?\s*id\s*:/,
    'a dropdown pick must activate that variant (not toggle back to Select)',
  );
});

test('the dropdown keyboard handler routes through variantMenuKey', () => {
  assert.match(
    src,
    /toolbarEl\.addEventListener\(\s*'keydown'[\s\S]*?variantMenuKey\(/,
    'a toolbar keydown handler must drive navigation through the pure reducer',
  );
});

test('Escape closing the dropdown does not also drop the map selection', () => {
  // The dropdown Esc is captured-style like the swatch popover: it stops
  // propagation so the same Esc cannot also clear the on-map selection.
  const handler = src.slice(src.indexOf("toolbarEl.addEventListener('keydown'"));
  const block = handler.slice(0, 1600);
  assert.match(block, /e\.stopPropagation\(\)/, 'Escape must stop propagation');
});

test('an outside click dismisses an open dropdown', () => {
  // The document-level handler bails when the click lands inside a .tool-family
  // (the caret/item paths handle themselves) and otherwise closes the menu.
  assert.match(
    src,
    /if \(e\.target\.closest\('\.tool-family'\)\) return;\s*closeToolMenu\(\)/,
    'a document-level click outside the family must close an open variant dropdown',
  );
});

test('any tool switch closes an open dropdown', () => {
  const setActive = src.slice(src.indexOf('function setActiveTool('));
  assert.match(
    setActive.slice(0, 900),
    /openToolMenu\s*=\s*null/,
    'setActiveTool must close the dropdown so it never lingers behind a tool switch',
  );
});

test('the measure hotkeys are still first-class (behaviour unchanged aside from selection)', () => {
  // The dropdown is additive: M/C/O/Q must still pick a shape directly.
  for (const [key, id] of [
    ['M', 'ruler'],
    ['C', 'cone'],
    ['O', 'circle'],
    ['Q', 'square'],
  ]) {
    assert.match(
      src,
      new RegExp(`id: '${id}', label: '[^']+', key: '${key}'`),
      `${id} keeps its ${key} hotkey`,
    );
  }
});
