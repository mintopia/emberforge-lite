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

// The published effect varieties. `arcane` is the flagship (a slow shimmer of
// glints, runic glow and drifting dust — animated in #99); this slice paints
// every kind as the same static placeholder glow. Further kinds (embers, mist,
// …) ride the same rails without touching the model.
export const EFFECT_KINDS = ['arcane'];
// The shape varieties. Circle is wired now; rect/polygon extend the normaliser
// and the renderer later (#101 / #100).
export const EFFECT_SHAPE_TYPES = ['circle'];

export const DEFAULT_EFFECT_KIND = 'arcane';
export const DEFAULT_EFFECT_COLOR = '#7c4dff'; // an arcane violet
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

// Coerce an Effect's `shape` into a valid stored region. Circle is the only
// shape this slice paints; an unknown or missing type coerces to a circle so a
// stray message can never yield a region the renderer can't clip to. rect and
// polygon add their own branches here later (#101 / #100), keying on `type`.
function normalizeShape(s) {
  const o = s && typeof s === 'object' ? s : {};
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

// The characteristic Scene-Space size of an Effect's region — a circle's
// radius — the number the emptiness gate reads (a zero-size region is nothing,
// refused at add/update like a shapeless Wall). rect/polygon report their own
// size here later.
export function effectShapePixels(effect) {
  const e = normalizeEffect(effect);
  return e.shape.r;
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
