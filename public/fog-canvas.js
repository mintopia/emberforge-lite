// Browser glue between the pure Fog core (fog.js) and the canvas/PNG the mask is
// stored and drawn with. Kept apart from fog.js so that module stays DOM-free and
// unit-testable (Seam A); everything here needs a document/canvas and only runs in
// the browser. Shared by the DM View (which paints and tints the mask) and the
// Viewer (which renders it solid black), so the encode/decode lives in one place.
//
// The persisted mask PNG carries the fog value in its RGB channels (grayscale,
// opaque): cell value v → pixel (v, v, v, 255). Loading reads it straight back from
// the red channel. The *display* rendering is different — a fixed colour with the
// value driving alpha — so the same mask can be a translucent tint for the DM and
// solid black for the Viewer (fog.js: fogToRGBA).

import { createFogMask, fogToRGBA, fogToRGBAWithVision } from './fog.js';

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

// Decode a painted mask PNG at `url` into a fog buffer of (w, h). A missing url
// (never painted) or any decode failure yields a fully-fogged mask, so a Scene
// with no saved fog reads as fully covered rather than erroring.
export async function loadFogMask(url, w, h) {
  const mask = createFogMask(w, h);
  if (!url) return mask;
  try {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    for (let i = 0; i < mask.data.length; i++) mask.data[i] = data[i * 4]; // red = fog value
    return mask;
  } catch {
    return mask; // undecodable → stay fully fogged
  }
}

// Draw the mask onto `canvas` for display: a fixed colour with per-cell alpha from
// the fog value (`style` = { r, g, b, maxAlpha }). The canvas is left at mask
// resolution and the caller stretches it with CSS, so the browser's bilinear
// upscale gives the soft fog edge (ADR-0003). Returns the canvas.
export function drawFogMask(canvas, mask, style) {
  canvas.width = mask.w;
  canvas.height = mask.h;
  const ctx = canvas.getContext('2d');
  const rgba = fogToRGBA(mask, style);
  ctx.putImageData(new ImageData(rgba, mask.w, mask.h), 0, 0);
  return canvas;
}

// The three-state variant (Player Vision on, ADR-0013): the same mask, split by
// the visibility buffer `visMask` (vision-canvas.js) into unexplored / Explored-
// unseen / currently-visible. `style` carries the extra `exploredAlpha` for the
// Explored-unseen (semi-opaque) band. Same canvas contract as drawFogMask.
export function drawFogMaskWithVision(canvas, mask, visMask, style) {
  canvas.width = mask.w;
  canvas.height = mask.h;
  const ctx = canvas.getContext('2d');
  const rgba = fogToRGBAWithVision(mask, visMask, style);
  ctx.putImageData(new ImageData(rgba, mask.w, mask.h), 0, 0);
  return canvas;
}

// A PNG data URL of the mask rendered for display (`style`) — used for the SVG
// <image> fog layer, which crops to the Camera through the shared viewBox.
export function fogDisplayDataURL(mask, style) {
  return drawFogMask(document.createElement('canvas'), mask, style).toDataURL('image/png');
}

// The three-state display data URL (Player Vision on) — the Viewer's SVG <image>
// fog layer split by the visibility buffer, otherwise identical to
// fogDisplayDataURL.
export function fogDisplayDataURLWithVision(mask, visMask, style) {
  return drawFogMaskWithVision(document.createElement('canvas'), mask, visMask, style).toDataURL('image/png');
}

// Encode the raw mask as a grayscale PNG blob for persistence (value in RGB), the
// bytes the DM View PUTs to the server.
export function fogMaskToPngBlob(mask) {
  const canvas = document.createElement('canvas');
  canvas.width = mask.w;
  canvas.height = mask.h;
  const ctx = canvas.getContext('2d');
  const out = new Uint8ClampedArray(mask.w * mask.h * 4);
  for (let i = 0; i < mask.data.length; i++) {
    const v = mask.data[i];
    const j = i * 4;
    out[j] = v;
    out[j + 1] = v;
    out[j + 2] = v;
    out[j + 3] = 255;
  }
  ctx.putImageData(new ImageData(out, mask.w, mask.h), 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

// The two renderings of one mask (fog.js semantics: value = fog opacity).
export const FOG_DM_STYLE = { r: 40, g: 45, b: 64, maxAlpha: 173 }; // cool tint, ~0.68 (--fog-dm)
export const FOG_VIEWER_STYLE = { r: 0, g: 0, b: 0, maxAlpha: 255 }; // solid black

// The three-state renderings (Player Vision on, ADR-0013): the same two colours
// and full-fog ceilings, plus the Explored-unseen `exploredAlpha` — the
// semi-opaque middle band. The Viewer's Explored is a noticeably lighter black
// than solid fog (memory, not the unknown); the DM's is the cool tint at
// noticeably reduced opacity (the DM already preps through full fog, so Explored
// reads even fainter). Both reuse the existing fog colour language — no new
// visual token (DESIGN.md).
export const FOG_VIEWER_VISION_STYLE = { r: 0, g: 0, b: 0, maxAlpha: 255, exploredAlpha: 150 };
export const FOG_DM_VISION_STYLE = { r: 40, g: 45, b: 64, maxAlpha: 173, exploredAlpha: 82 };
