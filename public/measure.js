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
const SQRT3 = Math.sqrt(3);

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

// A persisted rotation in degrees, wrapped into [0, 360). Junk reads as no
// spin. Exported so the selection core and the DM View share the one wrap.
export function normalizeRotation(r) {
  return Number.isFinite(r) ? ((r % 360) + 360) % 360 : 0;
}

// Rotate `p` about `pivot` by `deg` degrees, clockwise in screen coordinates
// (y-down) — the same sense as CSS rotate() and SVG rotate(deg cx cy), so a
// point pushed through this lands exactly where those transforms paint it.
// Exported for the selection core and the DM View's rotation gestures.
export function rotateAboutDeg(p, pivot, deg) {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - pivot.x;
  const dy = p.y - pivot.y;
  return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
}

// Coerce any inbound Measurement into a valid shape. The single gate every drawn
// or relayed Measurement passes through, so a stray client message can never yield
// an unknown shape or NaN geometry. Unknown shapes fall back to a ruler; `shared`
// defaults off (a Measurement is DM-only unless the DM chose to share it).
export function normalizeMeasurement(m) {
  const o = m && typeof m === 'object' ? m : {};
  const shape = SHAPES.includes(o.shape) ? o.shape : 'ruler';
  return {
    id: o.id,
    shape,
    origin: point(o.origin),
    end: point(o.end),
    shared: o.shared === true,
    // `visible` is the DM's show/hide (default shown); `highlight` is the grid-cell
    // effect (default off). Both ride on the shared broadcast so a public Measurement
    // takes its show/hide and grid effect to the Viewer.
    visible: o.visible !== false,
    highlight: o.highlight === true,
    // The square's persisted spin about its centre, in degrees (ticket 03 /
    // ADR-0007). The other shapes rotate by swinging `end` about `origin`
    // instead — their angle already lives in that vector — so the gate zeroes
    // the field for them rather than storing a second, ignored angle.
    rotation: shape === 'square' ? normalizeRotation(o.rotation) : 0,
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

// The square's centre — the pivot its persisted rotation spins about.
function squareCentre(s) {
  const { x, y, side } = squareRect(s);
  return { x: x + side / 2, y: y + side / 2 };
}

// The square's unrotated rect (its local frame), for edit chrome that must
// turn with the shape — the DM View's rotation arm sits in this rect and
// carries the same rotate-about-centre transform the renderer paints.
export function squareLocalRect(m) {
  return squareRect(normalizeMeasurement(m));
}

// The square's four corners in paint order, spun about its centre when rotated —
// the quad the marquee and grid-highlight hit tests run against.
function squareCorners(s) {
  const { x, y, side } = squareRect(s);
  const pts = [
    [x, y],
    [x + side, y],
    [x + side, y + side],
    [x, y + side],
  ];
  if (!s.rotation) return pts;
  const c = squareCentre(s);
  return pts.map(([px, py]) => {
    const p = rotateAboutDeg({ x: px, y: py }, c, s.rotation);
    return [p.x, p.y];
  });
}

// The two on-shape anchor points a selection's endpoint grips sit on: the origin,
// and the shape's visual far point. For ruler/cone/circle the raw `end` already
// lies on the shape; the square's side rubber-bands to the larger drag axis, so
// its far point is the rendered opposite corner, not the raw end — and both
// anchors spin with a rotated square so the grips sit on what's painted.
export function measurementAnchors(m) {
  const s = normalizeMeasurement(m);
  if (s.shape !== 'square') return { origin: s.origin, end: s.end };
  const { x, y, side } = squareRect(s);
  const far = {
    x: s.end.x >= s.origin.x ? x + side : x,
    y: s.end.y >= s.origin.y ? y + side : y,
  };
  if (!s.rotation) return { origin: s.origin, end: far };
  const c = squareCentre(s);
  return { origin: rotateAboutDeg(s.origin, c, s.rotation), end: rotateAboutDeg(far, c, s.rotation) };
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
    // A persisted spin renders as an SVG rotate about the centre — the same
    // transform the region/anchors math mirrors, so paint and hit-test agree.
    const c = squareCentre(s);
    const rot = s.rotation ? ` transform="rotate(${round(s.rotation)} ${round(c.x)} ${round(c.y)})"` : '';
    return `<rect x="${round(r.x)}" y="${round(r.y)}" width="${round(r.side)}" height="${round(r.side)}"${rot} />`;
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
// shape's math. Kinds: 'seg' (ruler), 'tri' (cone), 'circle', 'rect' (square),
// 'quad' (a rotated square — its four spun corners in paint order).
export function measurementRegion(m) {
  const s = normalizeMeasurement(m);
  const { shape, origin: o, end: e } = s;
  if (shape === 'circle') {
    const r = dist(o, e);
    return { kind: 'circle', cx: o.x, cy: o.y, r, bbox: [o.x - r, o.y - r, o.x + r, o.y + r] };
  }
  if (shape === 'square') {
    const r = squareRect(s);
    if (!s.rotation) {
      return { kind: 'rect', x: r.x, y: r.y, w: r.side, h: r.side, bbox: [r.x, r.y, r.x + r.side, r.y + r.side] };
    }
    const pts = squareCorners(s);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return { kind: 'quad', pts, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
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

// --- grid-cell highlighting --------------------------------------------------

// The Grid cells a Measurement covers, as an SVG fill group (Scene Space). Square
// grids test exact cell/shape overlap; hex grids test each hex's inscribed circle
// against the shape (a cheap, close approximation). Shared by the DM View and the
// Viewer so the highlighted cells match on both. Bounded by a cell cap so a tiny
// cell under a huge shape can't stall a frame. `scene` is { w, h } in Scene Space.
const HL_CELL_CAP = 6000;
export function measurementCellsSvg(grid, scene, m) {
  const g = normalizeGrid(grid);
  const s = normalizeMeasurement(m);
  const region = measurementRegion(s);
  const cells = g.type === 'hex' ? hexCellsTouched(g, scene, region) : squareCellsTouched(g, scene, region);
  if (!cells.length) return '';
  const cls = s.shared ? 'measure-hl measure-hl--shared' : 'measure-hl';
  return `<g class="${cls}" aria-hidden="true">${cells.join('')}</g>`;
}

function hlRound(x) {
  return Math.round(x * 100) / 100;
}

function squareCellsTouched(g, scene, region) {
  const c = g.cell;
  const [minx, miny, maxx, maxy] = region.bbox;
  const x0 = Math.max(0, minx);
  const y0 = Math.max(0, miny);
  const x1 = Math.min(scene.w, maxx);
  const y1 = Math.min(scene.h, maxy);
  if (x1 < x0 || y1 < y0) return [];
  const i0 = Math.floor((x0 - g.offsetX) / c);
  const i1 = Math.floor((x1 - g.offsetX) / c);
  const j0 = Math.floor((y0 - g.offsetY) / c);
  const j1 = Math.floor((y1 - g.offsetY) / c);
  if ((i1 - i0 + 1) * (j1 - j0 + 1) > HL_CELL_CAP) return [];
  const out = [];
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const x = g.offsetX + i * c;
      const y = g.offsetY + j * c;
      if (x >= scene.w || y >= scene.h || x + c <= 0 || y + c <= 0) continue;
      if (regionHitsRect(region, x, y, c, c)) {
        out.push(`<rect x="${hlRound(x)}" y="${hlRound(y)}" width="${hlRound(c)}" height="${hlRound(c)}" />`);
      }
    }
  }
  return out;
}

// Hex layout mirrors hexPath: `cell` is the flat-to-flat step, the inscribed-circle
// radius is cell/2, and hexes stagger by 1.5·R along one axis.
function hexCellsTouched(g, scene, region) {
  const R = g.cell / SQRT3;
  const pointy = g.orientation !== 'flat';
  const inradius = g.cell / 2;
  const step = 1.5 * R;
  const corners = [];
  for (let k = 0; k < 6; k++) {
    const deg = 60 * k + (pointy ? -30 : 0);
    const rad = (deg * Math.PI) / 180;
    corners.push([R * Math.cos(rad), R * Math.sin(rad)]);
  }
  const centre = pointy
    ? (i, j) => [g.offsetX + i * g.cell + (j & 1 ? g.cell / 2 : 0), g.offsetY + j * step]
    : (i, j) => [g.offsetX + i * step, g.offsetY + j * g.cell + (i & 1 ? g.cell / 2 : 0)];
  const iStep = pointy ? g.cell : step;
  const jStep = pointy ? step : g.cell;
  const [minx, miny, maxx, maxy] = region.bbox;
  const iMin = Math.floor((minx - R - g.offsetX) / iStep) - 1;
  const iMax = Math.ceil((maxx + R - g.offsetX) / iStep) + 1;
  const jMin = Math.floor((miny - R - g.offsetY) / jStep) - 1;
  const jMax = Math.ceil((maxy + R - g.offsetY) / jStep) + 1;
  if ((iMax - iMin + 1) * (jMax - jMin + 1) > HL_CELL_CAP) return [];
  const out = [];
  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      const [cx, cy] = centre(i, j);
      if (cx < 0 || cx > scene.w || cy < 0 || cy > scene.h) continue;
      if (!regionHitsCircle(region, cx, cy, inradius)) continue;
      const pts = corners.map(([dx, dy]) => `${hlRound(cx + dx)},${hlRound(cy + dy)}`).join(' ');
      out.push(`<polygon points="${pts}" />`);
    }
  }
  return out;
}

// --- geometry predicates (Scene Space) --------------------------------------

function clampTo(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function pointInRect(px, py, rx, ry, rw, rh) {
  return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
}
function circleRectHit(cx, cy, rad, rx, ry, rw, rh) {
  const nx = clampTo(cx, rx, rx + rw);
  const ny = clampTo(cy, ry, ry + rh);
  return (cx - nx) ** 2 + (cy - ny) ** 2 <= rad * rad;
}
function segCross(ax, ay, bx, by) {
  return ax * by - ay * bx;
}
function segSeg(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = segCross(dx - cx, dy - cy, ax - cx, ay - cy);
  const d2 = segCross(dx - cx, dy - cy, bx - cx, by - cy);
  const d3 = segCross(bx - ax, by - ay, cx - ax, cy - ay);
  const d4 = segCross(bx - ax, by - ay, dx - ax, dy - ay);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
function segRectHit(ax, ay, bx, by, rx, ry, rw, rh) {
  if (pointInRect(ax, ay, rx, ry, rw, rh) || pointInRect(bx, by, rx, ry, rw, rh)) return true;
  const e = [
    [rx, ry, rx + rw, ry],
    [rx + rw, ry, rx + rw, ry + rh],
    [rx + rw, ry + rh, rx, ry + rh],
    [rx, ry + rh, rx, ry],
  ];
  return e.some(([x1, y1, x2, y2]) => segSeg(ax, ay, bx, by, x1, y1, x2, y2));
}
function triSign(px, py, a, b) {
  return (px - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (py - b[1]);
}
function pointInTri(px, py, t) {
  const d1 = triSign(px, py, t[0], t[1]);
  const d2 = triSign(px, py, t[1], t[2]);
  const d3 = triSign(px, py, t[2], t[0]);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}
function triRectHit(t, rx, ry, rw, rh) {
  if (t.some(([x, y]) => pointInRect(x, y, rx, ry, rw, rh))) return true;
  const corners = [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]];
  if (corners.some(([x, y]) => pointInTri(x, y, t))) return true;
  const te = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
  const re = [
    [[rx, ry], [rx + rw, ry]],
    [[rx + rw, ry], [rx + rw, ry + rh]],
    [[rx + rw, ry + rh], [rx, ry + rh]],
    [[rx, ry + rh], [rx, ry]],
  ];
  return te.some(([a, b]) => re.some(([c, d]) => segSeg(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])));
}
function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clampTo(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}
// A quad splits into two triangles along a diagonal, so every quad test rides
// the triangle predicates.
function quadTris(pts) {
  return [
    [pts[0], pts[1], pts[2]],
    [pts[0], pts[2], pts[3]],
  ];
}
function triCircleHit(t, cx, cy, rad) {
  if (pointInTri(cx, cy, t)) return true;
  const edges = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
  return edges.some(([a, b]) => distToSeg(cx, cy, a[0], a[1], b[0], b[1]) <= rad);
}
// Does the region overlap an axis-aligned rect? Exported for the selection core:
// the marquee runs each Object's region through this, so a drag selects by real
// shape geometry, not bounding boxes.
export function regionHitsRect(region, rx, ry, rw, rh) {
  switch (region.kind) {
    case 'circle':
      return circleRectHit(region.cx, region.cy, region.r, rx, ry, rw, rh);
    case 'rect':
      return region.x < rx + rw && region.x + region.w > rx && region.y < ry + rh && region.y + region.h > ry;
    case 'tri':
      return triRectHit(region.pts, rx, ry, rw, rh);
    case 'quad':
      return quadTris(region.pts).some((t) => triRectHit(t, rx, ry, rw, rh));
    default:
      return segRectHit(region.ax, region.ay, region.bx, region.by, rx, ry, rw, rh);
  }
}
// Does the shape come within `rad` of (cx, cy)? — the hex inscribed-circle test.
function regionHitsCircle(region, cx, cy, rad) {
  switch (region.kind) {
    case 'circle':
      return Math.hypot(region.cx - cx, region.cy - cy) <= region.r + rad;
    case 'rect':
      return circleRectHit(cx, cy, rad, region.x, region.y, region.w, region.h);
    case 'tri':
      return triCircleHit(region.pts, cx, cy, rad);
    case 'quad':
      return quadTris(region.pts).some((t) => triCircleHit(t, cx, cy, rad));
    default:
      return distToSeg(cx, cy, region.ax, region.ay, region.bx, region.by) <= rad;
  }
}
