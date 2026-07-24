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
  effectAnimates,
  arcaneField,
  EFFECT_KINDS,
  EFFECT_SHAPE_TYPES,
  EFFECT_ANIMATED_KINDS,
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

// --- effectAnimates (does this kind need a clock? #99) -----------------------

test('the arcane kind animates; EFFECT_ANIMATED_KINDS is the published set', () => {
  assert.ok(EFFECT_ANIMATED_KINDS.includes('arcane'));
  assert.equal(effectAnimates({ kind: 'arcane' }), true);
  // Junk normalises to the flagship arcane, which animates.
  assert.equal(effectAnimates(null), true);
  assert.equal(effectAnimates({}), true);
  // Every animated kind must be a published kind (so the renderer knows it).
  for (const k of EFFECT_ANIMATED_KINDS) assert.ok(EFFECT_KINDS.includes(k));
});

// --- arcaneField (the flagship shimmer core, ADR-0019 / #99) ------------------

const ARC = { id: 'fx-1', kind: 'arcane', shape: { type: 'circle', x: 0, y: 0, r: 100 }, feather: 0.3, color: '#7c4dff', density: 0.5, speed: 0.5 };

test('arcaneField returns a runic glow plus glint and dust particle sets', () => {
  const f = arcaneField(ARC, 0);
  assert.ok(Array.isArray(f.glints) && f.glints.length > 0, 'orbiting glints');
  assert.ok(Array.isArray(f.dust) && f.dust.length > 0, 'drifting dust');
  // The runic glow reuses the feathered stops — a soft wash fading to nothing.
  assert.equal(f.glowStops[0].at, 0);
  assert.ok(f.glowStops[0].alpha > 0);
  assert.equal(f.glowStops[f.glowStops.length - 1].alpha, 0, 'the glow still fades to nothing at the rim');
});

test('particles are authored in the unit disk with finite, in-range alphas', () => {
  const f = arcaneField(ARC, 3.2);
  for (const p of [...f.glints, ...f.dust]) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'finite position');
    assert.ok(p.alpha >= 0 && p.alpha <= 1, 'alpha in range');
    assert.ok(p.size > 0, 'a drawable size');
    // A *visible* particle is inside the unit disk — the feather fades its edge,
    // never a hard clip. A drifting mote outside the disk is simply dark this
    // frame (alpha 0), the wrap will bring it back.
    if (p.alpha > 0) assert.ok(Math.hypot(p.x, p.y) <= 1 + 1e-9, 'a lit particle sits in the disk');
  }
});

test('density scales the particle counts; the counts are stable across time', () => {
  const sparse = arcaneField({ ...ARC, density: 0 }, 0);
  const dense = arcaneField({ ...ARC, density: 1 }, 0);
  assert.ok(dense.glints.length > sparse.glints.length, 'denser ⇒ more glints');
  assert.ok(dense.dust.length > sparse.dust.length, 'denser ⇒ more dust');
  // Counts don't flicker frame to frame (particles drift, they don't spawn/die).
  assert.equal(arcaneField(ARC, 0).glints.length, arcaneField(ARC, 9).glints.length);
  assert.equal(arcaneField(ARC, 0).dust.length, arcaneField(ARC, 9).dust.length);
});

test('the field is deterministic per id+time, and two ids differ (out of unison)', () => {
  assert.deepEqual(arcaneField(ARC, 1.5), arcaneField(ARC, 1.5), 'same id+time ⇒ identical');
  const other = arcaneField({ ...ARC, id: 'fx-2' }, 1.5);
  const a0 = arcaneField(ARC, 1.5).glints[0];
  const b0 = other.glints[0];
  assert.ok(a0.x !== b0.x || a0.y !== b0.y, 'a different region shimmers out of step');
});

test('the shimmer moves: glints orbit and dust drifts as the clock advances', () => {
  const a = arcaneField(ARC, 0);
  const b = arcaneField(ARC, 5);
  const moved = a.glints.some((g, i) => Math.abs(g.x - b.glints[i].x) > 1e-6 || Math.abs(g.y - b.glints[i].y) > 1e-6);
  assert.ok(moved, 'glints orbit over time');
  const drifted = a.dust.some((d, i) => Math.abs(d.x - b.dust[i].x) > 1e-6 || Math.abs(d.y - b.dust[i].y) > 1e-6);
  assert.ok(drifted, 'dust drifts over time');
});

test('a null clock is the still arcane field — the reduced-motion frame equals t=0', () => {
  // ADR-0019 / AC4: reduced motion renders a real, still arcane field, not a
  // blank placeholder — the frozen frame the moving one starts from.
  assert.deepEqual(arcaneField(ARC, null), arcaneField(ARC, 0));
  const still = arcaneField(ARC, null);
  assert.ok(still.glints.length > 0 && still.dust.length > 0, 'the still field still has body');
});

test('speed scales the motion rate: faster clocks travel further in the same time', () => {
  const base = arcaneField(ARC, 0);
  const slow = arcaneField({ ...ARC, speed: 0.1 }, 4);
  const fast = arcaneField({ ...ARC, speed: 1 }, 4);
  // The same glint (same id/index/orbit) sweeps a larger angle under more speed.
  const sweep = (field) => {
    const g0 = base.glints[0];
    const g = field.glints[0];
    return Math.abs(Math.atan2(g.y, g.x) - Math.atan2(g0.y, g0.x));
  };
  assert.ok(sweep(fast) > sweep(slow), 'more speed ⇒ more travel in the same wall-clock time');
});

test('feather pulls the edge in: a tighter feather dims particles nearer the rim', () => {
  // A glint riding the outer orbit is attenuated by the feather envelope, so a
  // region with a broad feather shows its rim glints fainter than a crisp one.
  const crisp = arcaneField({ ...ARC, feather: 0.05 }, 0);
  const broad = arcaneField({ ...ARC, feather: 0.9 }, 0);
  const rimAlpha = (f) => {
    // The glint on the widest orbit (nearest the rim) — same rig, so same index.
    let best = -1, alpha = 0;
    f.glints.forEach((g) => {
      const rho = Math.hypot(g.x, g.y);
      if (rho > best) { best = rho; alpha = g.alpha; }
    });
    return alpha;
  };
  assert.ok(rimAlpha(broad) < rimAlpha(crisp), 'a broad feather fades the rim glints');
});
