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
  hexToRgb,
} from './light.js';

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

// Paint the Scene's illumination into `canvas` (resizing it to the buffer
// size). `onViewer` gates DM-only Lights out of the players' buffer;
// `fullStrength` is the DM's view-local preview toggle (ignore the floor and
// show the honest darkness). Pure function of its arguments — the animation
// ticket re-calls it with time-evaluated lights.
export function paintIllumination(
  canvas,
  { lighting, lights = [], grid, background, style = LIGHT_VIEWER_STYLE, fullStrength = false, onViewer = false },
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
  for (const o of lights) {
    if (!lightEmits(o, { onViewer })) continue;
    const l = normalizeLight(o);
    const radius = lightRadiusPixels(grid, l) * sx;
    if (!(radius > 0)) continue;
    const x = l.x * sx;
    const y = l.y * sy;
    const c = hexToRgb(l.color);
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    for (const stop of lightGradientStops(l)) {
      gradient.addColorStop(stop.at, `rgba(${c.r}, ${c.g}, ${c.b}, ${stop.alpha})`);
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  ctx.globalCompositeOperation = 'source-over';
}

// The Viewer's lighting layer as a data URL for its SVG <image> — the same
// move the fog display makes. A fresh canvas per call; the Viewer re-renders
// by rebuilding the stage, so there is no canvas to keep warm here.
export function illuminationDataURL(args) {
  const canvas = document.createElement('canvas');
  paintIllumination(canvas, args);
  return canvas.toDataURL();
}
