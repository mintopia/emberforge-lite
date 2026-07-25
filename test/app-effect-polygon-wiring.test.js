// Regression guard for the polygon Effect Region wiring (issue #100, ADR-0019).
//
// The polygon geometry and feathered clip are exercised directly in
// effect.test.js (the pure Seam-A core), and the store round-trip in
// store.test.js. app.js and effect-canvas.js are browser entry/glue modules that
// can't run under node (see app-load.test.js), so — the app-*-wiring idiom —
// these static checks assert the pieces that hook the pure core to the DOM: the
// Effect tool is a shape family with a polygon variant, the trace reuses the
// Wall-tool Backspace/Enter/Escape idioms, and the renderer paints the polygon
// through the feathered mask. They go red on exactly the class of regression that
// unhooks the polygon shape.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const app = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');
const canvas = readFileSync(fileURLToPath(new URL('../public/effect-canvas.js', import.meta.url)), 'utf8');

test('app.js imports the polygon helpers from the pure Effect core', () => {
  assert.match(
    app,
    /import\s*\{[^}]*\beffectBounds\b[^}]*\btranslateEffectShape\b[^}]*\bPOLYGON_MIN_POINTS\b[^}]*\}\s*from\s*'\.\/effect\.js'/,
    'effectBounds, translateEffectShape and POLYGON_MIN_POINTS must come from effect.js',
  );
});

test('Effect is declared a variant family with a circle and a polygon shape', () => {
  const m = /const TOOL_FAMILIES = \{([\s\S]*?)\};/.exec(app);
  assert.ok(m, 'TOOL_FAMILIES map must exist');
  assert.match(m[1], /effect\s*:/, 'the effect group must be a variant family (ADR-0020)');
  assert.match(app, /id: 'effect', label: '[^']+', key: 'F'[^}]*group: 'effect'/, 'the circle variant');
  assert.match(app, /id: 'effect-poly', label: 'Polygon'[^}]*group: 'effect'/, 'the polygon variant');
});

test("familyCurrent tracks the Effect shape variant (button and drawn shape can't disagree)", () => {
  assert.match(app, /familyCurrent = \(\) => \(\{[^}]*effect:\s*effectShapeTool/, 'the family reads effectShapeTool');
  const setActive = app.slice(app.indexOf('function setActiveTool('));
  assert.match(setActive.slice(0, 1400), /if \(isEffectTool\(\)\) effectShapeTool = tool/, 'mirrored on tool switch');
});

test('the polygon trace reuses the Wall Backspace idiom (traceRemoveLast)', () => {
  const handler = app.slice(app.indexOf('if (!effectTrace || !isEffectPolygonTool()) return;'));
  const block = handler.slice(0, 1200);
  assert.match(block, /e\.key === 'Backspace'/, 'Backspace undoes the last corner');
  assert.match(block, /traceRemoveLast\(effectTrace\.points/, 'via the shared trace helper');
  assert.match(block, /e\.key === 'Enter'[\s\S]*?finishEffectTrace\(\)/, 'Enter finishes the region');
  assert.match(block, /e\.key === 'Escape'[\s\S]*?effectTrace = null/, 'Escape cancels the trace');
});

test('finishing a trace commits a polygon-shaped Effect (born Shared)', () => {
  const fn = app.slice(app.indexOf('function finishEffectTrace('));
  const body = fn.slice(0, 900);
  assert.match(body, /d\.points\.length < POLYGON_MIN_POINTS/, 'a trace below the floor cancels');
  assert.match(body, /type: 'object\/add'/, 'commits as a persisted Object');
  assert.match(body, /effectAddObject\(\{ type: 'polygon', points: d\.points \}\)/, 'with the traced polygon geometry');
});

test('both Effect placement paths share one object/add payload builder (no clump duplicated)', () => {
  // The look-knob clump (kind/colour/feather/density/speed) lives in one helper;
  // the circle press-drag and the polygon trace differ only in the shape they pass.
  assert.match(app, /function effectAddObject\(shape\)/, 'a single payload builder');
  assert.match(app, /effectAddObject\(\{ type: 'circle'/, 'the circle placement uses it');
  assert.match(app, /effectAddObject\(\{ type: 'polygon'/, 'the polygon trace uses it');
});

test('an in-progress polygon trace stands aside from the Escape-clears-tool path', () => {
  // The one-press-one-effect rule: Escape mid-trace cancels the trace, it must
  // not also put the tool away (the wallDraw/doorDraw guard, widened to it).
  assert.match(
    app,
    /!wallDraw && !doorDraw && !effectTrace && !openToolMenu/,
    'the tool-clear Escape must defer to a live polygon trace',
  );
});

test('the renderer paints a polygon through the feathered clip mask (both surfaces)', () => {
  assert.match(canvas, /e\.shape\.type === 'polygon'/, 'paintEffect branches on the polygon shape');
  const fn = canvas.slice(canvas.indexOf('function paintPolygon('));
  const body = fn.slice(0, 400);
  assert.match(body, /polygonMask\(/, 'through a per-shape feathered mask');
  assert.match(body, /paintFeatheredRegion\(/, 'via the shared edge-shape region pass');
  // The shared region pass owns the destination-in feather clip both edge shapes use.
  const shared = canvas.slice(canvas.indexOf('function paintFeatheredRegion('));
  assert.match(shared.slice(0, 2000), /globalCompositeOperation = 'destination-in'/, 'the feathered mask clips the paint');
});
