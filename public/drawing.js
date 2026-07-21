// The pure Drawing core (Seam A). No DOM, no network, no disk — just the
// geometry of a Drawing Object: freehand strokes captured as point runs in
// Scene Space, the simplify pass that trims them before they persist, the
// smoothed SVG path both windows render, the padded bounding box, and the
// uniform scale a corner drag applies (thickness scales with the path).
//
// Like the other shape cores this one module is shared by the DM View (which
// captures, moves and resizes Drawings), the Viewer (which renders shared ones
// cropped to the Camera) and the server store (which normalises an inbound
// Drawing defensively). It lives under public/ so the browser imports it as a
// static asset while the server reaches it by relative path (ADR-0005).
//
// A Drawing's stored geometry is:
//   { strokes, color, thickness, rotation }
// in Scene-Space pixels. `strokes` is an array of polylines — one Drawing holds
// every stroke of a drawing pass (strokes join it until the DM switches tool or
// changes colour/thickness — ticket 05) — each already simplified by the
// client before it was sent. The box is never stored: it derives from the
// strokes (drawingRect), padded by half the thickness so the outline wraps
// the paint.

import { normalizeRotation } from './measure.js';

// A marker-red default: legible on most maps, and unlike azure (reserved for
// the shared/live signal) it doesn't read as "shared" while the new Drawing is
// still DM-only.
export const DEFAULT_DRAWING_COLOR = '#ff5b5b';

const MIN_THICKNESS = 1; // Scene px — the stroke stays visible
const MIN_DRAWING_SPAN = 8; // Scene px — resize can't collapse the strokes into a dot

const HEX_COLOR = /^#?([0-9a-fA-F]{6})$/;

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function hex(value, fallback) {
  const m = HEX_COLOR.exec(typeof value === 'string' ? value : '');
  return m ? `#${m[1].toLowerCase()}` : fallback;
}

function round(x) {
  return Math.round(x * 100) / 100;
}

function isPoint(p) {
  return p != null && Number.isFinite(p.x) && Number.isFinite(p.y);
}

// Coerce any inbound Drawing into a valid stored shape — the single gate every
// stored or rendered Drawing passes through, so a stray client message can
// never wedge NaN points, an invalid colour, or a vanishing thickness in.
// Junk points are dropped; a stroke needs two good points to be a stroke at
// all (a strokeless Drawing is nothing — the store refuses it, like an empty
// Text). Coordinates round to 0.01 px, far below anything visible, so the
// persisted JSON stays lean.
export function normalizeDrawing(d) {
  const o = d && typeof d === 'object' ? d : {};
  const strokes = (Array.isArray(o.strokes) ? o.strokes : [])
    .map((stroke) =>
      (Array.isArray(stroke) ? stroke : []).filter(isPoint).map((p) => ({ x: round(p.x), y: round(p.y) })),
    )
    .filter((stroke) => stroke.length >= 2);
  return {
    id: o.id,
    strokes,
    color: hex(o.color, DEFAULT_DRAWING_COLOR),
    thickness: Math.max(MIN_THICKNESS, num(o.thickness, 6)),
    // Whether scene lighting darkens this Drawing. Off by default: a Drawing
    // is an annotation, not map content, unless the DM opts it in (ADR-0009).
    litBy: o.litBy === true,
    // Spin about the derived box's centre, like a Text (ticket 03 idiom);
    // the points stay the unrotated placement.
    rotation: normalizeRotation(o.rotation),
  };
}

// Perpendicular distance from `p` to the line through `a`–`b` (the RDP ruler).
function pointLineDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

// Trim a captured stroke to the points that matter: Ramer–Douglas–Peucker,
// keeping every point that strays more than `epsilon` from the straight line
// its neighbours would draw without it. Endpoints always survive. This is the
// "simplified before persisting" pass (ticket 05): a slow careful drag and a
// fast flick persist the same lean polyline.
export function simplifyStroke(points, epsilon = 1) {
  const pts = (Array.isArray(points) ? points : []).filter(isPoint);
  if (pts.length <= 2) return pts;
  const keep = new Array(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  // Iterative RDP (a long stroke would overflow a recursive one).
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop();
    let worst = 0;
    let at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const dist = pointLineDistance(pts[i], pts[lo], pts[hi]);
      if (dist > worst) {
        worst = dist;
        at = i;
      }
    }
    if (at !== -1 && worst > epsilon) {
      keep[at] = true;
      stack.push([lo, at], [at, hi]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

// One stroke as a smoothed SVG path: the polyline rides quadratic curves
// through each segment's midpoint (the classic freehand smoothing), so the
// simplified points render as a drawn line rather than a jagged chain. Two points is a
// plain line. Pure string building — both windows draw the same curve.
export function strokePathD(points) {
  const pts = (Array.isArray(points) ? points : []).filter(isPoint);
  if (pts.length < 2) return '';
  const p = (q) => `${round(q.x)} ${round(q.y)}`;
  if (pts.length === 2) return `M ${p(pts[0])} L ${p(pts[1])}`;
  let d = `M ${p(pts[0])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mid = { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 };
    d += ` Q ${p(pts[i])} ${p(mid)}`;
  }
  return `${d} L ${p(pts.at(-1))}`;
}

// The box a Drawing covers in Scene Space: its points' extent padded by half
// the thickness on every side, so the frame wraps the painted stroke, not just
// the polyline skeleton. A strokeless Drawing has a zero box at the origin.
export function drawingRect(d) {
  const s = normalizeDrawing(d);
  if (!s.strokes.length) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of s.strokes) {
    for (const p of stroke) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const pad = s.thickness / 2;
  return { x: minX - pad, y: minY - pad, w: maxX - minX + s.thickness, h: maxY - minY + s.thickness };
}

// Slide the whole Drawing by a Scene-Space delta — the group-move patch.
export function translateDrawing(d, dx, dy) {
  const s = normalizeDrawing(d);
  return {
    strokes: s.strokes.map((stroke) => stroke.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
  };
}

// Resize by dragging a corner handle (nw/ne/sw/se): one uniform scale for the
// whole path, anchored at the opposite corner of the padded box, with the
// thickness riding the same factor — the strokes simply grow or shrink
// (ticket 05). Unlike a Text (whose corner scale is one-dimensional — the
// font), a Drawing spreads both ways, so whichever axis the hand pulls
// harder drives the factor; it is clamped so neither the box span nor the
// thickness can collapse. Since thickness scales with the points, the padded
// box scales exactly about the anchor. Returns the patch { strokes, thickness }.
export function resizeDrawing(d, handle, dx, dy = 0) {
  const s = normalizeDrawing(d);
  const r = drawingRect(s);
  if (!r.w || !r.h) return { strokes: s.strokes, thickness: s.thickness };
  const dW = handle.includes('e') ? num(dx, 0) : -num(dx, 0);
  const dH = handle.includes('s') ? num(dy, 0) : -num(dy, 0);
  const kw = (r.w + dW) / r.w;
  const kh = (r.h + dH) / r.h;
  const pull = Math.abs(kw - 1) >= Math.abs(kh - 1) ? kw : kh;
  const k = Math.max(pull, MIN_DRAWING_SPAN / r.w, MIN_THICKNESS / s.thickness);
  const ax = handle.includes('w') ? r.x + r.w : r.x;
  const ay = handle.includes('n') ? r.y + r.h : r.y;
  return {
    strokes: s.strokes.map((stroke) => stroke.map((p) => ({ x: ax + (p.x - ax) * k, y: ay + (p.y - ay) * k }))),
    thickness: s.thickness * k,
  };
}

// The Drawing as an SVG group in Scene Space — one smoothed path per stroke,
// stroked in the Drawing's colour and thickness with round caps and joins
// (a marker line, not wireframe), a persisted rotation as a spin about the
// derived box centre. Shared by the DM View and the Viewer so a Drawing paints
// identically on both; only the wrapper classes the caller adds (selection,
// hidden ghost, DM-only dim) differ. Pure string building, no DOM — the client
// drops it straight into a Scene-Space <svg>.
export function drawingSvg(d, extraClass = '') {
  const s = normalizeDrawing(d);
  const r = drawingRect(s);
  const rot = s.rotation
    ? ` transform="rotate(${round(s.rotation)} ${round(r.x + r.w / 2)} ${round(r.y + r.h / 2)})"`
    : '';
  const paths = s.strokes.map((stroke) => `<path d="${strokePathD(stroke)}" />`).join('');
  const cls = `drawing-object${extraClass ? ` ${extraClass}` : ''}`;
  return (
    `<g class="${cls}" data-drawing-id="${s.id ?? ''}"${rot} fill="none" stroke="${s.color}" ` +
    `stroke-width="${round(s.thickness)}" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`
  );
}
