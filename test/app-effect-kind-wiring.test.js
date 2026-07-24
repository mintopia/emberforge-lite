// Regression guard for the Effect kind picker wiring (issue #102, ADR-0019).
//
// The embers/mist/glow kinds and the effectField dispatcher are exercised
// directly in effect.test.js (the pure Seam-A core). app.js and effect-canvas.js
// are browser entry/glue modules that can't run under node (see app-load.test.js),
// so — the app-*-wiring idiom — these static checks assert the pieces that hook
// the kind to the DOM: the inspector grows a kind <select> over the published
// kinds, a pick routes through applyEffectSetting (adopting the signature colour)
// and re-renders, and the renderer paints every animated kind through the shared
// effectField dispatch. They go red on exactly the class of regression that
// unhooks the kind picker.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const app = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');
const canvas = readFileSync(fileURLToPath(new URL('../public/effect-canvas.js', import.meta.url)), 'utf8');

test('app.js pulls the published kinds, labels and colour helper from the core', () => {
  assert.match(app, /EFFECT_KINDS/, 'the published kind set');
  assert.match(app, /EFFECT_KIND_LABELS/, 'the kind labels');
  assert.match(app, /effectColorForKind/, 'the signature-colour helper');
});

test('the Effect inspector renders a kind <select> over the published kinds', () => {
  const fn = app.slice(app.indexOf('function effectFormatFields('));
  const body = fn.slice(0, 1400);
  assert.match(body, /EFFECT_KINDS\.map\(/, 'one option per published kind');
  assert.match(body, /EFFECT_KIND_LABELS\[k\]/, 'each option shows its human label');
  assert.match(body, /e\.kind === k \? ' selected' : ''/, 'the current kind is selected');
  assert.match(body, /<select[^>]*data-effect-kind/, 'a kind select the change handler reads');
});

test('picking a kind persists, adopts the signature colour, and re-renders', () => {
  const handler = app.slice(app.indexOf("const ekind = e.target.closest('[data-effect-kind]')"));
  const body = handler.slice(0, 700);
  assert.match(body, /applyEffectSetting\(\{ kind, color: effectColorForKind\(cur\.color, cur\.kind, kind\)/, 'kind + adopted colour patch, keyed on the current kind');
  assert.match(body, /renderInspector\(\)/, 'the Density/Speed rows and swatch follow the kind');
});

test('the Density/Speed rows are gated on the kind animating (static glow hides them)', () => {
  const fn = app.slice(app.indexOf('function effectFormatFields('));
  const body = fn.slice(0, 1400);
  assert.match(body, /effectAnimates\(e\)\s*\?[\s\S]*?effect-density[\s\S]*?effect-speed/, 'shimmer knobs only for an animated kind');
});

test('the renderer paints every animated kind through the effectField dispatch', () => {
  assert.match(canvas, /effectField,/, 'the canvas imports the kind dispatcher');
  assert.doesNotMatch(canvas, /\barcaneField\b/, 'no kind-specific field call survives in the glue');
  assert.match(canvas, /const field = effectAnimates\(e\) \? effectField\(\{ \.\.\.e, feather: 0 \}, t\)/, 'the edge-shape pass dispatches by kind');
  assert.match(canvas, /const field = effectField\(e, t\);/, 'the circle pass dispatches by kind');
});
