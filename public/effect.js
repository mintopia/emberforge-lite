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

// The published effect varieties. `arcane` is the flagship — a slow shimmer of
// orbiting glints, a faint runic glow and drifting arcane dust (arcaneField,
// below). Further kinds (embers, mist, …) ride the same rails without touching
// the model.
export const EFFECT_KINDS = ['arcane'];
// The kinds that shimmer on a clock, so the render loops know when to run one
// (effectAnimates) and when a Scene costs zero per-frame work. A still kind
// (none yet) would simply be absent here and paint its placeholder glow.
export const EFFECT_ANIMATED_KINDS = ['arcane'];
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
// trusts an already-normalised speed (arcaneField's only caller passes e.speed),
// so the two atmospheres share one felt sense of "speed".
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
