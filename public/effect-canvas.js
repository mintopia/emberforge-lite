// Browser glue between the pure Effect core (effect.js) and the canvas an
// Effect Region's atmosphere is painted onto. Kept apart from effect.js so that
// module stays DOM-free and unit-testable (Seam A); everything here needs a
// document/canvas and only runs in the browser. Modelled on light-canvas.js —
// the module that already unifies what a shape-clipped layer needs: a reduced
// buffer, a Scene-Space→buffer scale, a DM path that paints a live on-stage
// <canvas>, and a Viewer path that encodes a data-URL <image> inside the shared
// camera-cropped SVG (ADR-0019).
//
// This slice paints the flagship's PLACEHOLDER look: a static, edge-feathered
// radial glow filling the region and fading to nothing at its boundary — no
// animated particles yet (#99). Unlike a Light, an Effect is NOT composited
// through the illumination buffer: it is a painted layer with a live place in
// the Object stack, so each Effect owns its own on-stage canvas at its z-slot
// (the layer(o) closure), and it renders at TRUE STRENGTH on both surfaces —
// above the lighting multiply, so the DM sees exactly what players see.

import { normalizeEffect, effectShows, effectGlowStops } from './effect.js';
import { hexToRgb } from './light.js';
import { lightBufferSize } from './light-canvas.js';

// The Effect canvas shares the illumination buffer's sizing: a reduced,
// aspect-preserved buffer (sx === sy, so the circle never skews) that CSS
// scales up — the glow is a soft gradient, so native-res pixels are wasted,
// exactly the lightBufferSize rationale (light-canvas.js).

// Paint one Effect's feathered glow into `canvas` (resizing it to the buffer),
// clipped to its shape by the gradient's alpha — never a hard clip, so the edge
// is always a soft feather (ADR-0019). The canvas covers the whole Scene Space
// (CSS-stretched, inset:0, like the light layer), so buffer coords map to Scene
// Space by the shared scale. On the Viewer, a Hidden or DM-only region paints
// nothing (effectShows) — the players' surface. On the DM stage the caller only
// keeps a canvas in the DOM when the region should show (the layer() guard in
// app.js: visible, or a Hidden ghost while its tool is open), and CSS fades a
// Hidden ghost / DM-only region — so the DM path paints the glow unconditionally
// and lets the class do the dimming. A pure function of its arguments — the
// animated kinds (#99) add a `t` clock here.
export function paintEffect(canvas, { effect, background, onViewer = false }) {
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
  // here later (#101 / #100), reusing effectGlowStops for the feather.
  const { x, y, r } = e.shape;
  const radius = r * sx;
  if (!(radius > 0)) return;
  const cx = x * sx;
  const cy = y * sy;
  const c = hexToRgb(e.color);
  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  for (const stop of effectGlowStops(e)) {
    gradient.addColorStop(stop.at, `rgba(${c.r}, ${c.g}, ${c.b}, ${stop.alpha})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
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
