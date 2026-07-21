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
// disc, 1 = fading from the centre). `lit` is the Light-specific Lit/Doused
// toggle, deliberately distinct from the common `visible` axis: a Doused Light
// keeps its DM-View marker but emits nothing anywhere (ADR-0009).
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

// Does this Light contribute illumination right now? Doused or Hidden emits
// nothing anywhere; a DM-only Light illuminates the DM View but never the
// Viewer (ADR-0009). Takes the whole Object (common axes + geometry).
export function lightEmits(object, { onViewer = false } = {}) {
  if (!object || typeof object !== 'object') return false;
  if (object.visible === false || object.lit === false) return false;
  return onViewer ? object.shared === true : true;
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
