// Seam A — the pure Light core: the normalise gates for a placed Light's
// emission and the Scene's Ambient Light, the feet→pixels radius via the Grid
// scale, the emits-right-now rule (Off / Hidden / DM-only, ADR-0009), and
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
  lightAnimates,
  lightAtTime,
  LIGHT_ANIMATIONS,
  LIGHT_PRESETS,
  DEFAULT_LIGHT_COLOR,
  DEFAULT_LIGHT_RADIUS_FT,
  DEFAULT_LIGHT_FALLOFF,
} from '../public/light.js';
import { defaultGrid } from '../public/grid.js';
import { normalizeToken, lightEmitters } from '../public/token.js';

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

test('Off or Hidden emits nothing anywhere; DM-only never reaches the Viewer', () => {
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

test('a Token paints no stack pixels — like a Light, it never buckets', () => {
  // The chip is DM-View chrome (its own marker layer); its embedded light joins
  // the lighting buffer via lightEmitters, not the stack paint. So a Token must
  // fall out of every partition bucket, exactly as a Light does.
  const stack = [
    { id: 'o1', type: 'overlay' },
    { id: 'tk1', type: 'token', light: null },
    { id: 'tk2', type: 'token', light: { radius: 20, lit: true } },
    { id: 'fog', type: 'fog' },
    { id: 'o2', type: 'overlay' },
  ];
  const { lit, unlit, aboveFog } = partitionForLighting(stack);
  assert.ok(![...lit, ...unlit, ...aboveFog].some((o) => o.type === 'token'), 'no Token in any bucket');
  assert.deepEqual(lit.map((o) => o.id), ['o1']);
  assert.deepEqual(aboveFog.map((o) => o.id), ['o2']);
});

test('an emitting Token comes out of the emits path lighting BOTH views', () => {
  // The crux of ticket 01: a Token has no Shared axis, yet its torch must light
  // the Viewer like a Shared Light. lightEmitters folds it in as shared.
  const token = { ...normalizeToken({ id: 'tk1', x: 5, y: 6, light: { radius: 20, lit: true } }), type: 'token', visible: true };
  const [e] = lightEmitters([token]);
  assert.equal(lightEmits(e), true, 'DM View');
  assert.equal(lightEmits(e, { onViewer: true }), true, 'Viewer');
  // Off / None / Hidden emit nothing on either view.
  const off = { ...token, light: { ...token.light, lit: false } };
  assert.equal(lightEmitters([off]).some((x) => lightEmits(x)), false);
  const none = { ...token, light: null };
  assert.equal(lightEmitters([none]).length, 0);
  const hidden = { ...token, visible: false };
  assert.equal(lightEmitters([hidden]).some((x) => lightEmits(x, { onViewer: true })), false);
});

test('a stack with no Fog marker treats everything as below fog', () => {
  const { lit, unlit, aboveFog } = partitionForLighting([
    { id: 'o1', type: 'overlay' },
    { id: 'm1', type: 'measurement' },
  ]);
  assert.deepEqual([lit.length, unlit.length, aboveFog.length], [1, 1, 0]);
  assert.deepEqual(partitionForLighting(null), { lit: [], unlit: [], aboveFog: [] });
});

// --- animation evaluators (ticket 04) ---------------------------------------

test('a still light needs no clock; any movement does', () => {
  assert.equal(lightAnimates({}), false);
  assert.equal(lightAnimates({ flicker: true }), true);
  assert.equal(lightAnimates({ animation: 'pulse' }), true);
  assert.equal(lightAnimates({ animation: 'none', flicker: false }), false);
});

test('lightAtTime is deterministic and returns base values for a still light', () => {
  const still = { id: 'a', intensity: 0.8, radius: 30, color: '#ffaa00' };
  const f = lightAtTime(still, 12.34);
  assert.equal(f.intensity, 0.8);
  assert.equal(f.radius, 30);
  assert.equal(f.color, '#ffaa00');
  assert.equal(f.stops, null);
  assert.equal(f.wave, null);
  // Same light, same t → identical frame (both windows agree by construction).
  assert.deepEqual(lightAtTime(still, 12.34), f);
});

test('flicker dips intensity within bounds and decorrelates by id', () => {
  const base = { intensity: 1, radius: 20, flicker: true, speed: 0.5 };
  let differ = false;
  for (let t = 0; t < 3; t += 0.17) {
    const a = lightAtTime({ ...base, id: 'torch-a' }, t);
    const b = lightAtTime({ ...base, id: 'torch-b' }, t);
    assert.ok(a.intensity > 0.7 && a.intensity <= 1, `intensity in the fire band (${a.intensity})`);
    assert.ok(a.radius > 18 && a.radius <= 20, `radius breathes a touch (${a.radius})`);
    if (Math.abs(a.intensity - b.intensity) > 0.01) differ = true;
  }
  assert.ok(differ, 'two torches never flicker in unison');
});

test('pulse breathes intensity and radius; speed scales the clock', () => {
  const pulse = { id: 'p', intensity: 1, radius: 20, animation: 'pulse' };
  let lo = 2;
  let hi = -1;
  for (let t = 0; t < 12; t += 0.1) {
    const f = lightAtTime({ ...pulse, speed: 0.5 }, t);
    lo = Math.min(lo, f.intensity);
    hi = Math.max(hi, f.intensity);
  }
  assert.ok(lo >= 0.69 && lo <= 0.72, `swings down to ~0.7 (${lo})`);
  assert.ok(hi >= 0.98, `swings up to ~1 (${hi})`);
  // A faster speed moves further through its cycle in the same small step.
  const step = (speed) =>
    Math.abs(
      lightAtTime({ ...pulse, speed }, 0.25).intensity - lightAtTime({ ...pulse, speed }, 0).intensity,
    );
  assert.ok(step(1) > step(0), 'speed 1 outruns speed 0');
});

test('ripple overrides the stops: dense, ordered, within the envelope', () => {
  const f = lightAtTime({ id: 'r', intensity: 1, falloff: 0.5, animation: 'ripple' }, 1.5);
  assert.ok(Array.isArray(f.stops) && f.stops.length > 10);
  for (let i = 0; i < f.stops.length; i++) {
    const s = f.stops[i];
    assert.ok(s.at >= 0 && s.at <= 1 && s.alpha >= 0 && s.alpha <= 1);
    if (i > 0) assert.ok(s.at > f.stops[i - 1].at, 'stops ascend');
  }
  assert.equal(f.stops[f.stops.length - 1].alpha, 0, 'the rim still fades to nothing');
});

test('wave carries band parameters; colour-wave stays a valid hex around the base', () => {
  const w = lightAtTime({ id: 'w', animation: 'wave' }, 2);
  assert.ok(w.wave && w.wave.phase >= 0 && w.wave.phase < 1 && w.wave.depth > 0 && w.wave.depth < 1);
  const c = lightAtTime({ id: 'c', color: '#ff5b5b', animation: 'colour-wave' }, 2);
  assert.match(c.color, /^#[0-9a-f]{6}$/);
  // Grey has no hue to cycle — it must hold rather than wobble.
  assert.equal(lightAtTime({ id: 'g', color: '#888888', animation: 'colour-wave' }, 2).color, '#888888');
});

// --- presets & full-wheel colour-wave (polish pass) --------------------------

test('every preset is a complete emission slice that survives the gate untouched', () => {
  assert.ok(LIGHT_PRESETS.length >= 4);
  for (const p of LIGHT_PRESETS) {
    const l = normalizeLight(p);
    for (const k of ['color', 'intensity', 'radius', 'falloff', 'flicker', 'animation', 'speed']) {
      assert.equal(l[k], p[k], `${p.id}.${k} round-trips`);
    }
    assert.ok(p.label && p.id, 'chip needs an id and a label');
  }
});

test('colour-wave laps the whole hue wheel, not a wobble around the base', () => {
  const red = { id: 'cw', color: '#ff0000', animation: 'colour-wave', speed: 0.5 };
  let greenish = false;
  let blueish = false;
  for (let t = 0; t < 9; t += 0.4) {
    const { r, g, b } = hexToRgb(lightAtTime(red, t).color);
    if (g > r && g > b) greenish = true;
    if (b > r && b > g) blueish = true;
  }
  assert.ok(greenish && blueish, 'a red light passes through green and blue in one lap');
});
