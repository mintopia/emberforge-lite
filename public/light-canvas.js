// Browser glue between the pure Light core (light.js) and the canvas the
// illumination is composited with. Kept apart from light.js so that module
// stays DOM-free and unit-testable (Seam A); everything here needs a
// document/canvas and only runs in the browser. Shared by the DM View (which
// floors the darkness so the map stays workable) and the Viewer (which renders
// it at full strength), so the compositing lives in one place — the fog-canvas
// split, applied to lighting (ADR-0009).
//
// The buffer holds the illumination itself: filled with the Ambient Light
// (Colour × Level), then every contributing Light's radial gradient drawn
// additively ('lighter' — per-channel sum, clamped at full, exactly the
// ADR-0009 model). The stage then multiplies the buffer over the map content
// (CSS mix-blend-mode on the canvas / SVG image), so lighting darkens or tints
// but can never brighten past the native pixels. Like the fog mask (ADR-0003)
// the buffer is reduced-resolution — gradients don't need native-res pixels —
// and CSS scales it up smoothly.

import {
  normalizeLighting,
  normalizeLight,
  lightEmits,
  lightGradientStops,
  lightRadiusPixels,
  lightAnimates,
  lightAtTime,
  hexToRgb,
} from './light.js';
import { visibilityPolygon } from './wall.js';
import { AMBIENT_LIT_THRESHOLD } from './vision.js';

const TAU = Math.PI * 2;

// Two display styles, one datum (the FOG_DM_STYLE / FOG_VIEWER_STYLE idiom):
// the Viewer's darkness is honest (Level 0 is pitch black), the DM View's is
// floored so unlit ground never drops below a workable brightness — "prep
// through it". The floor is achromatic so it dims without recolouring.
export const LIGHT_VIEWER_STYLE = { floor: 0 };
export const LIGHT_DM_STYLE = { floor: 0.35 };

// The buffer's longest side. Illumination is all soft gradients, so this is
// plenty; a Scene smaller than the cap just uses its own pixels.
const MAX_BUFFER = 512;

export function lightBufferSize(background) {
  const w = Math.max(1, background?.w | 0);
  const h = Math.max(1, background?.h | 0);
  const scale = Math.min(1, MAX_BUFFER / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

// Per-Light visibility polygons, memoised across frames: the solve re-runs
// only when the light moves or the blocking geometry changes (ticket 02) —
// never for the animation clock, whose frames change intensity, radius and
// colour but not position. Keyed by light id; the blocking-segment set is
// fingerprinted by its coordinates (`key`), cheap next to the solve itself.
const visCache = new Map();
function lightVisibility(id, x, y, segments, key, bounds) {
  const hit = visCache.get(id);
  if (hit && hit.x === x && hit.y === y && hit.key === key) return hit.poly;
  if (visCache.size > 256) visCache.clear(); // scenes come and go; never hoard
  const poly = visibilityPolygon({ x, y }, segments, bounds);
  visCache.set(id, { x, y, key, poly });
  return poly;
}

// Paint the Scene's illumination into `canvas` (resizing it to the buffer
// size). `onViewer` gates DM-only Lights out of the players' buffer;
// `fullStrength` is the DM's view-local preview toggle (ignore the floor and
// show the honest darkness). `t` is the local animation clock in seconds —
// null paints every light at its base values (the static frame, and the
// reduced-motion fallback). `blockers` is the Scene's blocking-segment list
// (wall.js blockingSegments): each light's glow is clipped to its visibility
// polygon, so walls throw hard shadows — the Ambient fill is painted before
// any clip and never blocked (a sealed room keeps its moonlight, ADR-0010).
// With no blockers no clip is ever set, so a wall-free Scene renders
// byte-identically to the pre-wall pipeline. A pure function of its arguments
// but for the visibility memo, which only ever skips recomputation — it can
// never change what a call paints.
// `exempt` (optional) is a canvas of the Explored-band lighting exemption
// (fog.js visionLightExemption drawn at mask resolution): composited over the
// finished buffer, its white cells lift the illumination back to identity so
// the Explored fog alone dims that ground — the Viewer's three-state memory.
// `darkvision` (optional) is the wall-clipped darkvision discs (vision.js
// darkvisionRegions, Player Vision on): each paints as a neutral grey glow so
// ground a Token sees in the dark is visible instead of pitch black. Grey and
// additive, so any real light wins — its colour and brightness simply add on
// top and the clamp does the rest (the greyscale drain of what remains is the
// separate saturation layer, paintDarkvisionDesat).
export function paintIllumination(
  canvas,
  {
    lighting,
    lights = [],
    grid,
    background,
    style = LIGHT_VIEWER_STYLE,
    fullStrength = false,
    onViewer = false,
    t = null,
    blockers = [],
    exempt = null,
    darkvision = [],
  },
) {
  const buf = lightBufferSize(background);
  if (canvas.width !== buf.w) canvas.width = buf.w;
  if (canvas.height !== buf.h) canvas.height = buf.h;
  const ctx = canvas.getContext('2d');
  const amb = normalizeLighting(lighting);
  const floor = fullStrength ? 0 : (style.floor ?? 0);
  const { r, g, b } = hexToRgb(amb.color);
  const ch = (c) => Math.round(Math.max(c * amb.level, floor * 255));
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = `rgb(${ch(r)}, ${ch(g)}, ${ch(b)})`;
  ctx.fillRect(0, 0, buf.w, buf.h);
  // Each contributing Light adds its glow on top of the ambient — 'lighter' is
  // the per-channel sum, and the canvas clamps at full (the ADR-0009 model).
  ctx.globalCompositeOperation = 'lighter';
  const sx = buf.w / (background?.w || 1);
  const sy = buf.h / (background?.h || 1);
  const segs = Array.isArray(blockers) ? blockers : [];
  // The blocking-segment fingerprint for the visibility memo — built once per
  // paint, so the per-frame cost with an unchanged scene is string comparison.
  const segsKey = segs.map((s) => `${s.a.x},${s.a.y},${s.b.x},${s.b.y}`).join(';');
  for (const o of lights) {
    if (!lightEmits(o, { onViewer })) continue;
    // The frame to paint: time-evaluated when a clock is running and this
    // light moves; the base light otherwise.
    const f = t != null && lightAnimates(o) ? lightAtTime(o, t) : normalizeLight(o);
    const radius = lightRadiusPixels(grid, f) * sx;
    if (!(radius > 0)) continue;
    if (segs.length) {
      // Hard shadows: the glow paints only inside the light's line of sight.
      // The polygon is bounded by the Scene rect, not the light's radius, so
      // radius animation (flicker, pulse) never invalidates the memo.
      const poly = lightVisibility(o.id, f.x, f.y, segs, segsKey, {
        x: 0,
        y: 0,
        w: background?.w || 1,
        h: background?.h || 1,
      });
      ctx.save();
      ctx.beginPath();
      poly.forEach((p, i) => (i ? ctx.lineTo(p.x * sx, p.y * sy) : ctx.moveTo(p.x * sx, p.y * sy)));
      ctx.closePath();
      ctx.clip();
      paintLight(ctx, f, f.x * sx, f.y * sy, radius);
      ctx.restore(); // drops the clip; the saved 'lighter' composite survives
    } else {
      paintLight(ctx, f, f.x * sx, f.y * sy, radius);
    }
  }
  // Darkvision paints last, still additive: a neutral grey pool per disc,
  // clipped to the Token's own sight polygon so walls block dark sight
  // exactly as they block light. Grey keeps the map's brightness honest
  // without tinting it; where a real light overlaps, its glow has already
  // summed in and reads brighter and in colour — light wins.
  for (const dv of darkvision) {
    const radius = dv.radius * sx;
    if (!(radius > 0)) continue;
    ctx.save();
    if (dv.poly) {
      ctx.beginPath();
      dv.poly.forEach((p, i) => (i ? ctx.lineTo(p.x * sx, p.y * sy) : ctx.moveTo(p.x * sx, p.y * sy)));
      ctx.closePath();
      ctx.clip();
    }
    const x = dv.x * sx;
    const y = dv.y * sy;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    for (const stop of DARKVISION_STOPS) gradient.addColorStop(stop.at, `rgba(255, 255, 255, ${stop.alpha})`);
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    ctx.restore();
  }
  // 'lighten' (per-channel max), not source-over: the exemption's white Explored
  // cells still lift the illumination to identity — max(L, 255) is 255, exactly
  // what painting white over produced — while its grey currently-visible cells
  // raise only the ground the live lighting leaves below the Explored
  // brightness (fog.js visionLightExemption), leaving every brighter pixel
  // untouched. Painting those over would wash the lighting out; max only floors
  // it. The buffer is opaque everywhere (the Ambient fill), so the blend is the
  // plain per-channel max the maths above assumes.
  ctx.globalCompositeOperation = exempt ? 'lighten' : 'source-over';
  if (exempt) ctx.drawImage(exempt, 0, 0, buf.w, buf.h);
  ctx.globalCompositeOperation = 'source-over';
}

// Darkvision's brightness envelope: a plateau dimmer than any real light at
// full intensity — dark sight reads as seeing, not as standing in torchlight —
// with a short fade at the rim (RAW darkvision is a hard range; a sliver of
// softness keeps the disc from reading as a cut-out).
const DARKVISION_ALPHA = 0.62;
const DARKVISION_STOPS = [
  { at: 0, alpha: DARKVISION_ALPHA },
  { at: 0.8, alpha: DARKVISION_ALPHA },
  { at: 1, alpha: 0 },
];

// The greyscale drain over darkvision ground — the other half of "darkvision
// works like light, but greyscale" (user ruling 2026-07-22). A grey layer the
// Viewer composites with mix-blend-mode:saturation over the lit map: grey has
// zero saturation, so wherever this layer is opaque the map beneath keeps its
// luminosity and loses its colour. Alpha is the darkvision envelope, then
// eroded wherever colour vision actually reaches — each emitting Light erases
// by its own gradient, and the Ambient Level erases uniformly as it climbs
// toward the lit threshold — so real light wins back the map's colour exactly
// where it wins brightness. Empty darkvision ⇒ a fully transparent layer.
export function paintDarkvisionDesat(
  canvas,
  { darkvision = [], lights = [], lighting, grid, background, onViewer = false, blockers = [] },
) {
  const buf = lightBufferSize(background);
  if (canvas.width !== buf.w) canvas.width = buf.w;
  if (canvas.height !== buf.h) canvas.height = buf.h;
  const ctx = canvas.getContext('2d');
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, buf.w, buf.h);
  if (!darkvision.length) return;
  const sx = buf.w / (background?.w || 1);
  const sy = buf.h / (background?.h || 1);
  for (const dv of darkvision) {
    const radius = dv.radius * sx;
    if (!(radius > 0)) continue;
    ctx.save();
    if (dv.poly) {
      ctx.beginPath();
      dv.poly.forEach((p, i) => (i ? ctx.lineTo(p.x * sx, p.y * sy) : ctx.moveTo(p.x * sx, p.y * sy)));
      ctx.closePath();
      ctx.clip();
    }
    const x = dv.x * sx;
    const y = dv.y * sy;
    // Full drain to the disc edge, no rim fade: the glow's own rim does the
    // dimming, and greyscaling already-black ground beyond it is a no-op —
    // while a fading drain would let the dimming rim bleed colour through.
    ctx.fillStyle = 'rgb(128, 128, 128)';
    ctx.beginPath();
    ctx.ellipse(x, y, radius, (dv.radius * sy), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Colour vision erodes the drain: each contributing Light erases by its own
  // (base, unanimated) gradient — a torch at full intensity restores colour
  // across its plateau, a dim candle only partly.
  ctx.globalCompositeOperation = 'destination-out';
  const segs = Array.isArray(blockers) ? blockers : [];
  const segsKey = segs.map((s) => `${s.a.x},${s.a.y},${s.b.x},${s.b.y}`).join(';');
  for (const o of lights) {
    if (!lightEmits(o, { onViewer })) continue;
    const f = normalizeLight(o);
    const radius = lightRadiusPixels(grid, f) * sx;
    if (!(radius > 0)) continue;
    if (segs.length) {
      const poly = lightVisibility(o.id, f.x, f.y, segs, segsKey, {
        x: 0,
        y: 0,
        w: background?.w || 1,
        h: background?.h || 1,
      });
      ctx.save();
      ctx.beginPath();
      poly.forEach((p, i) => (i ? ctx.lineTo(p.x * sx, p.y * sy) : ctx.moveTo(p.x * sx, p.y * sy)));
      ctx.closePath();
      ctx.clip();
      eraseLight(ctx, f, f.x * sx, f.y * sy, radius);
      ctx.restore();
    } else {
      eraseLight(ctx, f, f.x * sx, f.y * sy, radius);
    }
  }
  // Ambient colour erases uniformly: by the lit threshold the whole Scene
  // counts as seen in colour and the drain is gone entirely.
  const amb = normalizeLighting(lighting);
  const ambientColour = Math.min(1, amb.level / AMBIENT_LIT_THRESHOLD);
  if (ambientColour > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${ambientColour})`;
    ctx.fillRect(0, 0, buf.w, buf.h);
  }
  ctx.globalCompositeOperation = 'source-over';
}

// A light's erase pass in the desat layer (caller has set 'destination-out'):
// its own radial envelope, so colour returns exactly where the glow reaches.
function eraseLight(ctx, f, x, y, radius) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  for (const stop of lightGradientStops(f)) gradient.addColorStop(stop.at, `rgba(0, 0, 0, ${stop.alpha})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

// The desat layer as a data URL for the Viewer's SVG <image> (the
// illuminationDataURL idiom, its own warm canvas).
let desatCanvas = null;
export function darkvisionDesatDataURL(args) {
  if (!desatCanvas) desatCanvas = document.createElement('canvas');
  paintDarkvisionDesat(desatCanvas, args);
  return desatCanvas.toDataURL();
}

// One light's glow into the buffer (caller has set 'lighter'). A ripple frame
// carries its own stop list; a wave frame paints into a scratch canvas first
// so its drifting dark bands erase only this light's glow, never the scene's.
function paintLight(ctx, f, x, y, radius) {
  const c = hexToRgb(f.color);
  const stops = f.stops ?? lightGradientStops(f);
  if (!f.wave) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    for (const stop of stops) gradient.addColorStop(stop.at, `rgba(${c.r}, ${c.g}, ${c.b}, ${stop.alpha})`);
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    return;
  }
  const size = Math.ceil(radius * 2);
  if (size < 1) return;
  const tmp = scratchCanvas(size);
  const tctx = tmp.getContext('2d');
  tctx.globalCompositeOperation = 'source-over';
  tctx.clearRect(0, 0, size, size);
  const half = size / 2;
  const gradient = tctx.createRadialGradient(half, half, 0, half, half, radius);
  for (const stop of stops) gradient.addColorStop(stop.at, `rgba(${c.r}, ${c.g}, ${c.b}, ${stop.alpha})`);
  tctx.fillStyle = gradient;
  tctx.fillRect(0, 0, size, size);
  // The moving canopy: soft dark bands, perpendicular to the light's own
  // angle, erased out of the glow ('destination-out') and drifting with phase.
  const { angle, phase, wavelength, depth } = f.wave;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const band = tctx.createLinearGradient(half - dx * half, half - dy * half, half + dx * half, half + dy * half);
  const cycles = Math.max(1, 1 / wavelength);
  const steps = Math.ceil(cycles * 8);
  for (let i = 0; i <= steps; i++) {
    const fr = i / steps;
    const a = depth * (0.5 + 0.5 * Math.sin(TAU * (fr * cycles + phase)));
    band.addColorStop(fr, `rgba(0, 0, 0, ${a})`);
  }
  tctx.globalCompositeOperation = 'destination-out';
  tctx.fillStyle = band;
  tctx.fillRect(0, 0, size, size);
  // Source rect, not the whole scratch — it's kept oversized across frames.
  ctx.drawImage(tmp, 0, 0, size, size, x - radius, y - radius, size, size);
}

// Scratch canvas for the wave pass, kept warm across frames (a per-frame
// allocation at 24–60fps is pure GC churn).
let scratch = null;
function scratchCanvas(size) {
  if (!scratch) scratch = document.createElement('canvas');
  if (scratch.width < size) scratch.width = size;
  if (scratch.height < size) scratch.height = size;
  return scratch;
}

// The Viewer's lighting layer as a data URL for its SVG <image> — the same
// move the fog display makes. One module-level canvas kept warm: the animation
// loop re-encodes every frame, and a fresh canvas per call would be churn.
let urlCanvas = null;
export function illuminationDataURL(args) {
  if (!urlCanvas) urlCanvas = document.createElement('canvas');
  paintIllumination(urlCanvas, args);
  return urlCanvas.toDataURL();
}
