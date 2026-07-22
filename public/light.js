// The pure Light core (Seam A). No DOM, no network, no disk — just the shape of
// a placed Light's emission, the Scene's Ambient Light, and the gradient both
// windows paint a light with, so the glow the DM tunes and the glow players see
// can never diverge (ADR-0005, ADR-0009).
//
// A Light is an Object (ADR-0007) whose geometry slice is:
//   { x, y, color, intensity, radius, falloff, lit, flicker, animation, speed }
// `x`/`y` sit in Scene-Space pixels but `radius` is real-world feet read through
// the Grid scale — a torch is "20 ft" in the table's language, and re-scaling
// the Grid re-scales every light with the map. `falloff` is a softness: the
// fraction of the radius over which the glow fades to nothing (0 = hard-edged
// disc, 1 = fading from the centre). `lit` is the Light-specific On/Off
// toggle, deliberately distinct from the common `visible` axis: a Light that
// is off keeps its DM-View marker but emits nothing anywhere (ADR-0009).
//
// The Ambient Light is per Scene: { level, color } — the light every point
// receives before placed Lights are counted. Illumination is additive per
// colour channel, clamped at full, then multiplied over the map's native
// pixels, so lighting darkens or tints but never brightens past the map
// (ADR-0009). The compositing itself lives in the canvas glue (ticket 02);
// this module owns the numbers it paints with.

import { feetToPixels } from './grid.js';

export const LIGHT_ANIMATIONS = ['none', 'pulse', 'ripple', 'wave', 'colour-wave'];

export const DEFAULT_LIGHT_COLOR = '#ffffff';
export const DEFAULT_LIGHT_RADIUS_FT = 20; // the rulebook torch
export const DEFAULT_LIGHT_FALLOFF = 0.5; // a soft-edged pool, half plateau half fade
export const DEFAULT_AMBIENT = { level: 1, color: '#ffffff' }; // fully lit — lighting is opt-in
const MIN_RADIUS_FT = 1; // below a foot a light is an invisible, unpickable point

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

// Preset rigs — the table's vocabulary for a light, one click instead of six
// knobs. Each is a complete emission slice (colour, intensity, radius-in-feet,
// falloff, flicker, animation, speed), so applying one fully replaces whatever
// was dialled in before. Radii follow the rulebook where one exists (candle 5,
// torch 20, lamp 15, hooded lantern 30).
export const LIGHT_PRESETS = [
  { id: 'candle', label: 'Candle', color: '#ffd08a', intensity: 0.65, radius: 5, falloff: 0.6, flicker: true, animation: 'none', speed: 0.5 },
  { id: 'torch', label: 'Torch', color: '#ff9a3c', intensity: 1, radius: 20, falloff: 0.5, flicker: true, animation: 'none', speed: 0.5 },
  { id: 'lamp', label: 'Lamp', color: '#ffc46b', intensity: 0.9, radius: 15, falloff: 0.4, flicker: false, animation: 'none', speed: 0.5 },
  { id: 'lantern', label: 'Lantern', color: '#ffd08a', intensity: 1, radius: 30, falloff: 0.5, flicker: false, animation: 'none', speed: 0.5 },
  { id: 'campfire', label: 'Campfire', color: '#ff7a2f', intensity: 1, radius: 25, falloff: 0.65, flicker: true, animation: 'none', speed: 0.6 },
  { id: 'moonbeam', label: 'Moonbeam', color: '#9fc4ff', intensity: 0.6, radius: 15, falloff: 0.7, flicker: false, animation: 'none', speed: 0.5 },
];

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function unit(value, fallback) {
  return Math.max(0, Math.min(1, num(value, fallback)));
}

function hex(value, fallback) {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value.toLowerCase() : fallback;
}

// Coerce a Light's geometry slice into a valid stored shape — the single gate
// every stored or rendered Light passes through (the common visible/shared/
// locked axes are owned by objects.js). Junk falls back field by field, like
// the other shape cores.
export function normalizeLight(l) {
  const o = l && typeof l === 'object' ? l : {};
  return {
    id: o.id,
    x: num(o.x, 0),
    y: num(o.y, 0),
    color: hex(o.color, DEFAULT_LIGHT_COLOR),
    intensity: unit(o.intensity, 1),
    radius: Math.max(MIN_RADIUS_FT, num(o.radius, DEFAULT_LIGHT_RADIUS_FT)),
    falloff: unit(o.falloff, DEFAULT_LIGHT_FALLOFF),
    lit: o.lit !== false,
    flicker: o.flicker === true,
    animation: LIGHT_ANIMATIONS.includes(o.animation) ? o.animation : 'none',
    speed: unit(o.speed, 0.5),
  };
}

// The Ambient Light gate. A Scene that predates lighting has no `lighting`
// field at all — it reads as the default (level 1, white), which renders
// pixel-identically to no lighting, so upgrading never changes a saved Scene.
export function normalizeLighting(l) {
  const o = l && typeof l === 'object' ? l : {};
  return {
    level: unit(o.level, DEFAULT_AMBIENT.level),
    color: hex(o.color, DEFAULT_AMBIENT.color),
  };
}

export function defaultLighting() {
  return { ...DEFAULT_AMBIENT };
}

// A Light's reach in Scene-Space pixels — the one place feet become pixels for
// lights, via the same Grid scale Measurements read (grid.js).
export function lightRadiusPixels(grid, light) {
  return feetToPixels(grid, normalizeLight(light).radius);
}

// Does this Light contribute illumination right now? Off or Hidden emits
// nothing anywhere; a DM-only Light illuminates the DM View but never the
// Viewer (ADR-0009). Takes the whole Object (common axes + geometry).
export function lightEmits(object, { onViewer = false } = {}) {
  if (!object || typeof object !== 'object') return false;
  if (object.visible === false || object.lit === false) return false;
  return onViewer ? object.shared === true : true;
}

// A gated colour's channels, 0..255 — the numbers the illumination buffer is
// filled and blended with. Junk reads as the default light colour (white).
export function hexToRgb(color) {
  const c = hex(color, DEFAULT_LIGHT_COLOR);
  return {
    r: parseInt(c.slice(1, 3), 16),
    g: parseInt(c.slice(3, 5), 16),
    b: parseInt(c.slice(5, 7), 16),
  };
}

// How a Scene's stack splits around the lighting canvas — the exemption matrix
// (ADR-0009), shared by both windows so the DM and the players always agree on
// what darkens. Below the Fog layer: overlays (and any Text/Drawing opted in
// via litBy) render under the lighting canvas and darken; Measurements and
// exempt Text/Drawings render over it at full signal strength. Objects above
// the Fog layer float over fog, and fog sits above lighting, so they escape
// darkening entirely. Lights paint no stack pixels of their own — their glow
// lives in the lighting buffer, and the DM-View marker is chrome, not content.
// (The fog check is inlined rather than imported from objects.js, which
// imports this module.)
export function partitionForLighting(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const lit = [];
  const unlit = [];
  const aboveFog = [];
  let afterFog = false;
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'fog' || o.id === 'fog') {
      afterFog = true;
      continue;
    }
    // A Light paints no stack pixels — its glow lives in the lighting buffer.
    // A Token is the same: its chip is DM-View chrome (its own marker layer,
    // never the Viewer), and its embedded light joins the buffer via
    // lightEmitters (token.js), so it darkens nothing and floats nowhere here.
    if (o.type === 'light' || o.type === 'token') continue;
    if (afterFog) aboveFog.push(o);
    else if (o.type === 'overlay' || ((o.type === 'text' || o.type === 'drawing') && o.litBy === true)) lit.push(o);
    else unlit.push(o);
  }
  return { lit, unlit, aboveFog };
}

// Is this Scene's lighting an identity? At full Level with a white Colour the
// clamped-additive illumination is 1 everywhere — placed Lights have no
// headroom to show in — and multiplying by 1 changes nothing, so both windows
// skip the buffer entirely. This is also the upgrade guarantee: a pre-lighting
// Scene reads as exactly this and renders pixel-identically (ADR-0009).
export function lightingIdle(lighting) {
  const amb = normalizeLighting(lighting);
  return amb.level >= 1 && amb.color === '#ffffff';
}

// The radial gradient a light paints with, as fraction-of-radius stops with the
// alpha the light's colour is drawn at. The plateau runs to (1 - falloff) of
// the radius at full intensity, then fades linearly to nothing at the edge;
// falloff 0 pins the fade to the rim (a hard-edged disc), falloff 1 fades from
// the centre. Both windows feed these straight into a canvas radial gradient,
// so the falloff the DM tunes is exactly the falloff players see.
export function lightGradientStops(light) {
  const l = normalizeLight(light);
  const plateau = 1 - l.falloff;
  const stops = [{ at: 0, alpha: l.intensity }];
  if (plateau > 0) stops.push({ at: plateau, alpha: l.intensity });
  stops.push({ at: 1, alpha: 0 });
  return stops;
}

// --- animation (ADR-0009) ----------------------------------------------------
//
// Everything below is a pure function of (light, seconds): both windows run
// their own local clock — frames are never synced over the WebSocket — and the
// same light at the same t evaluates identically, so the two screens drift only
// by their clocks, never in shape. Reduced motion is handled by the callers:
// they simply stop calling with a time, and the light holds its base values.

const TAU = Math.PI * 2;

// A stable per-light phase in [0, 1), hashed from its id, so a rig of torches
// flickers and breathes out of step instead of in eerie unison. The murmur3
// finalizer avalanches the bits — without it, ids differing in their last
// character land a thousandth apart and the rig moves as one.
function lightPhase(id) {
  let h = 0;
  const s = String(id ?? '');
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h % 997) / 997;
}

// The one speed dial (0..1) scales every effect's clock: 0 runs at a quarter
// of the base rate, 1 at double — slow embers to eager fire.
function rate(speed, base) {
  return base * (0.25 + 1.75 * speed);
}

// Does this Light need a clock at all? Static lights must cost zero per-frame
// work — the render loops use this to switch themselves off.
export function lightAnimates(light) {
  const l = normalizeLight(light);
  return l.flicker || l.animation !== 'none';
}

// The base alpha envelope at `frac` of the radius — the same plateau + linear
// fade lightGradientStops describes, sampled pointwise so ripple can modulate
// it along the radius.
function envelope(l, frac) {
  const plateau = 1 - l.falloff;
  if (frac <= plateau) return l.intensity;
  if (l.falloff <= 0) return 0;
  return l.intensity * Math.max(0, 1 - (frac - plateau) / l.falloff);
}

// Shift a colour's hue by `deg` around the wheel, keeping saturation and
// lightness — the colour-wave move. Minimal RGB↔HSL round trip, local so the
// core stays dependency-free.
function shiftHue(color, deg) {
  const { r, g, b } = hexToRgb(color);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const li = (max + min) / 2;
  const d = max - min;
  if (d === 0) return color; // achromatic — hue is meaningless, don't wobble grey
  const s = d / (1 - Math.abs(2 * li - 1));
  let h =
    max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  h = (((h * 60 + deg) % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * li - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = li - c / 2;
  const [r2, g2, b2] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const to = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${to(r2)}${to(g2)}${to(b2)}`;
}

// Evaluate a Light at `seconds` on the local clock: the frame the compositor
// paints. Returns the light's effective { intensity, radius, color } plus, for
// ripple, a full stops override (rings sweeping outward through the falloff
// envelope) and, for wave, the directional-band parameters the canvas glue
// erases with. With no flicker and no animation it returns the base values —
// callers may skip it entirely for static lights (lightAnimates).
export function lightAtTime(light, seconds) {
  const l = normalizeLight(light);
  const t = Number.isFinite(seconds) ? seconds : 0;
  const phase = lightPhase(l.id);
  let intensity = l.intensity;
  let radius = l.radius;
  let color = l.color;
  let stops = null;
  let wave = null;
  if (l.flicker) {
    // Smooth pseudo-noise: three incommensurate sines, per-light phase — reads
    // as fire, never as a strobe. Dips intensity up to ~22% and breathes the
    // radius a touch.
    const s = rate(l.speed, 7);
    const n =
      (Math.sin(TAU * (t * s * 0.1 + phase)) +
        Math.sin(TAU * (t * s * 0.173 + phase * 2.1)) +
        Math.sin(TAU * (t * s * 0.041 + phase * 3.7))) /
      3; // -1..1, mostly mid
    intensity *= 1 - 0.22 * (0.5 + n / 2);
    radius *= 1 - 0.05 * (0.5 - n / 2);
  }
  if (l.animation === 'pulse') {
    // The light breathes: a slow swell of intensity and, slightly, radius.
    const w = 0.5 + 0.5 * Math.sin(TAU * (t * rate(l.speed, 0.4) + phase));
    intensity *= 0.7 + 0.3 * w;
    radius *= 0.92 + 0.08 * w;
  } else if (l.animation === 'colour-wave') {
    // The hue laps the whole wheel, returning to the base colour each cycle
    // (~9 s at half speed) — saturation and lightness stay the light's own.
    const lap = (t * rate(l.speed, 0.1) + phase) % 1;
    color = shiftHue(color, 360 * lap);
  } else if (l.animation === 'ripple') {
    // Rings of brightness radiate outward: the falloff envelope, modulated by
    // a sine travelling along the radius, sampled into a dense stop list.
    const rings = 3;
    const offset = t * rate(l.speed, 0.5) + phase;
    const depth = 0.35;
    const samples = 24;
    stops = [];
    for (let i = 0; i <= samples; i++) {
      const frac = i / samples;
      const mod = 1 - depth / 2 + (depth / 2) * Math.sin(TAU * (frac * rings - offset));
      stops.push({ at: frac, alpha: Math.max(0, Math.min(1, envelope({ ...l, intensity }, frac) * mod)) });
    }
  } else if (l.animation === 'wave') {
    // Brightness sweeps across the lit area directionally — soft dark bands
    // drifting through the glow, like light through moving canopy. The bands
    // are erased by the canvas glue; the angle is the light's own (stable).
    wave = {
      angle: phase * TAU,
      phase: (t * rate(l.speed, 0.35) + phase) % 1,
      wavelength: 0.9, // as a fraction of the light's diameter
      depth: 0.35,
    };
  }
  return { ...l, intensity, radius, color, stops, wave };
}
