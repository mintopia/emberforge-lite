// Browser glue between the pure Vision core (vision.js) and the canvas the
// currently-visible region is rasterised with. Kept apart from vision.js so that
// module stays DOM-free and unit-testable (Seam A); everything here needs a
// canvas and only runs in the browser. Shared by the DM View and the Viewer, so
// the party's live sight is computed one way on both screens (the fog-canvas
// split, applied to Vision).
//
// The output is a visibility buffer shaped exactly like the reduced-resolution
// Fog mask (fog.js): one byte per mask cell, 255 where the party can currently
// see that cell, 0 where it can't. fogToRGBA (fog.js), given this buffer, then
// folds it against the painted mask into the three-state fog both views render.
// Building it in mask space keeps the whole feature at the fog mask's cheap
// resolution — the vision solve is the mask's tens of thousands of cells, not
// the map's millions — and the buffer drops straight into the same PNG-free
// display path.

import { createFogMask } from './fog.js';
import { visionRegions } from './vision.js';

// Fill the region a canvas path just described. `poly` in scene space is scaled
// into mask space and traced; a null poly means "no walls" — the whole mask is
// in sight, so the caller skips clipping to it.
function tracePoly(ctx, poly, sx, sy) {
  ctx.beginPath();
  poly.forEach((p, i) => (i ? ctx.lineTo(p.x * sx, p.y * sy) : ctx.moveTo(p.x * sx, p.y * sy)));
  ctx.closePath();
}

function fillCircle(ctx, cx, cy, r, sx, sy) {
  ctx.beginPath();
  ctx.ellipse(cx * sx, cy * sy, r * sx, r * sy, 0, 0, Math.PI * 2);
  ctx.fill();
}

// Paint the currently-visible region into `canvas` at the Fog mask's resolution:
// white (opaque) where the party sees, transparent everywhere else. Mirrors the
// pure predicate (vision.js pointCurrentlyVisible) exactly — sight polygon ∩
// (lit discs ∪ darkvision disc), unioned over visible Tokens — by clipping to
// each source's sight polygon and filling the lit/darkvision shapes inside it.
// `mask` gives the target dimensions (mask space); `scene` is the background
// rect for the scene→mask scale. Returns the canvas.
export function paintVisibility(canvas, { objects, lighting, grid, scene, mask }) {
  canvas.width = mask.w;
  canvas.height = mask.h;
  // willReadFrequently: visibilityBuffer reads this canvas back every recompute
  // (per-frame during a token drag), and the flag must be set on the first
  // getContext to take, so it lives here where the context is first taken.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, mask.w, mask.h);
  const sx = mask.w / (scene?.w || 1);
  const sy = mask.h / (scene?.h || 1);
  ctx.fillStyle = '#fff';
  for (const region of visionRegions(objects, lighting, grid, scene)) {
    ctx.save();
    // Clip to what this source can see (line of sight). No walls ⇒ no clip: the
    // whole mask is in sight, exactly as the point test skips the polygon check.
    if (region.sight) {
      tracePoly(ctx, region.sight, sx, sy);
      ctx.clip();
    }
    if (region.fullyLit) {
      // Ambient is at/over the threshold — the source sees its whole sight
      // region. Fill the clip rect (the clip already bounds it to the sight).
      ctx.fillRect(0, 0, mask.w, mask.h);
    } else {
      // Each wall-clipped light disc, further clipped to its own visibility
      // polygon so the lit area matches the lighting the players see.
      for (const disc of region.lit) {
        ctx.save();
        if (disc.poly) {
          tracePoly(ctx, disc.poly, sx, sy);
          ctx.clip();
        }
        fillCircle(ctx, disc.x, disc.y, disc.radius, sx, sy);
        ctx.restore();
      }
    }
    // The darkvision disc is bounded only by line of sight (the outer clip), not
    // by any light — the source sees in the dark within it.
    if (region.darkvision) {
      fillCircle(ctx, region.darkvision.x, region.darkvision.y, region.darkvision.radius, sx, sy);
    }
    ctx.restore();
  }
  return canvas;
}

// The visibility buffer as a fog-mask-shaped { w, h, data } (data: 255 visible,
// 0 not) — read back from the painted canvas' alpha channel. Fed to
// fogToRGBA (fog.js) beside the painted mask to render three-state fog, and (on
// the DM client only) to stampVisionReveal to stamp Explored into
// the live mask. A module-level canvas is kept warm: a fresh one per recompute
// is churn on a path that also runs (throttled) during token drags.
let visCanvas = null;
export function visibilityBuffer(args) {
  if (!visCanvas) visCanvas = document.createElement('canvas');
  paintVisibility(visCanvas, args);
  const { w, h } = args.mask;
  const ctx = visCanvas.getContext('2d', { willReadFrequently: true });
  const { data } = ctx.getImageData(0, 0, w, h);
  const out = createFogMask(w, h);
  for (let i = 0; i < out.data.length; i++) out.data[i] = data[i * 4 + 3] >= 128 ? 255 : 0; // alpha → visible byte
  return out;
}
