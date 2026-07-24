// Seam A — the pure Effect core (ADR-0019): the normalise gate for a placed
// Effect Region's variety/shape/look, the Scene-Space size its emptiness gate
// reads, the shows-right-now rule (Hidden / DM-only, mirroring a Light), and
// the feathered gradient stops both windows paint the placeholder glow with.
// Circle is the only shape this slice wires; rect/polygon extend it later
// (#100 / #101).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeEffect,
  effectShapePixels,
  effectShows,
  effectGlowStops,
  EFFECT_KINDS,
  EFFECT_SHAPE_TYPES,
  DEFAULT_EFFECT_KIND,
  DEFAULT_EFFECT_COLOR,
  DEFAULT_EFFECT_FEATHER,
  DEFAULT_EFFECT_DENSITY,
  DEFAULT_EFFECT_SPEED,
} from '../public/effect.js';

// --- normalizeEffect ---------------------------------------------------------

test('junk input coerces to a sane default Effect (a zero-size arcane circle)', () => {
  const e = normalizeEffect(null);
  assert.equal(e.kind, DEFAULT_EFFECT_KIND);
  assert.equal(e.kind, 'arcane', 'the flagship kind');
  assert.deepEqual(e.shape, { type: 'circle', x: 0, y: 0, r: 0 });
  assert.equal(e.feather, DEFAULT_EFFECT_FEATHER);
  assert.equal(e.color, DEFAULT_EFFECT_COLOR);
  assert.equal(e.density, DEFAULT_EFFECT_DENSITY);
  assert.equal(e.speed, DEFAULT_EFFECT_SPEED);
});

test('the gate clamps and falls back field by field', () => {
  const e = normalizeEffect({
    kind: 'embers', // not a published kind → default
    shape: { type: 'circle', x: 'x', y: 40, r: -5 }, // junk x → 0, negative r → 0
    feather: 7, // clamps into 0..1
    color: 'violet', // not a 6-digit hex → default
    density: -2, // clamps into 0..1
    speed: 2, // clamps into 0..1
  });
  assert.equal(e.kind, DEFAULT_EFFECT_KIND);
  assert.deepEqual(e.shape, { type: 'circle', x: 0, y: 40, r: 0 });
  assert.equal(e.feather, 1);
  assert.equal(e.color, DEFAULT_EFFECT_COLOR);
  assert.equal(e.density, 0);
  assert.equal(e.speed, 1);
});

test('a well-formed circle survives the gate; uppercase hex lowers', () => {
  const e = normalizeEffect({
    kind: 'arcane',
    shape: { type: 'circle', x: 100, y: 200, r: 80 },
    feather: 0.25,
    color: '#7C4DFF',
    density: 0.6,
    speed: 0.4,
  });
  assert.deepEqual(e.shape, { type: 'circle', x: 100, y: 200, r: 80 });
  assert.equal(e.color, '#7c4dff');
  assert.equal(e.feather, 0.25);
});

test('an unknown or missing shape type falls back to a circle', () => {
  // rect/polygon land in #101 / #100; until then the gate coerces to circle so
  // a stray message can never yield a shape the renderer can't paint.
  assert.equal(normalizeEffect({ shape: { type: 'rect', x: 1, y: 2, r: 3 } }).shape.type, 'circle');
  assert.equal(normalizeEffect({ shape: 'nope' }).shape.type, 'circle');
  assert.equal(normalizeEffect({}).shape.type, 'circle');
});

test('EFFECT_KINDS and EFFECT_SHAPE_TYPES are the published sets', () => {
  assert.ok(EFFECT_KINDS.includes('arcane'));
  assert.ok(EFFECT_SHAPE_TYPES.includes('circle'));
  for (const k of EFFECT_KINDS) assert.equal(normalizeEffect({ kind: k }).kind, k);
});

// --- effectShapePixels (the emptiness gate) ---------------------------------

test('effectShapePixels reports a circle radius; zero is nothing', () => {
  assert.equal(effectShapePixels({ shape: { type: 'circle', x: 0, y: 0, r: 80 } }), 80);
  assert.equal(effectShapePixels({ shape: { type: 'circle', x: 0, y: 0, r: 0 } }), 0);
  assert.equal(effectShapePixels(null), 0);
});

// --- effectShows (Hidden / DM-only, ADR-0019) --------------------------------

test('Hidden shows nowhere; DM-only never reaches the Viewer; Shared shows on both', () => {
  const shared = { visible: true, shared: true };
  assert.equal(effectShows(shared), true);
  assert.equal(effectShows(shared, { onViewer: true }), true);
  // Hidden: gone from both surfaces.
  assert.equal(effectShows({ ...shared, visible: false }), false);
  assert.equal(effectShows({ ...shared, visible: false }, { onViewer: true }), false);
  // DM-only: the DM still sees it, the Viewer never does.
  const dmOnly = { visible: true, shared: false };
  assert.equal(effectShows(dmOnly), true);
  assert.equal(effectShows(dmOnly, { onViewer: true }), false);
  assert.equal(effectShows(null), false);
});

// --- effectGlowStops (the feathered edge, never a hard clip) -----------------

test('feather shapes the plateau: a soft inset fading to nothing at the rim', () => {
  const stops = effectGlowStops({ feather: 0.3 });
  // First stop at the centre, last stop fades to 0 alpha at the rim.
  assert.equal(stops[0].at, 0);
  assert.ok(stops[0].alpha > 0, 'the glow has body at the centre');
  const last = stops[stops.length - 1];
  assert.equal(last.at, 1);
  assert.equal(last.alpha, 0, 'the edge always fades to nothing — never a hard clip');
  // The plateau runs to (1 - feather) at full alpha before the fade begins.
  const plateau = stops.find((s) => s.at > 0 && s.at < 1);
  assert.ok(plateau, 'a soft default has a plateau stop');
  assert.equal(Math.round(plateau.at * 100) / 100, 0.7);
});

test('a full-feather edge fades straight from the centre (no plateau)', () => {
  const stops = effectGlowStops({ feather: 1 });
  assert.deepEqual(
    stops.map((s) => s.at),
    [0, 1],
  );
  assert.equal(stops[stops.length - 1].alpha, 0);
});

test('feather 0 is never a hard clip — the painted edge still fades over a floor', () => {
  // AC5 / ADR-0019: a region must never show a cut line, even at feather 0. The
  // model stays honest (0), but the painted gradient floors the fade band so the
  // plateau never reaches the rim.
  const stops = effectGlowStops({ feather: 0 });
  const plateau = stops.find((s) => s.at > 0 && s.at < 1);
  assert.ok(plateau, 'there is still a plateau stop short of the rim');
  assert.ok(plateau.at < 1, 'the plateau stops before the edge, leaving a fade band');
  assert.ok(plateau.at >= 0.9, 'but the fade band is a thin floor, not a soft default');
  assert.equal(stops[stops.length - 1].alpha, 0, 'the rim still fades to nothing');
});
