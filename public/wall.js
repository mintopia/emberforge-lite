// The pure Wall core (Seam A). No DOM, no network, no disk — just the shape of
// a Wall Object: a point chain in Scene Space, open or closed, infinitely thin
// (ADR-0010). This module owns the normalise gate, the segment list the
// occlusion clip will walk (ticket 02), the point-near-segment test the
// drawing and vertex-editing gestures lean on (tickets 03-04), the bounds a
// selection outline wraps, and the SVG chain the DM View draws.
//
// A Wall's stored geometry is:
//   { points: [{x,y}…], closed }
// in Scene-Space pixels. A Wall is the first Object without the Shared axis —
// its lines are DM chrome players never see, while a visible Wall occludes
// both views alike; the axis is stripped by objects.js, not here (this core
// owns geometry only, like the other shape cores). Doors reuse these helpers
// when they arrive (ticket 05).

export const WALL_MIN_OPEN = 2; // fewer points than a segment is nothing
export const WALL_MIN_CLOSED = 3; // a loop needs an area to enclose

function isPoint(p) {
  return p != null && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function round(x) {
  return Math.round(x * 100) / 100;
}

// Coerce an inbound Wall's geometry into a valid stored shape — the single
// gate every stored or rendered Wall passes through. Junk points are dropped,
// never zero-filled: a phantom corner at the origin would occlude light
// wrongly once walls block it. A chain below its claimed shape's floor
// (2 open / 3 closed) empties outright — a shapeless Wall is nothing, and the
// store refuses it, like a strokeless Drawing. Coordinates round to 0.01 px so
// the persisted JSON stays lean (the drawing-core convention).
export function normalizeWall(w) {
  const o = w && typeof w === 'object' ? w : {};
  const closed = o.closed === true;
  let points = (Array.isArray(o.points) ? o.points : [])
    .filter(isPoint)
    .map((p) => ({ x: round(p.x), y: round(p.y) }));
  if (points.length < (closed ? WALL_MIN_CLOSED : WALL_MIN_OPEN)) points = [];
  return { id: o.id, points, closed };
}

// The chain as segments: consecutive point pairs, plus the closing run back to
// the first point for a loop. This is the one shape the occlusion clip, the
// segment hit-test and the Door split all walk, so "what counts as a wall
// line" can never diverge between them.
export function wallSegments(w) {
  const { points, closed } = normalizeWall(w);
  const segments = [];
  for (let i = 1; i < points.length; i++) segments.push({ a: points[i - 1], b: points[i] });
  if (closed && points.length) segments.push({ a: points.at(-1), b: points[0] });
  return segments;
}

// Distance from `p` to the segment `a`–`b` — to the nearest point ON the
// segment, not the infinite line, so a click past an endpoint measures to the
// endpoint (unlike the drawing core's RDP ruler, which wants the line).
export function distToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// The index of the Wall's nearest segment within `tolerance` of `p`, or -1 —
// the point-near-segment test behind segment clicks (insert a vertex, convert
// to a Door) and hover highlights. Nearest wins so a click by a corner picks
// the segment it actually touches.
export function wallHitSegment(w, p, tolerance) {
  let best = -1;
  let bestDist = tolerance;
  wallSegments(w).forEach((s, i) => {
    const d = distToSegment(p, s.a, s.b);
    if (d <= bestDist) {
      best = i;
      bestDist = d;
    }
  });
  return best;
}

// The box the chain covers in Scene Space — what a selection outline wraps. An
// infinitely thin line has no thickness to pad (unlike a Drawing's ink); a
// shapeless Wall has a zero box at the origin, the drawing-core convention.
export function wallBounds(w) {
  const { points } = normalizeWall(w);
  if (!points.length) return { x: 0, y: 0, w: 0, h: 0 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// The Wall as an SVG group in Scene Space — one straight-line path along the
// chain, closed with Z for a loop. DM View only (players never see wall lines,
// ADR-0010), so the whole presentation — the dedicated wall hue (never
// azure/DM violet), the zoom-stable stroke, the show-wall-lines toggle
// (ticket 07) — lives in CSS, the Measurement idiom; this markup stays bare.
// Pure string building, no DOM.
export function wallSvg(w, extraClass = '') {
  const s = normalizeWall(w);
  if (!s.points.length) return '';
  const d = `M ${s.points.map((p) => `${p.x} ${p.y}`).join(' L ')}${s.closed ? ' Z' : ''}`;
  const cls = `wall-object${extraClass ? ` ${extraClass}` : ''}`;
  return `<g class="${cls}" data-wall-id="${s.id ?? ''}"><path d="${d}" /></g>`;
}
