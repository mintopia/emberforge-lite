// Seam A — the pure Light core: the normalise gates for a placed Light's
// emission and the Scene's Ambient Light, the feet→pixels radius via the Grid
// scale, the emits-right-now rule (Doused / Hidden / DM-only, ADR-0009), and
// the gradient stops both windows paint a light with.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeLight,
  normalizeLighting,
  defaultLighting,
  lightRadiusPixels,
  lightEmits,
  lightGradientStops,
  hexToRgb,
  lightingIdle,
  partitionForLighting,
  LIGHT_ANIMATIONS,
  DEFAULT_LIGHT_COLOR,
  DEFAULT_LIGHT_RADIUS_FT,
  DEFAULT_LIGHT_FALLOFF,
} from '../public/light.js';
import { defaultGrid } from '../public/grid.js';

// --- normalizeLight ----------------------------------------------------------

test('junk input coerces to a sane default Light', () => {
  const l = normalizeLight(null);
  assert.equal(l.x, 0);
  assert.equal(l.y, 0);
  assert.equal(l.color, DEFAULT_LIGHT_COLOR);
  assert.equal(l.intensity, 1);
  assert.equal(l.radius, DEFAULT_LIGHT_RADIUS_FT);
  assert.equal(l.falloff, DEFAULT_LIGHT_FALLOFF);
  assert.equal(l.lit, true); // born Lit
  assert.equal(l.flicker, false);
  assert.equal(l.animation, 'none');
  assert.equal(l.speed, 0.5);
});

test('the gate clamps and falls back field by field', () => {
  const l = normalizeLight({
    x: 'x', // junk → 0
    y: 40,
    color: 'red', // not a 6-digit hex → default
    intensity: 7, // clamps into 0..1
    radius: 0, // below the 1 ft minimum
    falloff: -2, // clamps into 0..1
    lit: 'yes', // non-boolean → default (Lit)
    flicker: 1, // non-boolean → off
    animation: 'strobe', // unknown → none
    speed: 2, // clamps into 0..1
  });
  assert.equal(l.x, 0);
  assert.equal(l.y, 40);
  assert.equal(l.color, DEFAULT_LIGHT_COLOR);
  assert.equal(l.intensity, 1);
  assert.equal(l.radius, 1);
  assert.equal(l.falloff, 0);
  assert.equal(l.lit, true);
  assert.equal(l.flicker, false);
  assert.equal(l.animation, 'none');
  assert.equal(l.speed, 1);
});

test('uppercase hex lowers, every published animation passes the gate', () => {
  assert.equal(normalizeLight({ color: '#FFAA00' }).color, '#ffaa00');
  for (const a of LIGHT_ANIMATIONS) {
    assert.equal(normalizeLight({ animation: a }).animation, a);
  }
});

// --- normalizeLighting -------------------------------------------------------

test('a Scene with no lighting field reads as the fully-lit default', () => {
  // The lazy migration (ADR-0009): pre-lighting saves must render unchanged.
  assert.deepEqual(normalizeLighting(undefined), defaultLighting());
  assert.deepEqual(defaultLighting(), { level: 1, color: '#ffffff' });
});

test('Ambient Light clamps level and gates colour', () => {
  assert.deepEqual(normalizeLighting({ level: -1, color: '#334455' }), {
    level: 0,
    color: '#334455',
  });
  assert.deepEqual(normalizeLighting({ level: 0.4, color: 'night' }), {
    level: 0.4,
    color: '#ffffff',
  });
});

// --- lightRadiusPixels -------------------------------------------------------

test('radius reads through the Grid scale like a Measurement', () => {
  // The default grid is a 70 px cell spanning 5 ft → 14 px per foot.
  const grid = defaultGrid();
  assert.equal(lightRadiusPixels(grid, { radius: 20 }), 280);
  // Re-scaling the grid re-scales the light with the map.
  assert.equal(lightRadiusPixels({ ...grid, feetPerCell: 10 }, { radius: 20 }), 140);
});

// --- lightEmits --------------------------------------------------------------

test('Doused or Hidden emits nothing anywhere; DM-only never reaches the Viewer', () => {
  const on = { visible: true, shared: true, lit: true };
  assert.equal(lightEmits(on), true);
  assert.equal(lightEmits(on, { onViewer: true }), true);
  assert.equal(lightEmits({ ...on, lit: false }), false);
  assert.equal(lightEmits({ ...on, lit: false }, { onViewer: true }), false);
  assert.equal(lightEmits({ ...on, visible: false }), false);
  assert.equal(lightEmits({ ...on, visible: false }, { onViewer: true }), false);
  const dmOnly = { ...on, shared: false };
  assert.equal(lightEmits(dmOnly), true); // the DM still sees it
  assert.equal(lightEmits(dmOnly, { onViewer: true }), false);
  assert.equal(lightEmits(null), false);
});

// --- lightGradientStops ------------------------------------------------------

test('falloff shapes the plateau: soft default, hard edge at 0, centre-fade at 1', () => {
  assert.deepEqual(lightGradientStops({ intensity: 0.8, falloff: 0.5 }), [
    { at: 0, alpha: 0.8 },
    { at: 0.5, alpha: 0.8 },
    { at: 1, alpha: 0 },
  ]);
  // falloff 0: the plateau runs to the rim — a hard-edged disc.
  assert.deepEqual(lightGradientStops({ intensity: 1, falloff: 0 }), [
    { at: 0, alpha: 1 },
    { at: 1, alpha: 1 },
    { at: 1, alpha: 0 },
  ]);
  // falloff 1: no plateau, fading from the centre.
  assert.deepEqual(lightGradientStops({ intensity: 1, falloff: 1 }), [
    { at: 0, alpha: 1 },
    { at: 1, alpha: 0 },
  ]);
});

// --- hexToRgb ---------------------------------------------------------------

test('hexToRgb decodes through the gate; junk reads as white', () => {
  assert.deepEqual(hexToRgb('#336699'), { r: 51, g: 102, b: 153 });
  assert.deepEqual(hexToRgb('#FFAA00'), { r: 255, g: 170, b: 0 });
  assert.deepEqual(hexToRgb('red'), { r: 255, g: 255, b: 255 });
});

// --- lightingIdle -----------------------------------------------------------

test('full-white ambient is an identity — the buffer is skipped entirely', () => {
  assert.equal(lightingIdle(undefined), true, 'a pre-lighting Scene renders unchanged');
  assert.equal(lightingIdle({ level: 1, color: '#ffffff' }), true);
  assert.equal(lightingIdle({ level: 0.99, color: '#ffffff' }), false);
  assert.equal(lightingIdle({ level: 1, color: '#aaccff' }), false, 'a tinted Colour matters even at full Level');
});

// --- partitionForLighting ---------------------------------------------------

test('the stack splits into lit / unlit / above-fog per the exemption matrix', () => {
  const stack = [
    { id: 'o1', type: 'overlay' },
    { id: 't1', type: 'text', litBy: false },
    { id: 't2', type: 'text', litBy: true },
    { id: 'm1', type: 'measurement' },
    { id: 'l1', type: 'light' },
    { id: 'd1', type: 'drawing', litBy: true },
    { id: 'fog', type: 'fog' },
    { id: 'o2', type: 'overlay' },
    { id: 'm2', type: 'measurement' },
  ];
  const { lit, unlit, aboveFog } = partitionForLighting(stack);
  assert.deepEqual(lit.map((o) => o.id), ['o1', 't2', 'd1'], 'map content + opted-in Text/Drawing darken');
  assert.deepEqual(unlit.map((o) => o.id), ['t1', 'm1'], 'signals render over the lighting canvas');
  assert.deepEqual(aboveFog.map((o) => o.id), ['o2', 'm2'], 'floaters over fog escape darkening');
  assert.ok(![...lit, ...unlit, ...aboveFog].some((o) => o.type === 'light'), 'a Light paints no stack pixels');
});

test('a stack with no Fog marker treats everything as below fog', () => {
  const { lit, unlit, aboveFog } = partitionForLighting([
    { id: 'o1', type: 'overlay' },
    { id: 'm1', type: 'measurement' },
  ]);
  assert.deepEqual([lit.length, unlit.length, aboveFog.length], [1, 1, 0]);
  assert.deepEqual(partitionForLighting(null), { lit: [], unlit: [], aboveFog: [] });
});
