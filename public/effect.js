// The pure Effect core (Seam A, ADR-0019). No DOM, no network, no disk — just
// the shape of a placed Effect Region: its variety (`kind`), the Scene-Space
// region it fills (`shape`), the soft edge it fades over (`feather`), and the
// look knobs (`color`, plus `density`/`speed` the animated kinds will read).
// Mirrors light.js: the single gate every stored or rendered Effect passes
// through, so the atmosphere the DM tunes and the one players see can never
// diverge.
//
// An Effect is an Object (ADR-0007) whose geometry slice is:
//   { kind, shape, feather, color, density, speed }
// The common visible/shared/locked axes are owned by objects.js. Like a Light
// (ADR-0009) an Effect is **born Shared** — it is stagecraft aimed at the
// players' screen — but that default is applied at placement (the server's
// object/add), not here.
//
// `shape` is the region the effect fills, discriminated by its own `type`:
// **`circle`** (`x, y, r`) is the only shape this slice wires; **`rect`**
// (`x, y, w, h, rotation`) and **`polygon`** (a Scene-Space point chain) extend
// the switch in #101 / #100. Unlike a Light's radius (real-world feet read
// through the Grid), an Effect's geometry is pure Scene-Space pixels — a region
// traced on the map, like a Wall's chain or a Measurement circle — so it never
// re-scales with the Grid.
//
// `feather` is the soft inset (a fraction of the shape, 0..1) over which the
// effect fades to nothing at the boundary — a gradient-alpha mask, never a hard
// clip, so a region never shows a cut line (ADR-0019).

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

// The effect kind registry — the ONE place a variety is declared. Each entry
// carries its human `label` (the inspector's kind picker), its signature `color`
// (the wash a fresh region of that kind wants), and its animated `field` — a pure
// `*Field(effect, seconds)` returning the shared `{ glowStops, glints, dust }`
// shape, or `null` for a still kind that paints only the placeholder glow. The
// published sets below all derive from this, and effectField dispatches off it,
// so adding a kind is this one entry plus writing its `*Field` — nothing in the
// model, the server, or the renderer (the effect library expands cheaply — #102).
// The `field` references are hoisted function declarations defined later in this
// module. `arcane` is the flagship (orbiting glints, a runic glow, drifting dust);
// `embers` rising warm motes over a bloom (#102); `mist` a slow cool haze; `glow`
// a still, steady wash — the placeholder glow made a first-class kind.
export const EFFECT_KIND_SPECS = {
  arcane: { label: 'Arcane', color: '#7c4dff', field: arcaneField }, // an arcane violet
  embers: { label: 'Embers', color: '#ff7a1a', field: embersField }, // ember amber
  mist: { label: 'Mist', color: '#9fb8c9', field: mistField }, // a cool blue-grey
  glow: { label: 'Glow', color: '#ffd27a', field: null }, // a soft gold, still
};

// The published kind set (validation, the picker) and its derived views — all one
// source of truth (EFFECT_KIND_SPECS). EFFECT_ANIMATED_KINDS is the kinds that
// shimmer on a clock (a `field`), so the render loops know when to run one
// (effectAnimates) and when a Scene costs zero per-frame work; a still kind is
// simply absent from it and paints its placeholder glow.
export const EFFECT_KINDS = Object.keys(EFFECT_KIND_SPECS);
export const EFFECT_ANIMATED_KINDS = EFFECT_KINDS.filter((k) => EFFECT_KIND_SPECS[k].field);
export const EFFECT_KIND_LABELS = Object.fromEntries(EFFECT_KINDS.map((k) => [k, EFFECT_KIND_SPECS[k].label]));

// The shape varieties. Circle, rect and polygon are all wired: a circle
// (`x,y,r`), a rect (`x,y,w,h,rotation`, the Overlay placement idiom — #101),
// and a freeform polygon (a Scene-Space point chain — #100).
export const EFFECT_SHAPE_TYPES = ['circle', 'rect', 'polygon'];

// The smallest polygon that encloses an area — fewer points is a line or a dot,
// nothing to fill — so the gate empties a chain below it, like a closed Wall
// (WALL_MIN_CLOSED). The emptiness gate then refuses a shapeless region.
export const POLYGON_MIN_POINTS = 3;

export const DEFAULT_EFFECT_KIND = 'arcane';
// Each kind's signature colour, derived from the registry — the wash a fresh
// region of that kind wants. Adopted on a kind switch only when the region wears
// its current kind's default (effectColorForKind), so embers arrive warm and
// mist cool without ever overriding a hand-picked hue. The flagship's colour is
// also the model-wide fallback for a junk colour.
export const EFFECT_KIND_DEFAULTS = Object.fromEntries(EFFECT_KINDS.map((k) => [k, EFFECT_KIND_SPECS[k].color]));
export const DEFAULT_EFFECT_COLOR = EFFECT_KIND_DEFAULTS[DEFAULT_EFFECT_KIND];
export const DEFAULT_EFFECT_FEATHER = 0.3; // a soft-edged region by default
export const DEFAULT_EFFECT_DENSITY = 0.5;
export const DEFAULT_EFFECT_SPEED = 0.5;

// The centre alpha the placeholder glow is painted at — atmosphere layered over
// the map, so it reads as a wash, not an opaque disc. The animated kinds (#99)
// replace this flat fill with particles.
export const EFFECT_GLOW_ALPHA = 0.5;

// The smallest fade band the painted edge ever uses. `feather` can be stored at
// 0 (an honest model value), but a region must NEVER show a hard cut line
// (ADR-0019), so the rendered gradient always fades over at least this inset —
// the "never a hard clip" guarantee, floored at paint time, not in the model.
export const MIN_EFFECT_FEATHER = 0.04;

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function unit(value, fallback) {
  return Math.max(0, Math.min(1, num(value, fallback)));
}

function hex(value, fallback) {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value.toLowerCase() : fallback;
}

function round(x) {
  return Math.round(x * 100) / 100;
}

function isPoint(p) {
  return p != null && Number.isFinite(p.x) && Number.isFinite(p.y);
}

// Coerce an Effect's `shape` into a valid stored region, discriminated by
// `type`. **circle** (`x, y, r`), **rect** (`x, y, w, h, rotation`) and
// **polygon** (a Scene-Space point chain) are wired; an unknown or missing type
// coerces to a circle so a stray message can never yield a region the renderer
// can't clip to.
function normalizeShape(s) {
  const o = s && typeof s === 'object' ? s : {};
  if (o.type === 'rect') {
    // A rect Effect is the Overlay placement slice (overlays.js): an unrotated
    // top-left box plus a spin about its centre, so it reuses the Overlay
    // resize/rotate paths verbatim (ADR-0019). Sizes floor at 0 (a negative side
    // is nothing, refused by the emptiness gate), and rotation wraps into
    // [0, 360) — junk reads as no spin, the overlay convention.
    return {
      type: 'rect',
      x: num(o.x, 0),
      y: num(o.y, 0),
      w: Math.max(0, num(o.w, 0)),
      h: Math.max(0, num(o.h, 0)),
      rotation: Number.isFinite(o.rotation) ? ((o.rotation % 360) + 360) % 360 : 0,
    };
  }
  if (o.type === 'polygon') {
    // A Scene-Space point chain, traced like a closed Wall (ADR-0019). Junk
    // points drop — never zero-filled, a phantom corner at the origin would
    // warp the region — coordinates round to 0.01 px to keep the JSON lean (the
    // Wall/Drawing convention), and a chain below its 3-point floor empties
    // outright so the emptiness gate refuses a lineless polygon.
    let points = (Array.isArray(o.points) ? o.points : [])
      .filter(isPoint)
      .map((p) => ({ x: round(p.x), y: round(p.y) }));
    if (points.length < POLYGON_MIN_POINTS) points = [];
    return { type: 'polygon', points };
  }
  return { type: 'circle', x: num(o.x, 0), y: num(o.y, 0), r: Math.max(0, num(o.r, 0)) };
}

// Coerce an Effect's geometry slice into a valid stored shape — the single gate
// every stored or rendered Effect passes through (the common axes are owned by
// objects.js). Junk falls back field by field, like the other shape cores.
export function normalizeEffect(e) {
  const o = e && typeof e === 'object' ? e : {};
  return {
    id: o.id,
    kind: EFFECT_KINDS.includes(o.kind) ? o.kind : DEFAULT_EFFECT_KIND,
    shape: normalizeShape(o.shape),
    feather: unit(o.feather, DEFAULT_EFFECT_FEATHER),
    color: hex(o.color, DEFAULT_EFFECT_COLOR),
    density: unit(o.density, DEFAULT_EFFECT_DENSITY),
    speed: unit(o.speed, DEFAULT_EFFECT_SPEED),
  };
}

// The colour a region should take when its kind changes from `prevKind` to
// `nextKind`: the new kind's signature colour IF the region still wears its
// CURRENT kind's default (an un-recoloured region), else the DM's hand-picked
// colour untouched. So switching to embers warms the wash and to mist cools it
// out of the box, but a chosen hue is never overwritten — even one that happens
// to equal a *different* kind's default (amber on an arcane region survives the
// switch, because amber is not arcane's default). The Light-preset "matches"
// idiom, made pure and testable.
export function effectColorForKind(currentColor, prevKind, nextKind) {
  const cur = hex(currentColor, DEFAULT_EFFECT_COLOR);
  const wearsPrevDefault = cur === (EFFECT_KIND_DEFAULTS[prevKind] ?? DEFAULT_EFFECT_COLOR);
  return wearsPrevDefault ? EFFECT_KIND_DEFAULTS[nextKind] ?? cur : cur;
}

// The characteristic Scene-Space size of an Effect's region — a circle's
// radius, a polygon's larger bounds dimension, or a rect's SHORTER side — the
// number the emptiness gate reads (a zero-size region is nothing, refused at
// add/update like a shapeless Wall). A rect needs extent on both axes to enclose
// any area, so a zero-height "line" rect is refused like a lineless polygon; the
// shorter side is rotation-independent (a spin preserves area).
export function effectShapePixels(effect) {
  const e = normalizeEffect(effect);
  if (e.shape.type === 'rect') return Math.min(e.shape.w, e.shape.h);
  if (e.shape.type === 'polygon') {
    const b = effectPolygonBounds(e.shape.points);
    return Math.max(b.w, b.h);
  }
  return e.shape.r;
}

// --- polygon geometry (#100) -------------------------------------------------
//
// The freeform polygon is the load-bearing Effect shape (ADR-0019): its own
// bounds, its own point-containment and its own feathered-clip envelope, all
// pure so the renderer's mask and the tests read the same maths (Seam A). A
// polygon is traced click-by-click like a closed Wall and painted feathered
// *inside* the chain on both surfaces.

// The Scene-Space box a polygon covers — what its selection outline and hit
// surface wrap, and the frame the renderer maps its glow and particles into. An
// empty chain is a zero box at the origin (the wallBounds convention).
export function effectPolygonBounds(points) {
  const pts = (Array.isArray(points) ? points : []).filter(isPoint);
  if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// The Scene-Space box any Effect region covers — a circle's radius square or a
// polygon's chain bounds — the one gate the DM View's hit surface and selection
// outline read, so both shapes pick and frame the same way.
export function effectBounds(effect) {
  const e = normalizeEffect(effect);
  if (e.shape.type === 'rect') return effectPolygonBounds(effectRectCorners(e.shape));
  if (e.shape.type === 'polygon') return effectPolygonBounds(e.shape.points);
  const { x, y, r } = e.shape;
  return { x: x - r, y: y - r, w: r * 2, h: r * 2 };
}

// Even-odd ray cast: is `p` inside the polygon? The boundary itself reads as
// inside enough — the feather band straddles the edge, so a hair of error there
// is invisible. A chain below the enclosing floor never contains anything.
export function pointInPolygon(p, points) {
  const pts = (Array.isArray(points) ? points : []).filter(isPoint);
  if (pts.length < POLYGON_MIN_POINTS) return false;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    const crosses = a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

// Distance from `p` to the nearest point ON the segment `a`–`b` (the projection
// clamped to the ends) — the polygon feather ruler measures to the edge itself,
// not its infinite line, so a corner fades from the corner.
function distToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// Distance from `p` to the polygon's nearest edge (the closing edge included) —
// the pointwise input to the feathered clip. Infinity for a chain with no
// edges, so a degenerate polygon simply never fades anything in.
export function polygonEdgeDistance(p, points) {
  const pts = (Array.isArray(points) ? points : []).filter(isPoint);
  if (pts.length < 2) return Infinity;
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = distToSegment(p, pts[i], pts[(i + 1) % pts.length]);
    if (d < best) best = d;
  }
  return best;
}

// The feather band width in Scene-Space pixels for a polygon: the feather
// fraction of half the shape's shorter side, floored at MIN_EFFECT_FEATHER so
// the edge always fades (never a hard clip, ADR-0019). A fraction of the
// shorter side keeps "feather is a fraction of the shape" honest — feather 1 can
// fully fade even a thin sliver of a region — the same contract a circle's
// radius gives.
export function effectPolygonFeatherPx(effect) {
  const e = normalizeEffect(effect);
  const b = effectPolygonBounds(e.shape.points);
  return Math.max(MIN_EFFECT_FEATHER, e.feather) * (Math.min(b.w, b.h) / 2);
}

// The feather envelope for a point ALREADY known to sit inside the polygon: 1
// across the plateau, then a linear fade over the last `band` px to the edge.
// The per-point core the renderer's mask and effectPolygonAlpha both call, so a
// Scene-Space point and a reduced-buffer pixel fade by the identical maths
// (Seam A) — never a hard clip (the caller floors `band`, ADR-0019). Kept apart
// from effectPolygonAlpha so the per-pixel mask loop can hoist `band` and the
// containment test out once instead of re-deriving them for every pixel.
export function polygonInsideAlpha(p, points, band) {
  if (!(band > 0)) return 1;
  const d = polygonEdgeDistance(p, points);
  return d >= band ? 1 : Math.max(0, d / band);
}

// The feathered-clip alpha at Scene-Space point `p` for a polygon Effect: 0
// outside the traced polygon, 1 well inside it, and a linear fade across the
// feather band just inside every edge — the polygon's answer to the circle's
// radial gradient (effectGlowStops). The composed envelope the tests pin; the
// renderer paints the same clip from the same polygonInsideAlpha core.
export function effectPolygonAlpha(effect, p) {
  const e = normalizeEffect(effect);
  if (e.shape.type !== 'polygon') return 0;
  if (!pointInPolygon(p, e.shape.points)) return 0;
  return polygonInsideAlpha(p, e.shape.points, effectPolygonFeatherPx(e));
}

// --- rect geometry (#101) ----------------------------------------------------
//
// A rect Effect is `{ x, y, w, h, rotation }` — the Overlay placement slice, so
// it reuses the Overlay resize/rotate paths verbatim (ADR-0019). Its four
// (possibly spun) corners are a convex polygon, so everything downstream — the
// bounds, the feathered clip, the renderer's mask — is the polygon core
// evaluated on those corners: one edge-distance fade shared with the freeform
// shape, never a hard cut line. The one thing a rect owns is its feather band,
// measured off its own w/h (not the rotated bounds), so the soft inset stays a
// true fraction of the shape the DM drew whatever its spin.

// The four corners of a rect Effect in Scene Space, wound nw→ne→se→sw, each
// rotated about the rect's centre by its `rotation` (degrees, CW — the CSS
// `rotate()` / Overlay convention). An unrotated rect is just its plain box.
export function effectRectCorners(shape) {
  const s = shape && shape.type === 'rect' ? shape : normalizeShape(shape);
  if (s.type !== 'rect') return [];
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  const rad = (s.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corner = (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  };
  return [corner(s.x, s.y), corner(s.x + s.w, s.y), corner(s.x + s.w, s.y + s.h), corner(s.x, s.y + s.h)];
}

// The feather band width in Scene-Space pixels for a rect: the feather fraction
// of half the rect's SHORTER side, floored at MIN_EFFECT_FEATHER so the edge
// always fades (never a hard clip, ADR-0019). Read off the unrotated w/h — a
// spin turns the region, it never changes how deep the soft inset runs — so
// feather 1 can fully fade even a thin sliver, the same contract a circle's
// radius and a polygon's shorter side give.
export function effectRectFeatherPx(effect) {
  const e = normalizeEffect(effect);
  return Math.max(MIN_EFFECT_FEATHER, e.feather) * (Math.min(e.shape.w, e.shape.h) / 2);
}

// The feathered-clip alpha at Scene-Space point `p` for a rect Effect: 0 outside
// the (spun) rect, 1 well inside it, and a linear fade across the feather band
// just inside every edge — the rect's answer to the circle's radial gradient,
// riding the shared polygon core on the rect's corners so the maths the tests
// pin and the renderer's mask paint are identical (Seam A).
export function effectRectAlpha(effect, p) {
  const e = normalizeEffect(effect);
  if (e.shape.type !== 'rect') return 0;
  const corners = effectRectCorners(e.shape);
  if (!pointInPolygon(p, corners)) return 0;
  return polygonInsideAlpha(p, corners, effectRectFeatherPx(e));
}

// The smallest rect side a free resize allows, so a handle can't collapse the
// region to nothing (the emptiness gate refuses <= 0; this keeps it grabbable).
export const MIN_EFFECT_RECT = 8; // Scene-Space px

// Which point of the rect a resize handle holds fixed, as a fraction of the
// rect's extent (0 = left/top, 1 = right/bottom): the opposite corner or edge
// stays anchored while the dragged one moves — the overlays.js ANCHOR idiom.
const RECT_ANCHOR = {
  nw: { fx: 1, fy: 1 },
  ne: { fx: 0, fy: 1 },
  sw: { fx: 1, fy: 0 },
  se: { fx: 0, fy: 0 },
  e: { fx: 0, fy: 0.5 },
  w: { fx: 1, fy: 0.5 },
  n: { fx: 0.5, fy: 1 },
  s: { fx: 0.5, fy: 0 },
};

// Free-resize a rect by dragging `handle` by a local-frame delta (dx, dy): width
// and height move independently — a side handle (e/w/n/s) stretches one axis, a
// corner both — with the handle's opposite anchor held fixed. This is the
// Effect's default resize: a feathered region is not a photo, so it free-stretches
// where an Overlay's scaleOverlay aspect-locks; the DM holds the aspect-lock
// modifier to fall back to that Overlay path (#101). Takes/returns the unrotated
// box; the caller un-rotates the drag into the rect's frame and re-applies the
// spin (the onObjMove idiom). No bounds clamp, like scaleOverlay.
export function resizeEffectRect(rect, handle, dx, dy) {
  const anchor = RECT_ANCHOR[handle] ?? RECT_ANCHOR.se;
  let w = rect.w;
  let h = rect.h;
  if (handle.includes('e')) w = rect.w + dx;
  else if (handle.includes('w')) w = rect.w - dx;
  if (handle.includes('s')) h = rect.h + dy;
  else if (handle.includes('n')) h = rect.h - dy;
  w = Math.max(MIN_EFFECT_RECT, w);
  h = Math.max(MIN_EFFECT_RECT, h);
  const anchorX = rect.x + anchor.fx * rect.w;
  const anchorY = rect.y + anchor.fy * rect.h;
  return { x: anchorX - anchor.fx * w, y: anchorY - anchor.fy * h, w, h };
}

// Shift an Effect's whole region by (dx, dy) in Scene Space — the body-move
// drag. A circle moves its centre; a polygon moves every vertex (rounded to the
// stored 0.01 px). Returns a fresh normalized shape, so a move never mutates the
// dragged Object in place.
export function translateEffectShape(shape, dx, dy) {
  const s = normalizeShape(shape);
  if (s.type === 'rect') {
    // A rect shifts its top-left; its size and spin ride along unchanged.
    return { type: 'rect', x: s.x + dx, y: s.y + dy, w: s.w, h: s.h, rotation: s.rotation };
  }
  if (s.type === 'polygon') {
    return { type: 'polygon', points: s.points.map((p) => ({ x: round(p.x + dx), y: round(p.y + dy) })) };
  }
  return { type: 'circle', x: s.x + dx, y: s.y + dy, r: s.r };
}

// Does this Effect render right now? Hidden shows nowhere; a DM-only Effect
// shows on the DM View but never reaches the Viewer (the universal Object rule,
// ADR-0019). An Effect has no On/Off — visible/shared are its only gates.
// Takes the whole Object (common axes + geometry).
export function effectShows(object, { onViewer = false } = {}) {
  if (!object || typeof object !== 'object') return false;
  if (object.visible === false) return false;
  return onViewer ? object.shared === true : true;
}

// The radial gradient the placeholder glow paints with, as fraction-of-radius
// stops with the alpha the effect's colour is drawn at. The plateau runs to
// (1 - feather) of the radius at full glow alpha, then fades linearly to
// nothing at the edge — the same soft-inset envelope a Light's falloff
// describes (light.js lightGradientStops), so the feather the DM tunes is
// exactly the feather players see. `feather` 1 fades straight from the centre;
// the edge alpha is always 0, so a region is a soft wash, never a hard clip.
export function effectGlowStops(effect) {
  const e = normalizeEffect(effect);
  // Never a hard clip (ADR-0019): even at feather 0 the painted edge fades over
  // MIN_EFFECT_FEATHER, so a region never shows a cut line. The stored feather
  // stays honest; only the gradient is floored.
  const feather = Math.max(MIN_EFFECT_FEATHER, e.feather);
  const plateau = 1 - feather;
  const stops = [{ at: 0, alpha: EFFECT_GLOW_ALPHA }];
  if (plateau > 0) stops.push({ at: plateau, alpha: EFFECT_GLOW_ALPHA });
  stops.push({ at: 1, alpha: 0 });
  return stops;
}

// --- the arcane shimmer (the flagship kind, ADR-0019 / #99) ------------------
//
// The animated arcane field: a faint runic glow, a set of slowly orbiting
// glints, and drifting arcane dust — all authored in the pure core so DM and
// Viewer paint the *same rig* out of the same settings, then run it on their own
// local clocks (never synced, ADR-0009). Kept here (Seam A) so the shimmer's
// shape is unit-testable without a canvas: arcaneField is a pure function of the
// Effect and a time, and the browser glue (effect-canvas.js) only draws what it
// returns.
//
// Particles live in the **unit disk** — coordinates in [-1, 1] as a fraction of
// the region's radius, centred on the region — so the renderer maps them to
// buffer pixels by the same Scene-Space scale the glow uses, at any zoom. Their
// alpha already folds in the feather envelope, so a glint riding the rim fades
// with the edge instead of popping as a hard dot (the "never a hard clip"
// guarantee, extended to the particles).

const TAU = Math.PI * 2;

// The glint and dust population sizes scale with `density` (0..1): a sparse
// field is a few lonely motes, a dense one a busy shimmer. Counts are stable
// across time — particles drift, they never spawn or die mid-animation, so the
// look never flickers in headcount.
const GLINT_MIN = 3;
const GLINT_MAX = 14;
const DUST_MIN = 8;
const DUST_MAX = 48;

// Base sizes as a fraction of the region radius, and base alphas — glints are
// the bright sparkle (painted additively by the glue, so overlaps read hot),
// dust the dim underwash.
const GLINT_SIZE = 0.06;
const DUST_SIZE = 0.03;
const GLINT_ALPHA = 0.9;
const DUST_ALPHA = 0.5;

// The base per-second rates (before the speed dial scales them). Deliberately
// slow: arcane is a brooding atmosphere, not a fireworks display — a glint takes
// the better part of a minute to lap its orbit at half speed.
const GLINT_ORBIT_RATE = 0.35; // radians-ish per second, times the glint's own ω
const GLINT_TWINKLE_RATE = 0.6;
const DUST_DRIFT_RATE = 0.06; // disk-fractions per second, times the mote's own drift
const DUST_TWINKLE_RATE = 0.4;
const GLOW_BREATHE_RATE = 0.15; // the runic glow's slow swell

// The one speed dial (0..1) scales every rate: 0 runs at a quarter of the base,
// 1 at double — a sleepy ward to an eager rift. Mirrors light.js's `rate`: it
// trusts an already-normalised speed (every `*Field` passes e.speed), so all the
// atmospheres — arcane, embers, mist — share one felt sense of "speed".
function rate(speed, base) {
  return base * (0.25 + 1.75 * speed);
}

// A tiny deterministic PRNG seeded from a string (the Effect's id), returning a
// stream of floats in [0, 1). So the whole particle rig — orbit radii, phases,
// drift angles — is fixed by the region's identity: DM and Viewer generate the
// identical field, and two regions shimmer out of unison (the light.js
// per-object phase idea, widened to a full stream). mulberry32 over a murmur3
// seed: cheap, and it avalanches ids that differ only in their last character.
function seededRandom(id) {
  const s = String(id ?? '');
  let h = 1779033703;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The feather envelope at `frac` of the radius (0 centre, 1 rim): 1 across the
// plateau, then a linear fade to 0 over the feather band — the pointwise form of
// effectGlowStops, so a particle's edge fade matches the glow's exactly. Floored
// at MIN_EFFECT_FEATHER like the glow (never a hard clip).
function featherEnvelope(frac, feather) {
  const f = Math.max(MIN_EFFECT_FEATHER, feather);
  const plateau = 1 - f;
  if (frac <= plateau) return 1;
  if (f <= 0) return 0;
  return Math.max(0, 1 - (frac - plateau) / f);
}

// Wrap a coordinate back into [-1, 1) so a drifting mote that leaves one edge
// re-enters the opposite one — a seamless current, no reservoir to exhaust.
function wrapUnit(v) {
  return (((v + 1) % 2) + 2) % 2 - 1;
}

// Population size at `density` (already 0..1 off normalizeEffect), between a
// min and max — a sparse field to a busy one.
function countFor(density, min, max) {
  return min + Math.round(density * (max - min));
}

// Does this Effect shimmer on a clock? Static kinds must cost zero per-frame
// work — the DM and Viewer render loops read this to switch themselves off, the
// lightAnimates idiom. Takes the whole Object (its `kind` is on the geometry
// slice normalizeEffect owns).
export function effectAnimates(effect) {
  return EFFECT_ANIMATED_KINDS.includes(normalizeEffect(effect).kind);
}

// Evaluate the arcane field at `seconds` on the local clock — the frame the
// canvas paints. `seconds` null (or non-finite) is the **still field**: the
// frozen t=0 frame, a real intended visual for reduced motion (ADR-0019), not a
// blank placeholder. Returns the runic glow's stops (breathing) plus the glint
// and dust particle sets in unit-disk coordinates with feather-folded alphas.
// A pure function of (effect, seconds) — same inputs, same field — so it is both
// testable and safe to run on two unsynced clocks.
export function arcaneField(effect, seconds) {
  const e = normalizeEffect(effect);
  const t = Number.isFinite(seconds) ? seconds : 0;
  const rand = seededRandom(e.id);

  // The runic glow: the feathered wash, swelling gently so the region breathes
  // rather than sitting inert. sin(0)=0 at the still frame, a calm mid-glow.
  const breathe = 0.85 + 0.15 * Math.sin(TAU * rate(e.speed, GLOW_BREATHE_RATE) * t);
  const glowStops = effectGlowStops(e).map((s) => ({ at: s.at, alpha: s.alpha * breathe }));

  const glints = [];
  const glintCount = countFor(e.density, GLINT_MIN, GLINT_MAX);
  for (let i = 0; i < glintCount; i++) {
    const rho = 0.18 + rand() * 0.72; // orbit radius, fraction of the region
    const theta0 = rand() * TAU;
    const dir = rand() < 0.5 ? -1 : 1; // some glints orbit each way — organic, not a carousel
    const omega = 0.15 + rand() * 0.35;
    const twPhase = rand();
    const twRate = 0.3 + rand() * 0.5;
    const sizeBase = GLINT_SIZE * (0.7 + rand() * 0.6);
    const theta = theta0 + dir * omega * rate(e.speed, GLINT_ORBIT_RATE) * t;
    const twinkle = 0.5 + 0.5 * Math.sin(TAU * (twRate * rate(e.speed, GLINT_TWINKLE_RATE) * t + twPhase));
    glints.push({
      x: rho * Math.cos(theta),
      y: rho * Math.sin(theta),
      size: sizeBase * (0.75 + 0.5 * twinkle),
      alpha: GLINT_ALPHA * (0.35 + 0.65 * twinkle) * featherEnvelope(rho, e.feather),
    });
  }

  const dust = [];
  const dustCount = countFor(e.density, DUST_MIN, DUST_MAX);
  for (let i = 0; i < dustCount; i++) {
    const x0 = rand() * 2 - 1;
    const y0 = rand() * 2 - 1;
    const driftA = rand() * TAU;
    const driftRate = 0.02 + rand() * 0.05;
    const twPhase = rand();
    const twRate = 0.2 + rand() * 0.4;
    const sizeBase = DUST_SIZE * (0.6 + rand() * 0.8);
    const adv = driftRate * rate(e.speed, DUST_DRIFT_RATE) * t;
    const x = wrapUnit(x0 + Math.cos(driftA) * adv);
    const y = wrapUnit(y0 + Math.sin(driftA) * adv);
    const dist = Math.hypot(x, y);
    const twinkle = 0.5 + 0.5 * Math.sin(TAU * (twRate * rate(e.speed, DUST_TWINKLE_RATE) * t + twPhase));
    // A mote wandering outside the disk is simply dark this frame (the wrap
    // brings it back); the feather fades the rest so it never pops at the rim.
    const alpha = dist <= 1 ? DUST_ALPHA * (0.25 + 0.75 * twinkle) * featherEnvelope(dist, e.feather) : 0;
    dust.push({ x, y, size: sizeBase, alpha });
  }

  return { glowStops, glints, dust };
}

// --- ember drift (the second kind, ADR-0019 / #102) --------------------------
//
// The embers field: glowing motes rising through a gentle warm bloom — sparks
// lifting off a fire, not orbiting glints. It rides the exact same rails as the
// arcane shimmer (a pure function of the Effect and a time, unit-disk
// coordinates, feather-folded alphas, still at `seconds` null for reduced
// motion) and returns the same `{ glowStops, glints, dust }` shape, so the
// renderer paints it with no new code — the whole point of the effect library
// expanding cheaply. The motes climb (screen-up is toward −y), sway a little as
// they rise, wrap from the top back to the bottom (a seamless updraft), and COOL
// as they climb — brightest low where they are born, fading near the top — so
// the field reads as embers, not a rising starfield. Bright sparks ride the
// `glints` slot (painted additively → hot cores); a dim, slow ember bed rides
// the `dust` slot for a warm underwash.

// Spark and bed population sizes scale with density; sizes are fractions of the
// region radius, alphas the base brightness. Slow, brooding rates like arcane.
const EMBER_MIN = 6;
const EMBER_MAX = 40;
const EMBER_BED_MIN = 4;
const EMBER_BED_MAX = 20;
const EMBER_SIZE = 0.04;
const EMBER_BED_SIZE = 0.05;
const EMBER_ALPHA = 0.9;
const EMBER_BED_ALPHA = 0.35;
const EMBER_RISE_RATE = 0.12; // disk-fractions per second, times the mote's own climb
const EMBER_SWAY_RATE = 0.5;
const EMBER_TWINKLE_RATE = 0.5;

// The vertical cool-off: a mote at the bottom of the disk (y = +1) burns full,
// one at the top (y = −1) has all but died — (1 + y) / 2. Combined with the wrap,
// a mote fades out as it reaches the top and is reborn (already dim) at the
// bottom, so the loop never pops.
function riseCool(y) {
  return (1 + y) / 2;
}

// Evaluate the ember field at `seconds` on the local clock (null → the still
// frame, t=0, a real reduced-motion visual). Pure in (effect, seconds), like
// arcaneField.
export function embersField(effect, seconds) {
  const e = normalizeEffect(effect);
  const t = Number.isFinite(seconds) ? seconds : 0;
  const rand = seededRandom(e.id);

  // The warm bloom: the feathered wash breathing gently, so the region glows
  // rather than sitting inert. sin(0)=0 at the still frame — a calm mid-glow.
  const breathe = 0.85 + 0.15 * Math.sin(TAU * rate(e.speed, GLOW_BREATHE_RATE) * t);
  const glowStops = effectGlowStops(e).map((s) => ({ at: s.at, alpha: s.alpha * breathe }));

  const glints = [];
  const glintCount = countFor(e.density, EMBER_MIN, EMBER_MAX);
  for (let i = 0; i < glintCount; i++) {
    const x0 = rand() * 2 - 1;
    const y0 = rand() * 2 - 1;
    const climb = 0.6 + rand() * 0.8; // each spark rises at its own pace
    const swayAmp = 0.04 + rand() * 0.08; // a gentle horizontal waver
    const swayPhase = rand();
    const swayRate = 0.5 + rand() * 0.8;
    const twPhase = rand();
    const twRate = 0.4 + rand() * 0.6;
    const sizeBase = EMBER_SIZE * (0.7 + rand() * 0.7);
    const y = wrapUnit(y0 - climb * rate(e.speed, EMBER_RISE_RATE) * t); // −y ⇒ up the screen
    const x = x0 + swayAmp * Math.sin(TAU * (swayRate * rate(e.speed, EMBER_SWAY_RATE) * t + swayPhase));
    const dist = Math.hypot(x, y);
    const twinkle = 0.5 + 0.5 * Math.sin(TAU * (twRate * rate(e.speed, EMBER_TWINKLE_RATE) * t + twPhase));
    // A spark swaying outside the disk is dark this frame (the wrap and the
    // feather bring it home); otherwise it burns, cooling as it climbs.
    const alpha = dist <= 1 ? EMBER_ALPHA * (0.3 + 0.7 * twinkle) * riseCool(y) * featherEnvelope(dist, e.feather) : 0;
    glints.push({ x, y, size: sizeBase, alpha });
  }

  const dust = [];
  const bedCount = countFor(e.density, EMBER_BED_MIN, EMBER_BED_MAX);
  for (let i = 0; i < bedCount; i++) {
    const x0 = rand() * 2 - 1;
    const y0 = rand() * 2 - 1;
    const climb = 0.2 + rand() * 0.4; // the bed rises slower than the sparks
    const twPhase = rand();
    const twRate = 0.2 + rand() * 0.3;
    const sizeBase = EMBER_BED_SIZE * (0.7 + rand() * 0.6);
    const y = wrapUnit(y0 - climb * rate(e.speed, EMBER_RISE_RATE) * t);
    const dist = Math.hypot(x0, y);
    const twinkle = 0.5 + 0.5 * Math.sin(TAU * (twRate * rate(e.speed, EMBER_TWINKLE_RATE) * t + twPhase));
    const alpha = dist <= 1 ? EMBER_BED_ALPHA * (0.4 + 0.6 * twinkle) * riseCool(y) * featherEnvelope(dist, e.feather) : 0;
    dust.push({ x: x0, y, size: sizeBase, alpha });
  }

  return { glowStops, glints, dust };
}

// --- mist drift (a cool third kind, ADR-0019) --------------------------------
//
// The mist field: slow, large, faint banks drifting sideways — a cool haze, the
// counterpoint to the ember updraft. Same rails again (pure, unit-disk, still at
// null). All motes ride the `dust` slot (no bright sparks — mist has no hot
// cores), painted as big soft blobs at low alpha; `glints` is empty. The wash is
// faint and even. Reduced motion freezes it to a still bank.
const MIST_MIN = 5;
const MIST_MAX = 22;
const MIST_SIZE = 0.28; // large soft banks
const MIST_ALPHA = 0.22; // faint
const MIST_DRIFT_RATE = 0.03;

export function mistField(effect, seconds) {
  const e = normalizeEffect(effect);
  const t = Number.isFinite(seconds) ? seconds : 0;
  const rand = seededRandom(e.id);

  // A faint, slow-breathing even wash — dimmer than the arcane/ember bloom.
  const breathe = 0.9 + 0.1 * Math.sin(TAU * rate(e.speed, GLOW_BREATHE_RATE) * t);
  const glowStops = effectGlowStops(e).map((s) => ({ at: s.at, alpha: s.alpha * breathe * 0.8 }));

  const dust = [];
  const count = countFor(e.density, MIST_MIN, MIST_MAX);
  for (let i = 0; i < count; i++) {
    const x0 = rand() * 2 - 1;
    const y0 = rand() * 2 - 1;
    const driftA = rand() * TAU;
    const drift = 0.4 + rand() * 0.8;
    const twPhase = rand();
    const twRate = 0.15 + rand() * 0.25;
    const sizeBase = MIST_SIZE * (0.7 + rand() * 0.7);
    const adv = drift * rate(e.speed, MIST_DRIFT_RATE) * t;
    // Drifts mostly sideways (the vertical component is halved) — banks rolling
    // across the region, not billowing.
    const x = wrapUnit(x0 + Math.cos(driftA) * adv);
    const y = wrapUnit(y0 + Math.sin(driftA) * adv * 0.4);
    const dist = Math.hypot(x, y);
    const twinkle = 0.6 + 0.4 * Math.sin(TAU * (twRate * rate(e.speed, DUST_TWINKLE_RATE) * t + twPhase));
    const alpha = dist <= 1 ? MIST_ALPHA * twinkle * featherEnvelope(dist, e.feather) : 0;
    dust.push({ x, y, size: sizeBase, alpha });
  }

  return { glowStops, glints: [], dust };
}

// The animated field for an Effect at `seconds` on the local clock — the frame
// the canvas paints, dispatched by `kind` off the registry. Returns the
// `{ glowStops, glints, dust }` shape every animated kind shares, or null for a
// still kind (`field: null`, e.g. `glow`), which paints its steady placeholder
// glow instead (the renderer gates on effectAnimates first, so null is a
// belt-and-braces guard). No per-kind switch to touch: a new kind's field is
// wired the moment its EFFECT_KIND_SPECS entry names its `*Field`.
export function effectField(effect, seconds) {
  const e = normalizeEffect(effect);
  const field = EFFECT_KIND_SPECS[e.kind]?.field;
  return field ? field(e, seconds) : null;
}
