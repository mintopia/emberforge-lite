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
  embersField,
  mistField,
  effectField,
  effectColorForKind,
  EFFECT_KIND_SPECS,
  EFFECT_KIND_DEFAULTS,
  EFFECT_KIND_LABELS,
  effectBounds,
  effectPolygonBounds,
  effectPolygonFeatherPx,
  effectPolygonAlpha,
  pointInPolygon,
  translateEffectShape,
  effectRectCorners,
  effectRectFeatherPx,
  effectRectAlpha,
  resizeEffectRect,
  MIN_EFFECT_RECT,
  EFFECT_KINDS,
  EFFECT_SHAPE_TYPES,
  EFFECT_ANIMATED_KINDS,
  POLYGON_MIN_POINTS,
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
    kind: 'wildfire', // not a published kind → default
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
  // circle, rect (#101) and polygon (#100) are the wired shapes; an unknown or
  // missing type coerces to a circle so a stray message can never yield a shape
  // the renderer can't paint.
  assert.equal(normalizeEffect({ shape: { type: 'sphere', x: 1, y: 2, r: 3 } }).shape.type, 'circle');
  assert.equal(normalizeEffect({ shape: 'nope' }).shape.type, 'circle');
  assert.equal(normalizeEffect({}).shape.type, 'circle');
});

test('EFFECT_KINDS and EFFECT_SHAPE_TYPES are the published sets', () => {
  assert.ok(EFFECT_KINDS.includes('arcane'));
  assert.ok(EFFECT_KINDS.includes('embers'), 'the second kind (#102)');
  assert.ok(EFFECT_KINDS.includes('mist'));
  assert.ok(EFFECT_KINDS.includes('glow'), 'a still kind exercises the static path');
  assert.ok(EFFECT_SHAPE_TYPES.includes('circle'));
  assert.ok(EFFECT_SHAPE_TYPES.includes('rect'));
  assert.ok(EFFECT_SHAPE_TYPES.includes('polygon'));
  for (const k of EFFECT_KINDS) assert.equal(normalizeEffect({ kind: k }).kind, k, `${k} survives the gate`);
  // Every published kind names itself and owns a signature colour.
  for (const k of EFFECT_KINDS) {
    assert.equal(typeof EFFECT_KIND_LABELS[k], 'string', `${k} has a label`);
    assert.match(EFFECT_KIND_DEFAULTS[k], /^#[0-9a-f]{6}$/, `${k} has a hex default colour`);
  }
});

// --- polygon shape (#100) ----------------------------------------------------

test('a well-formed polygon survives the gate; junk points drop, coords round', () => {
  const e = normalizeEffect({
    shape: {
      type: 'polygon',
      points: [
        { x: 10.005, y: 20 },
        { x: 100, y: 20 },
        { x: 100, y: 90 },
        { x: 'nope', y: 5 }, // junk → dropped, never zero-filled
      ],
    },
  });
  assert.equal(e.shape.type, 'polygon');
  assert.deepEqual(e.shape.points, [
    { x: 10.01, y: 20 }, // rounded to 0.01 px, the Wall/Drawing convention
    { x: 100, y: 20 },
    { x: 100, y: 90 },
  ]);
});

test('a polygon below the 3-point floor empties — a lineless region is nothing', () => {
  assert.equal(POLYGON_MIN_POINTS, 3);
  assert.deepEqual(
    normalizeEffect({ shape: { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }] } }).shape.points,
    [],
  );
});

test('effectShapePixels reports a polygon bounds size; an empty chain is nothing', () => {
  const poly = { shape: { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }] } };
  assert.equal(effectShapePixels(poly), 40, 'the larger bbox dimension gates emptiness');
  assert.equal(effectShapePixels({ shape: { type: 'polygon', points: [] } }), 0);
});

test('effectPolygonBounds wraps the chain; effectBounds unifies circle + polygon', () => {
  const pts = [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 60, y: 120 }];
  assert.deepEqual(effectPolygonBounds(pts), { x: 10, y: 20, w: 100, h: 100 });
  assert.deepEqual(effectBounds({ shape: { type: 'circle', x: 50, y: 50, r: 20 } }), { x: 30, y: 30, w: 40, h: 40 });
  assert.deepEqual(effectBounds({ shape: { type: 'polygon', points: pts } }), { x: 10, y: 20, w: 100, h: 100 });
});

test('pointInPolygon: inside true, outside false, a lineless chain never contains', () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  assert.equal(pointInPolygon({ x: 5, y: 5 }, sq), true);
  assert.equal(pointInPolygon({ x: 15, y: 5 }, sq), false);
  assert.equal(pointInPolygon({ x: 5, y: 5 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }]), false);
});

test('the polygon feathered clip: full inside, fading to nothing across the edge band', () => {
  // A 100×100 square region with a broad feather.
  const e = normalizeEffect({
    shape: { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
    feather: 0.5,
  });
  // Outside the polygon paints nothing.
  assert.equal(effectPolygonAlpha(e, { x: -5, y: 50 }), 0);
  // The interior, well past the band, is full.
  assert.equal(effectPolygonAlpha(e, { x: 50, y: 50 }), 1);
  // The band width is feather × half the shorter side (0.5 × 50 = 25 px).
  const band = effectPolygonFeatherPx(e);
  assert.equal(Math.round(band), 25);
  // Right at an edge the fade bottoms out toward nothing…
  assert.ok(effectPolygonAlpha(e, { x: 0.5, y: 50 }) < 0.1, 'the edge fades to almost nothing');
  // …and a point mid-band reads partial — a soft gradient, never a hard clip.
  const mid = effectPolygonAlpha(e, { x: band / 2, y: 50 });
  assert.ok(mid > 0 && mid < 1, 'a point mid-band fades partially');
});

test('feather 0 is never a hard clip for a polygon either — a floored fade band', () => {
  const e = normalizeEffect({
    shape: { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }] },
    feather: 0,
  });
  assert.ok(effectPolygonFeatherPx(e) > 0, 'the fade band never collapses to zero (ADR-0019)');
  assert.ok(effectPolygonAlpha(e, { x: 0.2, y: 100 }) < 1, 'a point on the edge still fades below full');
});

test('translateEffectShape shifts a circle centre and a polygon chain', () => {
  assert.deepEqual(translateEffectShape({ type: 'circle', x: 10, y: 20, r: 5 }, 3, -4), {
    type: 'circle',
    x: 13,
    y: 16,
    r: 5,
  });
  assert.deepEqual(
    translateEffectShape({ type: 'polygon', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }, 5, 5),
    { type: 'polygon', points: [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }] },
  );
});

// --- rect shape (#101) -------------------------------------------------------
//
// A rect Effect is x/y/w/h/rotation — the Overlay placement idiom (overlays.js),
// so it reuses the Overlay resize/rotate paths verbatim (ADR-0019). Its four
// (possibly spun) corners are a convex polygon, so the feathered clip is the
// polygon core evaluated on those corners — one edge-distance fade shared with
// the freeform shape, never a hard cut line.

test('a well-formed rect survives the gate; rotation wraps into [0, 360)', () => {
  const e = normalizeEffect({ shape: { type: 'rect', x: 100, y: 50, w: 200, h: 120, rotation: 400 } });
  assert.deepEqual(e.shape, { type: 'rect', x: 100, y: 50, w: 200, h: 120, rotation: 40 });
});

test('a rect falls back field by field; negatives floor, a junk rotation reads no spin', () => {
  const e = normalizeEffect({ shape: { type: 'rect', x: 'x', y: 10, w: -5, h: 30, rotation: 'nope' } });
  assert.deepEqual(e.shape, { type: 'rect', x: 0, y: 10, w: 0, h: 30, rotation: 0 });
});

test('effectShapePixels reports a rect size; a zero-thickness rect is nothing', () => {
  // The shorter side gates emptiness — a rect needs extent on both axes, so a
  // zero-height "line" is refused like a lineless polygon (rotation is area-
  // preserving, so it reads the unrotated dims).
  assert.equal(effectShapePixels({ shape: { type: 'rect', x: 0, y: 0, w: 200, h: 80, rotation: 45 } }), 80);
  assert.equal(effectShapePixels({ shape: { type: 'rect', x: 0, y: 0, w: 200, h: 0, rotation: 0 } }), 0);
});

test('effectRectCorners: unrotated is the plain box; a spin turns about the centre', () => {
  assert.deepEqual(effectRectCorners({ type: 'rect', x: 0, y: 0, w: 100, h: 40, rotation: 0 }), [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 40 },
    { x: 0, y: 40 },
  ]);
  // A 90° spin about the centre (50, 20) swaps the box extents (100×40 → 40×100)
  // while holding the centre fixed.
  const b = effectPolygonBounds(effectRectCorners({ type: 'rect', x: 0, y: 0, w: 100, h: 40, rotation: 90 }));
  assert.equal(Math.round(b.w), 40);
  assert.equal(Math.round(b.h), 100);
  assert.ok(Math.abs(b.x + b.w / 2 - 50) < 1e-9 && Math.abs(b.y + b.h / 2 - 20) < 1e-9, 'the centre is preserved');
});

test('effectBounds wraps a rect; a spin re-boxes it about the same centre', () => {
  assert.deepEqual(effectBounds({ shape: { type: 'rect', x: 10, y: 20, w: 100, h: 40, rotation: 0 } }), {
    x: 10,
    y: 20,
    w: 100,
    h: 40,
  });
  // A 45° spin of a 100×40 box makes its axis-aligned bounds near-square
  // (100·cos45 + 40·sin45 ≈ 99 each way), taller than the flat 40 and centred on
  // the same point (60, 40).
  const rot = effectBounds({ shape: { type: 'rect', x: 10, y: 20, w: 100, h: 40, rotation: 45 } });
  assert.ok(rot.h > 40, 'the shorter axis grows under the spin');
  assert.equal(Math.round(rot.w), 99);
  assert.equal(Math.round(rot.h), 99);
  assert.ok(Math.abs(rot.x + rot.w / 2 - 60) < 1e-9 && Math.abs(rot.y + rot.h / 2 - 40) < 1e-9, 'centred the same');
});

test('the rect feathered clip: full inside, fading to nothing across the edge band', () => {
  const e = normalizeEffect({ shape: { type: 'rect', x: 0, y: 0, w: 100, h: 100, rotation: 0 }, feather: 0.5 });
  // Outside the rect paints nothing; the interior well past the band is full.
  assert.equal(effectRectAlpha(e, { x: -5, y: 50 }), 0);
  assert.equal(effectRectAlpha(e, { x: 50, y: 50 }), 1);
  // The band width is feather × half the shorter side (0.5 × 50 = 25 px).
  const band = effectRectFeatherPx(e);
  assert.equal(Math.round(band), 25);
  // Right at an edge the fade bottoms out; mid-band reads partial — never a hard clip.
  assert.ok(effectRectAlpha(e, { x: 0.5, y: 50 }) < 0.1, 'the edge fades to almost nothing');
  const mid = effectRectAlpha(e, { x: band / 2, y: 50 });
  assert.ok(mid > 0 && mid < 1, 'a point mid-band fades partially');
});

test('feather 0 is never a hard clip for a rect either — a floored fade band', () => {
  const e = normalizeEffect({ shape: { type: 'rect', x: 0, y: 0, w: 200, h: 200, rotation: 0 }, feather: 0 });
  assert.ok(effectRectFeatherPx(e) > 0, 'the fade band never collapses to zero (ADR-0019)');
  assert.ok(effectRectAlpha(e, { x: 0.2, y: 100 }) < 1, 'a point on the edge still fades below full');
});

test('a rotated rect clips to its spun corners — the effect tracks the transform', () => {
  const flat = normalizeEffect({ shape: { type: 'rect', x: 0, y: 0, w: 200, h: 40, rotation: 0 }, feather: 0.2 });
  const spun = normalizeEffect({ shape: { type: 'rect', x: 0, y: 0, w: 200, h: 40, rotation: 90 }, feather: 0.2 });
  // A point far along the wide flat rect's long axis is well inside it…
  const p = { x: 180, y: 20 };
  assert.equal(effectRectAlpha(flat, p), 1);
  // …but a 90° spin makes the rect tall and thin, so the same point falls outside.
  assert.equal(effectRectAlpha(spun, p), 0);
});

test('translateEffectShape shifts a rect by its top-left, keeping its size and spin', () => {
  assert.deepEqual(translateEffectShape({ type: 'rect', x: 10, y: 20, w: 100, h: 40, rotation: 30 }, 5, -5), {
    type: 'rect',
    x: 15,
    y: 15,
    w: 100,
    h: 40,
    rotation: 30,
  });
});

test('resizeEffectRect free-stretches one axis from a side handle, holding the opposite edge', () => {
  const rect = { x: 100, y: 100, w: 200, h: 120 };
  // Drag the east edge out by 60 in the rect's own frame: width grows, height and
  // the west edge (x) stay put — an independent-axis stretch (not aspect-locked).
  assert.deepEqual(resizeEffectRect(rect, 'e', 60, 0), { x: 100, y: 100, w: 260, h: 120 });
  // The north edge pulls height up while the south edge (y + h) stays anchored.
  assert.deepEqual(resizeEffectRect(rect, 'n', 0, -40), { x: 100, y: 60, w: 200, h: 160 });
  // A wandering perpendicular drag on a side handle is ignored — one axis only.
  assert.deepEqual(resizeEffectRect(rect, 'e', 60, 99), { x: 100, y: 100, w: 260, h: 120 });
});

test('resizeEffectRect corners move both axes independently, anchoring the far corner', () => {
  const rect = { x: 100, y: 100, w: 200, h: 120 };
  // The SE corner grows w and h from its own drag; the NW corner stays put.
  assert.deepEqual(resizeEffectRect(rect, 'se', 50, 30), { x: 100, y: 100, w: 250, h: 150 });
  // The NW corner shrinks both while the SE corner (x + w, y + h) holds.
  assert.deepEqual(resizeEffectRect(rect, 'nw', 20, 40), { x: 120, y: 140, w: 180, h: 80 });
});

test('resizeEffectRect floors each side so a handle can never collapse the region', () => {
  const r = resizeEffectRect({ x: 0, y: 0, w: 100, h: 100 }, 'se', -1000, -1000);
  assert.equal(r.w, MIN_EFFECT_RECT);
  assert.equal(r.h, MIN_EFFECT_RECT);
  assert.ok(MIN_EFFECT_RECT > 0, 'the floor keeps the rect non-empty');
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
  // The second-and-later animated kinds shimmer too; the static `glow` does not.
  assert.equal(effectAnimates({ kind: 'embers' }), true);
  assert.equal(effectAnimates({ kind: 'mist' }), true);
  assert.equal(effectAnimates({ kind: 'glow' }), false, 'a still kind costs zero per-frame work');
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

// --- embersField (the second kind, ADR-0019 / #102) --------------------------

const EMB = { id: 'fx-e1', kind: 'embers', shape: { type: 'circle', x: 0, y: 0, r: 100 }, feather: 0.3, color: '#ff7a1a', density: 0.5, speed: 0.5 };

test('embersField returns a warm bloom plus rising sparks and an ember bed', () => {
  const f = embersField(EMB, 0);
  assert.ok(Array.isArray(f.glints) && f.glints.length > 0, 'rising sparks');
  assert.ok(Array.isArray(f.dust) && f.dust.length > 0, 'a dim ember bed');
  assert.equal(f.glowStops[0].at, 0);
  assert.ok(f.glowStops[0].alpha > 0);
  assert.equal(f.glowStops[f.glowStops.length - 1].alpha, 0, 'the warm bloom still fades to nothing at the rim');
});

test('ember particles sit in the unit disk with finite, in-range alphas', () => {
  const f = embersField(EMB, 4.7);
  for (const p of [...f.glints, ...f.dust]) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'finite position');
    assert.ok(p.alpha >= 0 && p.alpha <= 1, 'alpha in range');
    assert.ok(p.size > 0, 'a drawable size');
    if (p.alpha > 0) assert.ok(Math.hypot(p.x, p.y) <= 1 + 1e-9, 'a lit ember sits in the disk');
  }
});

test('density scales the ember counts; the counts are stable across time', () => {
  const sparse = embersField({ ...EMB, density: 0 }, 0);
  const dense = embersField({ ...EMB, density: 1 }, 0);
  assert.ok(dense.glints.length > sparse.glints.length, 'denser ⇒ more sparks');
  assert.ok(dense.dust.length > sparse.dust.length, 'denser ⇒ more bed');
  assert.equal(embersField(EMB, 0).glints.length, embersField(EMB, 9).glints.length);
  assert.equal(embersField(EMB, 0).dust.length, embersField(EMB, 9).dust.length);
});

test('embers rise as the clock advances (the sparks climb the screen)', () => {
  const a = embersField(EMB, 0);
  const b = embersField(EMB, 5);
  const moved = a.glints.some((g, i) => Math.abs(g.y - b.glints[i].y) > 1e-6);
  assert.ok(moved, 'sparks climb over time');
});

test('a null clock is the still ember field — the reduced-motion frame equals t=0', () => {
  // AC3: reduced motion renders a static ember field, not a blank placeholder.
  assert.deepEqual(embersField(EMB, null), embersField(EMB, 0));
  const still = embersField(EMB, null);
  assert.ok(still.glints.length > 0 && still.dust.length > 0, 'the still ember field has body');
});

test('embers are deterministic per id+time, and two ids differ (out of unison)', () => {
  assert.deepEqual(embersField(EMB, 1.5), embersField(EMB, 1.5), 'same id+time ⇒ identical');
  const other = embersField({ ...EMB, id: 'fx-e2' }, 1.5);
  assert.ok(
    embersField(EMB, 1.5).glints[0].x !== other.glints[0].x || embersField(EMB, 1.5).glints[0].y !== other.glints[0].y,
    'a different region drifts out of step',
  );
});

// --- mistField (a cool third kind) -------------------------------------------

const MST = { id: 'fx-m1', kind: 'mist', shape: { type: 'circle', x: 0, y: 0, r: 100 }, feather: 0.3, color: '#9fb8c9', density: 0.5, speed: 0.5 };

test('mistField is soft banks in the dust slot with no hot sparks', () => {
  const f = mistField(MST, 2.2);
  assert.deepEqual(f.glints, [], 'mist has no bright sparks');
  assert.ok(f.dust.length > 0, 'drifting banks');
  for (const p of f.dust) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && p.size > 0);
    assert.ok(p.alpha >= 0 && p.alpha <= 1);
    if (p.alpha > 0) assert.ok(Math.hypot(p.x, p.y) <= 1 + 1e-9, 'a lit bank sits in the disk');
  }
  assert.deepEqual(mistField(MST, null), mistField(MST, 0), 'reduced motion freezes the bank');
});

// --- effectField dispatcher --------------------------------------------------

test('effectField dispatches by kind, and returns null for a static kind', () => {
  assert.deepEqual(effectField(EMB, 3), embersField(EMB, 3), 'embers → embersField');
  assert.deepEqual(effectField(MST, 3), mistField(MST, 3), 'mist → mistField');
  assert.deepEqual(effectField(ARC, 3), arcaneField(ARC, 3), 'arcane → arcaneField');
  assert.equal(effectField({ ...ARC, kind: 'glow' }, 3), null, 'a still kind has no per-frame field');
});

// --- effectColorForKind (the signature-colour adoption) ----------------------

test('effectColorForKind adopts the new kind default only when wearing the current kind default', () => {
  // A region still wearing its CURRENT kind's default warms/cools to the new one.
  assert.equal(effectColorForKind(EFFECT_KIND_DEFAULTS.arcane, 'arcane', 'embers'), EFFECT_KIND_DEFAULTS.embers);
  assert.equal(effectColorForKind(EFFECT_KIND_DEFAULTS.embers, 'embers', 'mist'), EFFECT_KIND_DEFAULTS.mist);
  // A hand-picked colour is never overwritten.
  assert.equal(effectColorForKind('#123456', 'arcane', 'embers'), '#123456');
  // A colour that equals a *different* kind's default is still the DM's choice —
  // amber on an arcane region (arcane's default is violet) survives the switch.
  assert.equal(
    effectColorForKind(EFFECT_KIND_DEFAULTS.embers, 'arcane', 'mist'),
    EFFECT_KIND_DEFAULTS.embers,
    'amber is not arcane\'s default, so it is a hand-picked hue and survives',
  );
  // Uppercase normalises before the match (the gate's hex rule).
  assert.equal(effectColorForKind(EFFECT_KIND_DEFAULTS.arcane.toUpperCase(), 'arcane', 'mist'), EFFECT_KIND_DEFAULTS.mist);
});

test('EFFECT_KIND_SPECS is the single source; the published sets derive from it', () => {
  // Every published kind is a spec key; labels and colours mirror the spec.
  assert.deepEqual(EFFECT_KINDS, Object.keys(EFFECT_KIND_SPECS));
  for (const k of EFFECT_KINDS) {
    assert.equal(EFFECT_KIND_LABELS[k], EFFECT_KIND_SPECS[k].label);
    assert.equal(EFFECT_KIND_DEFAULTS[k], EFFECT_KIND_SPECS[k].color);
    // Animated iff the spec names a field; the dispatcher agrees.
    assert.equal(EFFECT_ANIMATED_KINDS.includes(k), Boolean(EFFECT_KIND_SPECS[k].field), `${k} animated ⇔ has a field`);
  }
});
