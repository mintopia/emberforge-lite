// Seam A — the pure Token core: the normalise gate for a party marker
// (shared-stripping like Wall/Door, a 1–2 char label defaulting "P", a hex
// colour distinct from the Light marker, a non-negative darkvision distance,
// and an embedded light that is None by default or the exact Light field slice
// normalised by reusing normalizeLight), the vision presets 02 will offer, the
// chip markup the DM View draws (never the Viewer), and the emitter projection
// that lets a Token's torch light BOTH views though the Token has no Shared axis.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeToken,
  tokenSvg,
  lightEmitters,
  TOKEN_VISION_PRESETS,
  DEFAULT_TOKEN_COLOR,
  DEFAULT_TOKEN_LABEL,
} from '../public/token.js';
import { normalizeLight, lightEmits, LIGHT_PRESETS, DEFAULT_LIGHT_COLOR } from '../public/light.js';

// --- normalizeToken ----------------------------------------------------------

test('junk input coerces to a sane default Token', () => {
  const t = normalizeToken(null);
  assert.equal(t.x, 0);
  assert.equal(t.y, 0);
  assert.equal(t.label, DEFAULT_TOKEN_LABEL);
  assert.equal(t.label, 'P');
  assert.equal(t.color, DEFAULT_TOKEN_COLOR);
  assert.equal(t.light, null, 'a new Token emits nothing — None');
  assert.deepEqual(t.vision, { darkvision: 0 });
});

test('the default Token colour is distinct from the Light marker colour', () => {
  assert.notEqual(DEFAULT_TOKEN_COLOR, DEFAULT_LIGHT_COLOR);
  assert.match(DEFAULT_TOKEN_COLOR, /^#[0-9a-f]{6}$/);
});

test('the gate clamps and falls back field by field', () => {
  const t = normalizeToken({
    x: 'x', // junk → 0
    y: 40,
    label: 'PARTY', // over two chars → clamped to two
    color: 'blue', // not a 6-digit hex → default
    vision: { darkvision: -30 }, // negative feet → 0
  });
  assert.equal(t.x, 0);
  assert.equal(t.y, 40);
  assert.equal(t.label, 'PA');
  assert.equal(t.color, DEFAULT_TOKEN_COLOR);
  assert.deepEqual(t.vision, { darkvision: 0 });
});

test('label trims, keeps at most two chars, and empties to the default', () => {
  assert.equal(normalizeToken({ label: 'A' }).label, 'A');
  assert.equal(normalizeToken({ label: 'AB' }).label, 'AB');
  assert.equal(normalizeToken({ label: 'ABC' }).label, 'AB');
  assert.equal(normalizeToken({ label: '  ' }).label, DEFAULT_TOKEN_LABEL, 'whitespace clears to default');
  assert.equal(normalizeToken({ label: '' }).label, DEFAULT_TOKEN_LABEL);
  assert.equal(normalizeToken({ label: 42 }).label, DEFAULT_TOKEN_LABEL, 'a non-string is nothing');
});

test('colour lowercases through the gate; junk reads as the default', () => {
  assert.equal(normalizeToken({ color: '#4AA3FF' }).color, '#4aa3ff');
  assert.equal(normalizeToken({ color: 'red' }).color, DEFAULT_TOKEN_COLOR);
});

test('darkvision is a non-negative distance in feet, default 0', () => {
  assert.deepEqual(normalizeToken({ vision: { darkvision: 60 } }).vision, { darkvision: 60 });
  assert.deepEqual(normalizeToken({ vision: { darkvision: 'far' } }).vision, { darkvision: 0 });
  assert.deepEqual(normalizeToken({ vision: null }).vision, { darkvision: 0 });
  assert.deepEqual(normalizeToken({}).vision, { darkvision: 0 });
});

test('a stray Shared axis is stripped like a Wall/Door — the core owns no axes', () => {
  // objects.js owns visible/locked; the Token, like Wall/Door, never carries
  // shared. The core strips it wherever it lands so nothing downstream reads it.
  const t = normalizeToken({ shared: true, label: 'A' });
  assert.equal('shared' in t, false);
});

test('id passes through untouched', () => {
  assert.equal(normalizeToken({ id: 'tk1' }).id, 'tk1');
});

// --- embedded light ----------------------------------------------------------

test('light: null is None — the default — and only an object becomes a light', () => {
  assert.equal(normalizeToken({}).light, null);
  assert.equal(normalizeToken({ light: null }).light, null);
  assert.equal(normalizeToken({ light: 'torch' }).light, null, 'junk is None, never a phantom light');
  assert.equal(normalizeToken({ light: 42 }).light, null);
});

test('an embedded light is the exact Light field slice, normalized by normalizeLight', () => {
  const torch = LIGHT_PRESETS.find((p) => p.id === 'torch');
  const t = normalizeToken({ light: torch });
  // The slice a Light carries, minus x/y (the Token owns position) and id.
  assert.deepEqual(Object.keys(t.light).sort(), [
    'animation',
    'color',
    'falloff',
    'flicker',
    'intensity',
    'lit',
    'radius',
    'speed',
  ]);
  const ref = normalizeLight(torch);
  for (const k of ['color', 'intensity', 'radius', 'falloff', 'lit', 'flicker', 'animation', 'speed']) {
    assert.equal(t.light[k], ref[k], `${k} matches normalizeLight`);
  }
});

test('the embedded light reuses normalizeLight field logic, never a diverging copy', () => {
  const t = normalizeToken({
    light: { color: 'red', intensity: 7, radius: 0, falloff: -2, lit: 'yes', animation: 'strobe', speed: 2 },
  });
  assert.equal(t.light.color, DEFAULT_LIGHT_COLOR); // junk hex → default
  assert.equal(t.light.intensity, 1); // clamps into 0..1
  assert.equal(t.light.radius, 1); // below the 1 ft floor
  assert.equal(t.light.falloff, 0);
  assert.equal(t.light.lit, true); // non-boolean → default (Lit)
  assert.equal(t.light.animation, 'none');
  assert.equal(t.light.speed, 1);
});

test('an embedded light carries no x/y — position is the Token itself', () => {
  const t = normalizeToken({ x: 100, y: 200, light: { radius: 20, x: 5, y: 6 } });
  assert.equal('x' in t.light, false);
  assert.equal('y' in t.light, false);
  assert.equal(t.x, 100);
  assert.equal(t.y, 200);
});

// --- vision presets (data for ticket 02) -------------------------------------

test('vision presets are the four rulebook options, darkvision in feet', () => {
  assert.deepEqual(
    TOKEN_VISION_PRESETS.map((p) => p.darkvision),
    [0, 60, 120, 120],
  );
  for (const p of TOKEN_VISION_PRESETS) {
    assert.ok(p.id && p.label, 'a preset chip needs an id and a label');
    assert.ok(Number.isFinite(p.darkvision) && p.darkvision >= 0);
  }
  const labels = TOKEN_VISION_PRESETS.map((p) => p.label);
  assert.ok(labels.some((l) => /devil/i.test(l)), "Devil's Sight is one of them (120 ft, ADR-0013)");
});

// --- lightEmitters (both views, though the Token has no Shared axis) ----------

test('a Light passes through the emitter projection unchanged', () => {
  const light = { id: 'l1', type: 'light', x: 10, y: 20, visible: true, shared: true, lit: true, radius: 20 };
  const emitters = lightEmitters([light]);
  assert.equal(emitters.length, 1);
  assert.equal(emitters[0], light, 'a real Light is passed through by reference');
});

test('an emitting Token projects as a Shared-equivalent light at its own position', () => {
  const token = normalizeToken({
    id: 'tk1',
    x: 300,
    y: 400,
    light: LIGHT_PRESETS.find((p) => p.id === 'torch'),
  });
  const [e] = lightEmitters([{ ...token, type: 'token', visible: true }]);
  assert.equal(e.id, 'tk1', 'keeps the token id so lightPhase animation is deterministic');
  assert.equal(e.x, 300);
  assert.equal(e.y, 400);
  assert.equal(e.radius, token.light.radius);
  // The projection lights BOTH views: it emits on the Viewer like a Shared Light.
  assert.equal(lightEmits(e), true, 'DM View');
  assert.equal(lightEmits(e, { onViewer: true }), true, 'Viewer — though the Token has no Shared axis');
});

test('Off / None / Hidden Tokens emit nothing anywhere', () => {
  const on = normalizeToken({ id: 't', x: 1, y: 2, light: LIGHT_PRESETS.find((p) => p.id === 'torch') });
  // Off: light.lit false.
  const off = { ...on, light: { ...on.light, lit: false }, type: 'token', visible: true };
  assert.equal(lightEmitters([off]).some((e) => lightEmits(e)), false, 'Off (lit:false)');
  // None: light null — not projected at all.
  const none = { ...normalizeToken({ id: 't', x: 1, y: 2 }), type: 'token', visible: true };
  assert.equal(lightEmitters([none]).length, 0, 'None (light:null) projects no emitter');
  // Hidden: visible false.
  const hidden = { ...on, type: 'token', visible: false };
  assert.equal(lightEmitters([hidden]).some((e) => lightEmits(e)), false, 'Hidden on the DM View');
  assert.equal(lightEmitters([hidden]).some((e) => lightEmits(e, { onViewer: true })), false, 'Hidden on the Viewer');
});

test('lightEmitters keeps Lights and Tokens together, drops everything else', () => {
  const stack = [
    { id: 'o1', type: 'overlay' },
    { id: 'l1', type: 'light', x: 0, y: 0, visible: true, shared: true, lit: true, radius: 10 },
    { ...normalizeToken({ id: 'tk1', x: 5, y: 5, light: { radius: 15 } }), type: 'token', visible: true },
    { id: 'w1', type: 'wall', points: [] },
    { ...normalizeToken({ id: 'tk2', x: 9, y: 9 }), type: 'token', visible: true }, // None — no emitter
  ];
  const ids = lightEmitters(stack).map((e) => e.id);
  assert.deepEqual(ids, ['l1', 'tk1'], 'a Light, an emitting Token; the None Token and non-emitters drop out');
});

// --- tokenSvg (the DM-View chip; never the Viewer) ---------------------------

test('tokenSvg renders a circular chip with the colour fill and centred label', () => {
  const t = normalizeToken({ id: 'tk1', x: 100, y: 200, label: 'A1', color: '#4aa3ff' });
  const svg = tokenSvg(t, { w: 1600, h: 1000 }, { cellPx: 70 });
  assert.match(svg, /data-token-id="tk1"/);
  assert.match(svg, /A1/, 'the label renders');
  assert.match(svg, /#4aa3ff/, 'the colour fills the chip');
  assert.match(svg, /token-chip/);
});

test('a hidden Token keeps a faded ghost chip (the class carries it)', () => {
  const t = normalizeToken({ id: 'tk1', x: 10, y: 20, label: 'P' });
  const ghost = tokenSvg({ ...t, visible: false }, { w: 1600, h: 1000 }, { cellPx: 70 });
  assert.match(ghost, /is-hidden/);
  const sel = tokenSvg({ ...t }, { w: 1600, h: 1000 }, { cellPx: 70, selected: true });
  assert.match(sel, /is-selected/);
});

test('the label is HTML-escaped so a stray character cannot break the markup', () => {
  const t = normalizeToken({ id: 'tk1', x: 0, y: 0, label: '<>' });
  const svg = tokenSvg(t, { w: 100, h: 100 }, { cellPx: 70 });
  assert.doesNotMatch(svg, /<>/, 'raw angle brackets never reach the markup');
  assert.match(svg, /&lt;|&gt;/);
});
