// Browser glue between the pure Effect core (effect.js) and the canvas an
// Effect Region's atmosphere is painted onto. Kept apart from effect.js so that
// module stays DOM-free and unit-testable (Seam A); everything here needs a
// document/canvas and only runs in the browser. Modelled on light-canvas.js —
// the module that already unifies what a shape-clipped layer needs: a reduced
// buffer, a Scene-Space→buffer scale, a DM path that paints a live on-stage
// <canvas>, and a Viewer path that encodes a data-URL <image> inside the shared
// camera-cropped SVG (ADR-0019).
//
// This paints the flagship's arcane look: a faint runic glow, slowly orbiting
// glints, and drifting arcane dust (effect.js arcaneField), driven by a local
// `t` clock — DM and Viewer run the same rig on their own unsynced clocks
// (ADR-0009). A `t` of null is the still field (the reduced-motion frame). A
// still kind (none yet) falls through to its placeholder glow. Unlike a Light,
// an Effect is NOT composited through the illumination buffer: it is a painted
// layer with a live place in the Object stack, so each Effect owns its own
// on-stage canvas at its z-slot (the layer(o) closure), and it renders at TRUE
// STRENGTH on both surfaces — above the lighting multiply, so the DM sees
// exactly what players see.

import { normalizeEffect, effectShows, effectGlowStops, effectAnimates, arcaneField } from './effect.js';
import { hexToRgb } from './light.js';
import { lightBufferSize } from './light-canvas.js';

// The Effect canvas shares the illumination buffer's sizing: a reduced,
// aspect-preserved buffer (sx === sy, so the circle never skews) that CSS
// scales up — the glow is a soft gradient, so native-res pixels are wasted,
// exactly the lightBufferSize rationale (light-canvas.js).

// Paint one Effect's atmosphere into `canvas` (resizing it to the buffer),
// clipped to its shape by gradient alpha — never a hard clip, so the edge is
// always a soft feather (ADR-0019). The canvas covers the whole Scene Space
// (CSS-stretched, inset:0, like the light layer), so buffer coords map to Scene
// Space by the shared scale. `t` is the local animation clock in seconds (null
// paints the still field — the base frame and the reduced-motion fallback). On
// the Viewer, a Hidden or DM-only region paints nothing (effectShows) — the
// players' surface. On the DM stage the caller only keeps a canvas in the DOM
// when the region should show (the layer() guard in app.js), and CSS fades a
// Hidden ghost / DM-only region — so the DM path paints unconditionally and lets
// the class do the dimming. A pure function of its arguments (given the same
// clock).
export function paintEffect(canvas, { effect, background, onViewer = false, t = null }) {
  const buf = lightBufferSize(background);
  if (canvas.width !== buf.w) canvas.width = buf.w;
  if (canvas.height !== buf.h) canvas.height = buf.h;
  const ctx = canvas.getContext('2d');
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, buf.w, buf.h);
  if (onViewer && !effectShows(effect, { onViewer })) return; // never a Hidden/DM-only region on the players' surface
  const e = normalizeEffect(effect);
  const sx = buf.w / (background?.w || 1);
  const sy = buf.h / (background?.h || 1);
  // Circle is the only shape this slice wires; rect/polygon paint their own clip
  // here later (#101 / #100), reusing the same glow + particle passes.
  const { x, y, r } = e.shape;
  const radius = r * sx;
  if (!(radius > 0)) return;
  const cx = x * sx;
  const cy = y * sy;
  if (effectAnimates(e)) paintArcane(ctx, e, cx, cy, radius, t);
  else paintGlow(ctx, e, cx, cy, radius);
}

// A still kind's placeholder: the feathered radial glow, filling the region and
// fading to nothing at the boundary.
function paintGlow(ctx, e, cx, cy, radius) {
  const c = hexToRgb(e.color);
  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  for (const stop of effectGlowStops(e)) {
    gradient.addColorStop(stop.at, `rgba(${c.r}, ${c.g}, ${c.b}, ${stop.alpha})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
}

// The arcane shimmer: the breathing runic glow first (the underwash), then the
// dust and glints painted additively on top so overlaps sum toward a hot white
// sparkle — the field the core authored (arcaneField), mapped from unit-disk
// coordinates onto the buffer by the region radius. The particles blit a warm,
// pre-tinted soft-dot sprite rather than minting a gradient each — a dense field
// is dozens of motes a frame at up to 60fps, and per-particle gradients would be
// pure GC churn (the light-canvas scratch rationale).
function paintArcane(ctx, e, cx, cy, radius, t) {
  const field = arcaneField(e, t);
  const c = hexToRgb(e.color);
  // Runic glow underwash.
  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  for (const stop of field.glowStops) {
    gradient.addColorStop(stop.at, `rgba(${c.r}, ${c.g}, ${c.b}, ${stop.alpha})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  // Particles: additive, so glints crossing the glow and each other read hot.
  const sprite = dotSprite(e.color);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const blit = (p) => {
    if (!(p.alpha > 0)) return; // a dark mote this frame — nothing to draw
    const rad = p.size * radius;
    if (!(rad > 0)) return;
    ctx.globalAlpha = Math.min(1, p.alpha);
    ctx.drawImage(sprite, cx + p.x * radius - rad, cy + p.y * radius - rad, rad * 2, rad * 2);
  };
  for (const p of field.dust) blit(p);
  for (const p of field.glints) blit(p);
  ctx.restore();
}

// A soft radial dot sprite, tinted to the effect's colour with a near-white hot
// core, kept warm per colour: a bright centre falling to transparent, so a blit
// reads as a glowing mote. Cached because the colour changes rarely (an
// inspector tweak) while the sprite is drawn dozens of times per frame.
const DOT_SIZE = 64;
const dotCache = new Map();
function dotSprite(color) {
  const hit = dotCache.get(color);
  if (hit) return hit;
  if (dotCache.size > 16) dotCache.clear(); // colours are few; never hoard
  const canvas = document.createElement('canvas');
  canvas.width = DOT_SIZE;
  canvas.height = DOT_SIZE;
  const ctx = canvas.getContext('2d');
  const c = hexToRgb(color);
  const half = DOT_SIZE / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  // A hot near-white core biased toward the colour, fading to fully transparent.
  g.addColorStop(0, `rgba(255, 255, 255, 1)`);
  g.addColorStop(0.35, `rgba(${c.r}, ${c.g}, ${c.b}, 0.9)`);
  g.addColorStop(1, `rgba(${c.r}, ${c.g}, ${c.b}, 0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, DOT_SIZE, DOT_SIZE);
  dotCache.set(color, canvas);
  return canvas;
}

// One Effect's layer as a data URL for the Viewer's SVG <image> — the
// illuminationDataURL idiom (light-canvas.js), one module-level canvas kept warm
// so the Viewer can re-encode a changed region without churning allocations.
let urlCanvas = null;
export function effectDataURL(args) {
  if (!urlCanvas) urlCanvas = document.createElement('canvas');
  paintEffect(urlCanvas, args);
  return urlCanvas.toDataURL();
}
