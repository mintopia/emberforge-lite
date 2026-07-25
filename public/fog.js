// The pure Fog core (Seam A). No DOM, no network, no disk — just the Fog mask:
// a single-channel 8-bit raster over a Scene's Scene Space at reduced resolution
// (ADR-0003), and the reveal/hide brush stamps that paint it.
//
// Like the Camera, Grid and Overlay cores, this one module is shared by the DM
// View (which paints the mask and renders it as a translucent tint), the Viewer
// (which replays live strokes and renders the mask solid black) and — indirectly
// — anything that needs the mask geometry. It lives under public/ so the browser
// can import it as a static asset (ADR-0005). The server owns no copy: the mask
// PNG is authored and consumed entirely in the browser (ADR-0006), and the one
// implementation of "what a brush stamp does to the buffer" lives here, so the
// reveal the DM paints and the reveal players see can never diverge.
//
// A mask is { w, h, data } where `data` is a Uint8Array of length w*h in row-major
// order. Each byte is the fog's opacity at that cell: FOGGED (255) is fully hidden,
// REVEALED (0) fully clear. A fresh Scene is fully fogged (spec, story 32).

export const FOGGED = 255; // fully hidden
export const REVEALED = 0; // fully revealed

// The mask's resolution as a fraction of Scene Space per axis, and a hard cap on
// its longest side. A quarter-scale mask for a typical battlemap is a few tens of
// kilobytes — cheap to store, transmit and repaint — while the cap keeps a giant
// map from producing a huge buffer. Rendering scales the mask back up under
// bilinear filtering, which (with the soft brush) gives the short fog falloff.
export const FOG_SCALE = 0.25;
export const FOG_MAX_DIM = 1024;

// A sensible default brush hardness (fraction of the radius that is full strength
// before the soft ring begins); the DM adjusts it. 0 is all-falloff, 1 hard-edged.
export const DEFAULT_HARDNESS = 0.5;

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

// The mask dimensions for a Scene of the given Scene Space: FOG_SCALE per axis,
// but never letting the longest side exceed FOG_MAX_DIM, and never below 1x1. The
// same fraction is used on both axes, so the mask keeps the Scene's aspect.
export function fogMaskSize(scene) {
  const sw = Math.max(1, Math.floor(scene?.w) || 1);
  const sh = Math.max(1, Math.floor(scene?.h) || 1);
  const scale = Math.min(FOG_SCALE, FOG_MAX_DIM / Math.max(sw, sh));
  return { w: Math.max(1, Math.round(sw * scale)), h: Math.max(1, Math.round(sh * scale)) };
}

// A fully-fogged mask of (w, h) mask-space cells — the state a Scene starts in.
export function createFogMask(w, h) {
  const width = Math.max(1, w | 0);
  const height = Math.max(1, h | 0);
  const data = new Uint8Array(width * height);
  data.fill(FOGGED);
  return { w: width, h: height, data };
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

// The brush's strength at distance `dist` from its centre, in [0, 1]: full (1)
// within the hard core (radius·hardness), zero at and beyond the radius, and a
// smooth (smoothstep) falloff between — the "short soft edge" the spec asks for
// (story 36). A hardness of 1 removes the falloff (a crisp brush); 0 makes the
// whole radius a gradient.
export function brushWeight(dist, radius, hardness) {
  if (radius <= 0 || dist >= radius) return 0;
  const inner = radius * clamp(hardness ?? DEFAULT_HARDNESS, 0, 1);
  if (dist <= inner) return 1;
  const t = (dist - inner) / (radius - inner); // 0 at the core edge → 1 at the radius
  return 1 - smoothstep(t);
}

// Paint one brush stamp into the mask (mutating it, and returning it for chaining).
// `stamp` is in mask space: { x, y, radius, mode, hardness }. `mode` 'hide' pushes
// cells toward FOGGED; anything else reveals, pushing toward REVEALED. Each cell
// moves toward the target by the brush weight, so overlapping passes accumulate.
// At the brush core (weight 1) the move is total, so a reveal-then-hide there
// round-trips exactly back to fully fogged; in the soft ring (weight < 1) the
// blend is intentionally lossy — the natural, forgiving behaviour of a soft brush.
export function stampFog(mask, stamp) {
  const { data, w, h } = mask;
  const { x, y, radius, mode, hardness } = stamp;
  if (!(radius > 0)) return mask;

  const hide = mode === 'hide';
  const x0 = Math.max(0, Math.floor(x - radius));
  const x1 = Math.min(w - 1, Math.ceil(x + radius));
  const y0 = Math.max(0, Math.floor(y - radius));
  const y1 = Math.min(h - 1, Math.ceil(y + radius));

  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const dist = Math.hypot(px - x, py - y);
      const wgt = brushWeight(dist, radius, hardness);
      if (wgt <= 0) continue;
      const i = py * w + px;
      const cur = data[i];
      data[i] = hide
        ? Math.round(cur + (FOGGED - cur) * wgt)
        : Math.round(cur - cur * wgt); // toward REVEALED (0)
    }
  }
  return mask;
}

// Stamp Explored into the mask wherever the party currently sees (ADR-0013,
// Player Vision on): every cell the visibility buffer marks visible (255) is
// revealed in the painted mask, permanently — the moment Vision reaches it. A
// bulk buffer merge, not brush strokes: exploration reveals whole cells cleanly
// (no soft ring), and the two buffers are the same shape (both the Fog mask's
// reduced resolution), so it is one pass over the cells. Only the DM client
// calls this — the sole mask author (ADR-0006) — and only while Player Vision is
// on. Returns whether anything changed, so the caller can skip a needless
// persist/relay when a still token in unchanged light reveals nothing new. The
// hide brush still wins: it runs after this on the same mask, and a later
// vision pass only re-reveals what is *currently* visible, never what the DM
// re-hid elsewhere. Mutates and returns the mask.
export function stampVisionReveal(mask, visMask) {
  if (!visMask || visMask.w !== mask.w || visMask.h !== mask.h) return false;
  const { data } = mask;
  const vis = visMask.data;
  let changed = false;
  for (let i = 0; i < data.length; i++) {
    if (vis[i] >= 128 && data[i] !== REVEALED) {
      data[i] = REVEALED;
      changed = true;
    }
  }
  return changed;
}

// Convert a brush stamp expressed in Scene-Space pixels to the mask's own space,
// so a stroke on the wire stays resolution-independent: the DM sends Scene-Space
// stamps and every client scales them by its mask fraction. The mask keeps the
// Scene's aspect, so x and y scale near-identically; the radius uses their mean.
export function sceneStampToMask(stamp, scene, mask) {
  const sx = mask.w / scene.w;
  const sy = mask.h / scene.h;
  return {
    x: stamp.x * sx,
    y: stamp.y * sy,
    radius: stamp.radius * ((sx + sy) / 2),
    mode: stamp.mode,
    hardness: stamp.hardness,
  };
}

// Render the mask into an RGBA pixel buffer (a Uint8ClampedArray, w*h*4) for a
// canvas: a fixed colour with per-cell alpha driven by the fog opacity. The DM
// passes a cool tint at partial `maxAlpha` (prep through it); the Viewer passes
// black at full alpha (players learn nothing). Same mask, two renderings.
//
// `visMask` (optional) turns on the three-state Fog rendering (ADR-0013, Player
// Vision on): the same mask, but each REVEALED (Explored) cell splits on whether
// it is currently visible — the party can see it right now (union of visible
// Tokens' Vision, rasterised into `visMask`, 255 = visible). Three outcomes per
// cell, driven by the fog value and the visibility byte:
//   FOGGED (unexplored)            → full `style` (solid black on the Viewer,
//                                    the cool tint in the DM View) — unchanged.
//   REVEALED & currently visible   → clear (alpha 0) — the party sees it now.
//   REVEALED & not visible now     → `style.exploredAlpha` — an Explored area
//                                    the party can't currently see, under
//                                    semi-opaque fog (Viewer) / reduced tint
//                                    (DM View).
// Partial fog values between REVEALED and FOGGED (the soft brush ring) scale
// their alpha between the visible/explored floor and the full fogged ceiling, so
// a feathered edge stays feathered. With `visMask` all-zero (no visible Token)
// every Explored cell reads as not-visible — Explored-everywhere, never clear —
// which is exactly the "no visible Token ⇒ nothing currently visible" rule.
//
// With no `visMask` (Player Vision off) the floor is 0 everywhere, so the alpha
// is simply the fog value scaled to `maxAlpha` — the classic single-tint
// rendering, byte-for-byte.
// The Viewer's lighting exemption for the Explored band (Player Vision on):
// white RGBA wherever a cell renders as Explored-but-unseen, so composited
// over the illumination buffer (which multiplies over the map) those cells
// come back to the map's native pixels and the semi-opaque fog alone does the
// dimming. Without this, an Explored area is double-darkened — live lighting
// (usually pitch dark there) under the Explored fog — and reads as solid
// black; it also stops a Light changing in a room the party can't currently
// see from glowing through the fog. Alpha mirrors fogToRGBA's interpolation:
// full exemption at REVEALED-unseen fading to none at FOGGED. A missing
// visMask reads as unseen everywhere — the "no visible Token" rule.
//
// A currently-visible cell instead carries the *illumination floor* (opaque
// grey), because the buffer is composited with 'lighten' — per-channel max —
// rather than painted over (light-canvas.js paintIllumination). Over the
// Explored band max(L, 255) is 255, so that half is byte-identical to painting
// white; over visible ground max(L, floor) lifts only what the live lighting
// leaves darker than the floor and leaves every brighter pixel alone.
//
// The floor exists because the two bands are dimmed by different layers and
// would otherwise meet at a cliff. Explored ground renders at a fixed
// (255 - exploredAlpha)/255 of the map — illumination lifted to identity, the
// semi-opaque fog doing all the dimming — while visible ground renders at
// whatever the lighting buffer says, with no fog at all. Vision counts a
// Light's FULL radius as lit, falloff rim included (ADR-0013), so the outer rim
// of every pool of light is currently-visible ground illuminated by almost
// nothing but Ambient. In a dark Scene that rim bottoms out near black right
// where it meets Explored ground at ~0.49 of native — a dark ring drawn around
// the party. Flooring visible ground at the Explored brightness closes the
// cliff: the falloff fades down to the remembered level and crosses into it
// seamlessly. The invariant, stated once: ground the party can see right now is
// never darker than ground it merely remembers. `exploredAlpha` defaults to
// fully-opaque (floor 0, no lift) so a caller that renders no Explored band —
// or the tests — gets the pre-floor behaviour; the Viewer passes the same
// style object its fog layer uses, so the two can never drift apart.
export function visionLightExemption(mask, visMask = null, { exploredAlpha = 255 } = {}) {
  const { data, w, h } = mask;
  const vis = visMask?.data ?? null;
  const floor = clamp(255 - exploredAlpha, 0, 255);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i++) {
    const j = i * 4;
    const seen = vis ? vis[i] >= 128 : false;
    const level = seen ? floor : 255;
    out[j] = level;
    out[j + 1] = level;
    out[j + 2] = level;
    out[j + 3] = seen ? 255 : Math.round(255 * (1 - data[i] / FOGGED));
  }
  return out;
}

export function fogToRGBA(mask, { r, g, b, maxAlpha = 255, exploredAlpha = 255 }, visMask = null) {
  const { data, w, h } = mask;
  const vis = visMask?.data ?? null;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i++) {
    const j = i * 4;
    out[j] = r;
    out[j + 1] = g;
    out[j + 2] = b;
    // The floor a fully-REVEALED cell renders at: 0 (clear) with no visibility
    // buffer or where currently visible, the Explored (semi-opaque) alpha for an
    // Explored-but-unseen cell. The full fog alpha is the ceiling at FOGGED; the
    // cell's fog value interpolates between them, so an unexplored cell is full
    // and a soft-brush edge fades cleanly.
    const floor = vis && vis[i] < 128 ? exploredAlpha : 0;
    const t = data[i] / FOGGED; // 0 at REVEALED, 1 at FOGGED
    out[j + 3] = Math.round(floor + (maxAlpha - floor) * t);
  }
  return out;
}
