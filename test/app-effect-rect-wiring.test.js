// Regression guard for the rect Effect Region wiring (issue #101, ADR-0019).
//
// The rect geometry and feathered clip are exercised directly in effect.test.js
// (the pure Seam-A core), and the store round-trip in store.test.js. app.js and
// effect-canvas.js are browser entry/glue modules that can't run under node (see
// app-load.test.js), so — the app-*-wiring idiom — these static checks assert the
// pieces that hook the pure core to the DOM: the Effect tool gains a rect variant,
// the rect places by bounding-box drag, resizes and rotates through the Overlay
// paths (scaleOverlay + rotateAboutDeg / normalizeRotation), and the renderer
// paints it through the feathered rect mask. They go red on exactly the class of
// regression that unhooks the rect shape.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const app = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');
const canvas = readFileSync(fileURLToPath(new URL('../public/effect-canvas.js', import.meta.url)), 'utf8');

test('Effect gains a rect variant in the dropdown family', () => {
  const m = /const TOOL_FAMILIES = \{([\s\S]*?)\};/.exec(app);
  assert.ok(m, 'TOOL_FAMILIES map must exist');
  assert.match(m[1], /effect\s*:/, 'the effect group is a variant family (ADR-0020)');
  assert.match(app, /id: 'effect-rect', label: 'Rectangle'[^}]*group: 'effect'/, 'the rect variant');
  assert.match(app, /const isEffectRectTool = \(\) => activeTool === 'effect-rect'/, 'the rect-tool predicate');
});

test('the rect places by bounding-box drag and commits a rect-shaped Effect', () => {
  // The placement handler branches to rect mode and builds a corner-to-corner box.
  assert.match(app, /mode: isEffectRectTool\(\) \? 'rect' : 'circle'/, 'the placement gesture picks a mode');
  assert.match(app, /type: 'rect', x: Math\.min\(d\.centre\.x, p\.x\)/, 'a bounding box from the pressed corner');
  assert.match(app, /effectAddObject\(d\.shape\)/, 'commits the drawn rect (born Shared)');
});

test('both Effect placement paths still share one object/add payload builder', () => {
  assert.match(app, /function effectAddObject\(shape\)/, 'a single payload builder');
  assert.match(app, /effectAddObject\(\{ type: 'circle'/, 'the circle placement uses it');
});

test('the rect free-stretches by default and aspect-locks on the constrain modifier', () => {
  const fn = app.slice(app.indexOf('function onEffectDrag('));
  const body = fn.slice(0, 2600);
  assert.match(body, /d\.mode === 'scale'/, 'a resize mode');
  assert.match(body, /rotateAboutDeg\(\{ x: dx, y: dy \}, \{ x: 0, y: 0 \}, -d\.startRect\.rotation\)/, 'un-rotates the drag');
  assert.match(body, /resizeEffectRect\(d\.startRect, d\.handle, local\.x, local\.y\)/, 'free-stretches by default');
  assert.match(body, /shouldSnap\(e\)\s*\?\s*scaleOverlay\(d\.startRect, d\.handle, local\.x, local\.y\)/, 'Shift reuses the Overlay aspect-locked scale (ADR-0019)');
});

test('the rect rotates about its centre, writing shape.rotation through the gate', () => {
  const fn = app.slice(app.indexOf('function onEffectDrag('));
  const body = fn.slice(0, 2600);
  assert.match(body, /d\.mode === 'rotate'/, 'a rotate mode');
  assert.match(body, /snapAngleDeg\(d\.startRotation \+ delta\) : normalizeRotation\(d\.startRotation \+ delta\)/, 'Shift snaps to 45°');
  assert.match(body, /d\.patch = \{ shape: \{ rotation \} \}/, 'the spin persists under shape.rotation');
});

test('a rect selection shows Overlay resize handles and a rotate grip', () => {
  const fn = app.slice(app.indexOf('function effectChromeLayer('));
  const body = fn.slice(0, 2600);
  assert.match(body, /data-effect-handle=/, 'the eight resize handles');
  assert.match(body, /data-effect-rotate/, 'the rotate grip');
  assert.match(body, /transform:rotate\(\$\{s\.rotation\}deg\)/, 'a CSS-rotated frame, the Overlay idiom');
});

test('an in-progress placement stands aside from a rect handle/rotate press', () => {
  assert.match(
    app,
    /\[data-effect-hit\], \[data-effect-grip\], \[data-effect-handle\], \[data-effect-rotate\]/,
    'placing must defer to an existing region\'s handles',
  );
});

test('the renderer paints a rect through the feathered clip mask', () => {
  assert.match(canvas, /e\.shape\.type === 'rect'/, 'paintEffect branches on the rect shape');
  const fn = canvas.slice(canvas.indexOf('function paintRect('));
  const body = fn.slice(0, 400);
  assert.match(body, /rectMask\(/, 'through a per-shape feathered rect mask');
  assert.match(body, /paintFeatheredRegion\(/, 'via the shared edge-shape region pass');
  // The rect mask rides the shared corner-based feathered mask core.
  assert.match(canvas, /function rectMask\(/, 'a rect mask builder');
  assert.match(canvas, /effectRectCorners\(s\), effectRectFeatherPx\(e\)/, 'built from the rect corners + its own feather band');
});
