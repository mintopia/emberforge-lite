// Browser glue between the pure Effect core (effect.js) and the canvas an
// Effect Region's atmosphere is painted onto. Kept apart from effect.js so that
// module stays DOM-free and unit-testable (Seam A); everything here needs a
// document/canvas and only runs in the browser. Modelled on light-canvas.js —
// the module that already unifies what a shape-clipped layer needs: a reduced
// buffer, a Scene-Space→buffer scale, a DM path that paints a live on-stage
// <canvas>, and a Viewer path that encodes a data-URL <image> inside the shared
// camera-cropped SVG (ADR-0019).
//
// This paints whichever animated kind an Effect carries — arcane shimmer, ember
// updraft, mist bank — from the field the pure core authors (effect.js
// effectField, dispatched by `kind`): a breathing glow plus particle sets in
// unit-disk coordinates, driven by a local `t` clock so DM and Viewer run the
// same rig on their own unsynced clocks (ADR-0009). A `t` of null is the still
// field (the reduced-motion frame). A still kind (`glow`) falls through to its
// placeholder glow — no field, no per-frame work. One glow + particle pass
// serves every animated kind, so the library expands in the core alone. Unlike a Light,
// an Effect is NOT composited through the illumination buffer: it is a painted
// layer with a live place in the Object stack, so each Effect owns its own
// on-stage canvas at its z-slot (the layer(o) closure), and it renders at TRUE
// STRENGTH on both surfaces — above the lighting multiply, so the DM sees
// exactly what players see.

import {
  normalizeEffect,
  effectShows,
  effectGlowStops,
  effectAnimates,
  effectField,
  effectPolygonBounds,
  effectPolygonFeatherPx,
  polygonInsideAlpha,
  pointInPolygon,
  effectRectCorners,
  effectRectFeatherPx,
} from './effect.js';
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
  // The wired shapes clip differently but share the glow + particle passes: a
  // circle by a radial gradient, a polygon or rect by a feathered edge mask (the
  // rect is a polygon of its four spun corners — #100 / #101).
  if (e.shape.type === 'polygon') {
    paintPolygon(ctx, e, buf, sx, sy, t);
    return;
  }
  if (e.shape.type === 'rect') {
    paintRect(ctx, e, buf, sx, sy, t);
    return;
  }
  const { x, y, r } = e.shape;
  const radius = r * sx;
  if (!(radius > 0)) return;
  const cx = x * sx;
  const cy = y * sy;
  if (effectAnimates(e)) paintAnimated(ctx, e, cx, cy, radius, t);
  else paintGlow(ctx, e, cx, cy, radius);
}

// Paint a polygon Effect: an edge-shaped region cleared through the shared
// feathered-region pass, clipped by a cached polygon mask (#100).
function paintPolygon(ctx, e, buf, sx, sy, t) {
  const b = effectPolygonBounds(e.shape.points);
  if (!(b.w > 0 && b.h > 0)) return; // a lineless / zero-area chain paints nothing
  paintFeatheredRegion(ctx, e, sx, sy, t, b, polygonMask(e, buf, sx, sy));
}

// Paint a rect Effect: the same feathered-region machinery as a polygon, its
// mask built from the rect's four (possibly spun) corners, so a rotated rect
// fades along its real edges and its wash/particles track the transform — never
// a hard cut line (ADR-0019 / #101).
function paintRect(ctx, e, buf, sx, sy, t) {
  const b = effectPolygonBounds(effectRectCorners(e.shape));
  if (!(b.w > 0 && b.h > 0)) return; // a zero-area rect paints nothing
  paintFeatheredRegion(ctx, e, sx, sy, t, b, rectMask(e, buf, sx, sy));
}

// The shared edge-shaped region pass (polygon and rect, #100 / #101): a flat
// runic wash across the region's bounds, the arcane particles scattered over it,
// then the caller's feathered edge mask clipped over the lot (destination-in) so
// the boundary fades to nothing. Where a circle's radial gradient does the edge
// feather in one pass, an edge shape can't, so the feather lives in the mask; the
// wash is flat and the particles ride their own local clock like the circle's
// shimmer. The particle field samples with its *radial* feather off (feather 0)
// — the mask owns the edge fade, so the disk-shaped envelope would only
// double-dim it. Both edge shapes are identical here; only the mask differs.
function paintFeatheredRegion(ctx, e, sx, sy, t, b, mask) {
  const c = hexToRgb(e.color);
  const field = effectAnimates(e) ? effectField({ ...e, feather: 0 }, t) : null;
  // The breathing swell rides the runic glow's centre alpha; a still kind is the
  // flat placeholder wash.
  const washAlpha = field ? field.glowStops[0].alpha : effectGlowStops(e)[0].alpha;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = `rgba(${c.r}, ${c.g}, ${c.b}, ${washAlpha})`;
  ctx.fillRect(b.x * sx, b.y * sy, b.w * sx, b.h * sy);
  if (field) {
    // Particles author in unit coordinates centred on the region; map them onto
    // the bounds by the larger half-extent (isotropic, so glints stay round —
    // the mask trims whatever overshoots the shorter side). sx === sy (the
    // buffer preserves aspect), so one scale serves both axes.
    const cx = (b.x + b.w / 2) * sx;
    const cy = (b.y + b.h / 2) * sy;
    const s = (Math.max(b.w, b.h) / 2) * sx;
    const sprite = dotSprite(e.color);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const blit = (p) => {
      if (!(p.alpha > 0)) return;
      const rad = p.size * s;
      if (!(rad > 0)) return;
      ctx.globalAlpha = Math.min(1, p.alpha);
      ctx.drawImage(sprite, cx + p.x * s - rad, cy + p.y * s - rad, rad * 2, rad * 2);
    };
    for (const p of field.dust) blit(p);
    for (const p of field.glints) blit(p);
    ctx.restore();
  }
  // Clip to the feathered edge: keep the painted wash + particles only where the
  // mask has body, scaled by its feather alpha at the edges.
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
}

// A feathered polygon alpha mask sized to the reduced buffer: white, its alpha
// the effectPolygonAlpha envelope (1 inside, a linear fade across the edge band,
// 0 outside). Built per-pixel over the polygon's bounding box only — everything
// beyond it stays transparent for free — and cached by shape signature, because
// the mask is static while the shimmer animates: a still region rebuilds it once,
// and only a move/reshape (or a buffer resize) invalidates it. The signature
// folds in the feather and buffer size, so a feather tweak or a Scene swap
// rebuilds correctly.
const maskCache = new Map();
const rectMaskCache = new Map();

// The shared feathered alpha mask for an edge shape: white, its alpha the
// polygonInsideAlpha envelope (1 inside, a linear fade across the edge band, 0
// outside) evaluated per-pixel over the shape's `corners`. `band` is the feather
// width in Scene-Space px (the caller floors it, so never a hard clip), `sig`
// keys the cache, and `cache` is the shape's own store. Built over the corners'
// bounding box only — everything beyond stays transparent for free — with `band`
// and the corner list hoisted out of the loop (Seam A).
function featheredMask(corners, band, buf, sx, sy, sig, cache) {
  const hit = cache.get(sig);
  if (hit) return hit;
  if (cache.size > 12) cache.clear(); // regions are few; never hoard masks
  const canvas = document.createElement('canvas');
  canvas.width = buf.w;
  canvas.height = buf.h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(buf.w, buf.h);
  const data = img.data;
  const b = effectPolygonBounds(corners);
  // Scan the bounding box in buffer pixels; map each back to Scene Space to read
  // the envelope. Clamp to the buffer so an off-map region never runs past it.
  const bx0 = Math.max(0, Math.floor(b.x * sx));
  const by0 = Math.max(0, Math.floor(b.y * sy));
  const bx1 = Math.min(buf.w - 1, Math.ceil((b.x + b.w) * sx));
  const by1 = Math.min(buf.h - 1, Math.ceil((b.y + b.h) * sy));
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const p = { x: bx / sx, y: by / sy };
      if (!pointInPolygon(p, corners)) continue;
      const a = polygonInsideAlpha(p, corners, band);
      const idx = (by * buf.w + bx) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  cache.set(sig, canvas);
  return canvas;
}

// A feathered polygon mask, keyed by its point chain + feather + buffer size.
function polygonMask(e, buf, sx, sy) {
  const pts = e.shape.points;
  const sig = `${buf.w}x${buf.h}|${e.feather}|${pts.map((p) => `${p.x},${p.y}`).join(';')}`;
  return featheredMask(pts, effectPolygonFeatherPx(e), buf, sx, sy, sig, maskCache);
}

// A feathered rect mask, built from the rect's four spun corners. Its signature
// folds in the rotation (and the whole x/y/w/h box), so a spin or a resize
// rebuilds correctly while a still region reuses the cached mask across frames.
function rectMask(e, buf, sx, sy) {
  const s = e.shape;
  const sig = `${buf.w}x${buf.h}|${e.feather}|${s.x},${s.y},${s.w},${s.h},${s.rotation}`;
  return featheredMask(effectRectCorners(s), effectRectFeatherPx(e), buf, sx, sy, sig, rectMaskCache);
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

// An animated kind's circle paint: the breathing glow first (the underwash),
// then the dust and glints painted additively on top so overlaps sum toward a
// hot core — the field the core authored (effectField, dispatched by kind:
// arcane shimmer, ember updraft, mist bank), mapped from unit-disk coordinates
// onto the buffer by the region radius. The particles blit a warm, pre-tinted
// soft-dot sprite rather than minting a gradient each — a dense field is dozens
// of motes a frame at up to 60fps, and per-particle gradients would be pure GC
// churn (the light-canvas scratch rationale). Kind-agnostic: every animated kind
// shares this one pass, so a new kind is a core `*Field`, nothing here.
function paintAnimated(ctx, e, cx, cy, radius, t) {
  const field = effectField(e, t);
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
