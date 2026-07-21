// The pure Measurement core (Seam A). No DOM, no network, no disk — just the
// geometry of an ephemeral Measurement (ruler, cone, circle, square) the DM draws
// in Scene Space and the size-in-feet each reports through the Grid scale.
//
// Like the Camera, Grid, Overlay and Fog cores, this one module is shared by the
// DM View (which draws every Measurement and shows its size) and the Viewer (which
// renders the shared ones cropped to the Camera). Unlike those cores the server
// keeps no copy: Measurements are ephemeral — never persisted (spec, story 44) —
// so the server only relays the shared set. Living here (public/, ADR-0005) keeps
// one source of truth for a shape's geometry and its feet, so the size the DM
// reads and the shape players see can never diverge.
//
// A Measurement is:
//   { id, shape, origin:{x,y}, end:{x,y}, shared }
// in Scene-Space pixels. `origin` is where the DM pressed, `end` where they
// dragged to; each shape reads its own size from that pair (see measurementPixels).

import { pixelsToFeet, feetToPixels, normalizeGrid } from './grid.js';

export const SHAPES = ['ruler', 'cone', 'circle', 'square'];

// Label glyphs are about one 5-ft cell tall, expressed in Scene-Space pixels via
// the Grid scale, so a Measurement's size reads at the same on-map size as the
// grid it's measured against and both views (which pass the same Grid) size it
// identically.
const LABEL_FEET = 5;

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function point(p) {
  return { x: num(p?.x, 0), y: num(p?.y, 0) };
}

function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function round(x) {
  return Math.round(x * 100) / 100;
}

// Coerce any inbound Measurement into a valid shape. The single gate every drawn
// or relayed Measurement passes through, so a stray client message can never yield
// an unknown shape or NaN geometry. Unknown shapes fall back to a ruler; `shared`
// defaults off (a Measurement is DM-only unless the DM chose to share it).
export function normalizeMeasurement(m) {
  const o = m && typeof m === 'object' ? m : {};
  return {
    id: o.id,
    shape: SHAPES.includes(o.shape) ? o.shape : 'ruler',
    origin: point(o.origin),
    end: point(o.end),
    shared: o.shared === true,
  };
}

// The axis-aligned square a 'square' Measurement covers: one corner at the origin,
// rubber-banded toward `end` so it stays square (side = the larger drag axis) and
// grows into whichever quadrant the drag heads. Shared by the size, label-anchor
// and render paths so the three can never describe a different square.
function squareRect(m) {
  const { origin: o, end: e } = normalizeMeasurement(m);
  const side = Math.max(Math.abs(e.x - o.x), Math.abs(e.y - o.y));
  return {
    x: e.x >= o.x ? o.x : o.x - side,
    y: e.y >= o.y ? o.y : o.y - side,
    side,
  };
}

// The straight-line size of a Measurement in Scene-Space pixels, before scale —
// the number each shape is "sized" by:
//   ruler  — length origin→end
//   cone   — length origin→end (a 5e cone whose end width equals its length)
//   circle — radius origin→end
//   square — side (the larger of the drag's two axes, so it stays square)
export function measurementPixels(m) {
  const s = normalizeMeasurement(m);
  if (s.shape === 'square') return squareRect(s).side;
  return dist(s.origin, s.end);
}

// The Measurement's size in real-world feet, read through the Grid scale — a 30 ft
// cone drawn on this map is really 30 ft (spec, story 41). One linear px↔feet
// conversion, the same the Grid, DM View and Viewer all read distance through.
export function measurementFeet(grid, m) {
  return pixelsToFeet(grid, measurementPixels(m));
}

// The size label the DM reads and (for shared ones) players see: whole scale units
// (feet by default; the Grid's chosen unit otherwise).
export function measurementLabel(grid, m) {
  return `${Math.round(measurementFeet(grid, m))} ${normalizeGrid(grid).unit}`;
}

// The point the size label is anchored at, in Scene Space: a shape's natural
// centre (circle/square) or the midpoint of its reach (ruler/cone).
export function measurementLabelPoint(m) {
  const s = normalizeMeasurement(m);
  const { shape, origin: o, end: e } = s;
  if (shape === 'circle') return { x: o.x, y: o.y };
  if (shape === 'square') {
    const r = squareRect(s);
    return { x: r.x + r.side / 2, y: r.y + r.side / 2 };
  }
  return { x: (o.x + e.x) / 2, y: (o.y + e.y) / 2 };
}

// The shape's outline as an SVG element string in Scene Space — no styling; the
// view's CSS colours it ember (DM-only) or azure (shared). Pure string building,
// no DOM: the client drops it straight into a Scene-Space <svg>.
export function measurementShapeSvg(m) {
  const s = normalizeMeasurement(m);
  const { shape, origin: o, end: e } = s;
  if (shape === 'ruler') {
    return `<line x1="${round(o.x)}" y1="${round(o.y)}" x2="${round(e.x)}" y2="${round(e.y)}" />`;
  }
  if (shape === 'circle') {
    return `<circle cx="${round(o.x)}" cy="${round(o.y)}" r="${round(dist(o, e))}" />`;
  }
  if (shape === 'square') {
    const r = squareRect(s);
    return `<rect x="${round(r.x)}" y="${round(r.y)}" width="${round(r.side)}" height="${round(r.side)}" />`;
  }
  // cone: apex at origin, base centred at origin + dir·L with full width == L, so
  // the two base corners sit ±L/2 along the perpendicular — the D&D 5e cone whose
  // end is as wide as it is long.
  const v = coneVerts(s);
  if (dist(o, e) === 0) return `<polygon points="${round(o.x)},${round(o.y)}" />`;
  return `<polygon points="${v.map(([x, y]) => `${round(x)},${round(y)}`).join(' ')}" />`;
}

// The three vertices of a cone Measurement (apex + two base corners), in Scene
// Space. Shared by the render and the grid-highlight paths so they agree.
function coneVerts(s) {
  const { origin: o, end: e } = s;
  const L = dist(o, e);
  if (L === 0) return [[o.x, o.y], [o.x, o.y], [o.x, o.y]];
  const dx = (e.x - o.x) / L;
  const dy = (e.y - o.y) / L;
  const bx = o.x + dx * L;
  const by = o.y + dy * L;
  const px = -dy * (L / 2);
  const py = dx * (L / 2);
  return [[o.x, o.y], [bx + px, by + py], [bx - px, by - py]];
}

// A Measurement's covered region as a plain geometric description (with a bounding
// box), so a caller can test which Grid cells it touches without re-deriving each
// shape's math. Kinds: 'seg' (ruler), 'tri' (cone), 'circle', 'rect' (square).
export function measurementRegion(m) {
  const s = normalizeMeasurement(m);
  const { shape, origin: o, end: e } = s;
  if (shape === 'circle') {
    const r = dist(o, e);
    return { kind: 'circle', cx: o.x, cy: o.y, r, bbox: [o.x - r, o.y - r, o.x + r, o.y + r] };
  }
  if (shape === 'square') {
    const r = squareRect(s);
    return { kind: 'rect', x: r.x, y: r.y, w: r.side, h: r.side, bbox: [r.x, r.y, r.x + r.side, r.y + r.side] };
  }
  if (shape === 'cone') {
    const pts = coneVerts(s);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return { kind: 'tri', pts, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  }
  return {
    kind: 'seg',
    ax: o.x,
    ay: o.y,
    bx: e.x,
    by: e.y,
    bbox: [Math.min(o.x, e.x), Math.min(o.y, e.y), Math.max(o.x, e.x), Math.max(o.y, e.y)],
  };
}

// The full Measurement as an SVG group: its outline plus a size label, both in
// Scene Space. Shared by the DM View and the Viewer so a Measurement is drawn
// exactly the same on both — only its class (measure--shared vs measure--dm) and
// the layer's viewBox (whole Scene vs Camera crop) differ. The font is sized in
// Scene-Space pixels through the Grid, so it scales with the map like the grid.
export function measurementSvg(grid, m) {
  const s = normalizeMeasurement(m);
  const lp = measurementLabelPoint(s);
  const font = Math.max(1, feetToPixels(grid, LABEL_FEET));
  const cls = s.shared ? 'measure measure--shared' : 'measure measure--dm';
  // The id rides on the group so the DM View can hit-test a click to select one
  // (the Viewer ignores it). Both views build identical geometry either way.
  return (
    `<g class="${cls}" data-measure-id="${s.id ?? ''}">${measurementShapeSvg(s)}` +
    `<text class="measure-label" x="${round(lp.x)}" y="${round(lp.y)}" font-size="${round(font)}" ` +
    `text-anchor="middle" dominant-baseline="central">${measurementLabel(grid, s)}</text></g>`
  );
}
