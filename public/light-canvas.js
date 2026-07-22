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
  ctx.globalCompositeOperation = 'source-over';
  if (exempt) ctx.drawImage(exempt, 0, 0, buf.w, buf.h);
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
