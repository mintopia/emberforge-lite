// The pure Overlay core (Seam A). No DOM, no network, no disk — just the geometry
// of an Overlay: an image rectangle in Scene Space that the DM places, scales and
// z-orders at edit time, and toggles the visibility of during play.
//
// Like the Camera and Grid cores, this one module is shared by the DM View (which
// places and resizes overlays over the Scene), the Viewer (which renders visible
// overlays cropped to the Camera) and the server store (which normalizes an
// inbound overlay descriptor defensively). It lives under public/ so the browser
// can import it as a static asset while the server reaches it by relative path
// (ADR-0005). One source of truth for where an overlay sits and how the aspect
// lock behaves, so what the DM places and what players see can never diverge.
//
// An Overlay's placement is { x, y, w, h } in Scene-Space pixels — its top-left
// and displayed size. The full stored shape adds identity and play state:
//   { id, file, mime, x, y, w, h, visible }
// where `file`/`mime` name the image copied into the Scene's asset folder and
// `visible` is the play-time toggle. Array order within a Scene is the z-order:
// earlier overlays paint first (underneath), later ones on top.

// The smallest overlay side we allow, so scaling can't collapse it to nothing.
const MIN_OVERLAY = 24; // Scene-Space px

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

// Initial placement for a freshly added overlay: centre it in the Scene, scaled
// down to fit wholly inside if the source image is larger than Scene Space, but
// never upscaled past its native pixels. `image` is the uploaded picture's native
// { w, h }; the returned rect is the overlay's placed size in Scene Space.
export function defaultOverlay(scene, image) {
  const aspect = image.w / image.h;
  let w = image.w;
  let h = image.h;
  if (w > scene.w) {
    w = scene.w;
    h = w / aspect;
  }
  if (h > scene.h) {
    h = scene.h;
    w = h * aspect;
  }
  return { x: (scene.w - w) / 2, y: (scene.h - h) / 2, w, h };
}

// Coerce any inbound overlay into a valid stored shape. The single gate every
// stored or rendered overlay passes through, so a stray client message (or a
// Scene saved before Overlays existed) can never yield NaN geometry, a vanished
// size, or a missing visibility flag. `visible` defaults on (an added overlay is
// shown until the DM hides it); size is clamped to a legible minimum.
export function normalizeOverlay(overlay) {
  const o = overlay && typeof overlay === 'object' ? overlay : {};
  return {
    id: o.id,
    file: String(o.file ?? ''),
    mime: typeof o.mime === 'string' ? o.mime : '',
    x: num(o.x, 0),
    y: num(o.y, 0),
    w: Math.max(MIN_OVERLAY, num(o.w, MIN_OVERLAY)),
    h: Math.max(MIN_OVERLAY, num(o.h, MIN_OVERLAY)),
    visible: o.visible !== false,
    // `locked` pins the overlay in place so it can't be dragged or scaled at edit
    // time; defaults off. Persisted like `visible` (a Scene property, not a view
    // preference), so a locked prop stays locked across reloads and windows.
    locked: o.locked === true,
    // The overlay's persisted spin about its centre, in degrees, wrapped into
    // [0, 360) — junk reads as no spin (ticket 03 / ADR-0007). Both renderers
    // paint it as a rotate about the rect's centre, so x/y/w/h stay the
    // unrotated placement.
    rotation: Number.isFinite(o.rotation) ? ((o.rotation % 360) + 360) % 360 : 0,
    // How see-through the picture renders, 0..1 (1 = opaque, the default);
    // clamped so junk can never make it vanish or over-paint.
    opacity: Number.isFinite(o.opacity) ? Math.max(0, Math.min(1, o.opacity)) : 1,
  };
}

// Pan (move) the overlay by (dx, dy) Scene-Space pixels. Overlays may legitimately
// hang off the edge of the map (a prop half in a doorway), so there is no bounds
// clamp — only the geometry moves.
export function moveOverlay(rect, dx, dy) {
  return { ...rect, x: rect.x + dx, y: rect.y + dy };
}

// Which point of the overlay a resize handle holds fixed, as a fraction of the
// overlay's own extent (0 = left/top, 1 = right/bottom): the opposite corner or
// edge stays anchored while the dragged one moves. Same idiom as the Camera core.
const ANCHOR = {
  nw: { fx: 1, fy: 1 },
  ne: { fx: 0, fy: 1 },
  sw: { fx: 1, fy: 0 },
  se: { fx: 0, fy: 0 },
  e: { fx: 0, fy: 0.5 },
  w: { fx: 1, fy: 0.5 },
  n: { fx: 0.5, fy: 1 },
  s: { fx: 0.5, fy: 0 },
};

// Scale the overlay by dragging `handle` by (dx, dy), preserving the overlay's
// aspect ratio so images never distort ("scale", not free-stretch). Width is
// driven by the horizontal drag (or the vertical drag through the aspect, for the
// n/s edges); height follows from the aspect; the handle's opposite anchor stays
// put. No bounds clamp, matching moveOverlay.
export function scaleOverlay(rect, handle, dx, dy) {
  const aspect = rect.w / rect.h;
  const anchor = ANCHOR[handle] ?? ANCHOR.se;

  let dW;
  if (handle.includes('e')) dW = dx;
  else if (handle.includes('w')) dW = -dx;
  else dW = (handle.includes('s') ? dy : -dy) * aspect;

  const w = Math.max(MIN_OVERLAY, rect.w + dW);
  const h = w / aspect;

  const anchorX = rect.x + anchor.fx * rect.w;
  const anchorY = rect.y + anchor.fy * rect.h;
  const x = anchorX - anchor.fx * w;
  const y = anchorY - anchor.fy * h;
  return { x, y, w, h };
}
