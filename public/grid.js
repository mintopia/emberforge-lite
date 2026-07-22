// The pure Grid core (Seam A). No DOM, no network, no disk — just the geometry of
// a Scene's Grid (square or hex) and the conversions between Scene-Space pixels
// and real-world feet that give every measurement its scale.
//
// Like the Camera core, this one module is shared by the DM View (which edits the
// grid config and renders it over the whole Scene), the Viewer (which renders the
// same grid cropped to the Camera) and the server store (which normalizes an
// inbound config defensively). It lives under public/ so the browser can import
// it as a static asset while the server reaches it by relative path (ADR-0005).
// One source of truth for where cells fall and how far a foot is, so the grid the
// DM aligns to the map and the feet a later ruler reports can never diverge.
//
// A Scene's Grid is:
//   { type, cell, offsetX, offsetY, orientation, feetPerCell, showOnViewer }
// where `cell` is the cell's size in Scene-Space pixels — a square's side length,
// or a hex's distance across its parallel flats (which is also the centre-to-centre
// step to an edge-adjacent hex). One cell spans `feetPerCell` real-world feet, so
// both grid types read distance through one linear px↔feet scale.

const SQRT3 = Math.sqrt(3);

// The distance unit a cell's scale is expressed in. Feet is the default (5e); miles,
// metres and kilometres cover large-area and metric maps. `feetPerCell` is really
// "units per cell" — the number is unit-agnostic; only the label changes.
export const UNITS = ['ft', 'mi', 'yd', 'm', 'km'];
const DEFAULT_UNIT = 'ft';

export const DEFAULT_FEET_PER_CELL = 5; // spec, story 20 — a 5 ft square by default
const DEFAULT_CELL = 70; // px — a sensible starting cell before the DM aligns it
const MIN_CELL = 4; // px — below this the grid is unreadable and the math noisy

// The Grid line's look, editable by the DM. `color` is a plain hex the colour
// input yields; `lineWidth` is a constant on-screen thickness (px) the DM View
// counter-scales against zoom so it never balloons with the map.
const DEFAULT_COLOR = '#ffffff';
const DEFAULT_LINE_WIDTH = 1;
const MIN_LINE_WIDTH = 1;
const MAX_LINE_WIDTH = 8;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

// `opacity` is how strongly the line reads over the map, 0..1. Default a gentle
// half so the grid stays an overlay rather than a wall.
const DEFAULT_OPACITY = 0.5;

// The Grid a fresh Scene starts with: a visible 5 ft square shown on the Viewer,
// which the DM then aligns (cell + offset) to the map's own printed grid.
export function defaultGrid() {
  return {
    type: 'square',
    cell: DEFAULT_CELL,
    offsetX: 0,
    offsetY: 0,
    orientation: 'pointy',
    feetPerCell: DEFAULT_FEET_PER_CELL,
    unit: DEFAULT_UNIT,
    showOnViewer: true,
    color: DEFAULT_COLOR,
    lineWidth: DEFAULT_LINE_WIDTH,
    opacity: DEFAULT_OPACITY,
  };
}

// Coerce any inbound value into a valid Grid. The single gate every stored or
// rendered grid passes through, so a stray client message (or a Scene saved
// before Grid existed) can never yield a nonsensical cell size, unknown type, or
// missing scale. Unknown enums fall back to their defaults; `cell` is clamped to
// a legible minimum; `showOnViewer` defaults on. (The name is historic — since
// the 2026-07-21 ruling, off hides the Grid on both screens, not just the
// Viewer; only the DM's Grid config tab still ghosts it through for tuning.)
export function normalizeGrid(grid) {
  const g = grid && typeof grid === 'object' ? grid : {};
  const cell = Number.isFinite(g.cell) && g.cell > 0 ? Math.max(MIN_CELL, g.cell) : DEFAULT_CELL;
  // The offset is periodic — shifting it by a whole cell lands the same grid — so
  // canonicalize it into [0, cell). This keeps what's stored equal to what the
  // inspector's 0..cell slider shows, so editing never silently rewrites it.
  return {
    type: g.type === 'hex' ? 'hex' : 'square',
    cell,
    offsetX: Number.isFinite(g.offsetX) ? mod(g.offsetX, cell) : 0,
    offsetY: Number.isFinite(g.offsetY) ? mod(g.offsetY, cell) : 0,
    orientation: g.orientation === 'flat' ? 'flat' : 'pointy',
    feetPerCell:
      Number.isFinite(g.feetPerCell) && g.feetPerCell > 0 ? g.feetPerCell : DEFAULT_FEET_PER_CELL,
    unit: UNITS.includes(g.unit) ? g.unit : DEFAULT_UNIT,
    showOnViewer: g.showOnViewer !== false,
    color: HEX_COLOR.test(g.color) ? g.color.toLowerCase() : DEFAULT_COLOR,
    lineWidth: Number.isFinite(g.lineWidth)
      ? Math.min(MAX_LINE_WIDTH, Math.max(MIN_LINE_WIDTH, g.lineWidth))
      : DEFAULT_LINE_WIDTH,
    opacity: Number.isFinite(g.opacity) ? Math.min(1, Math.max(0, g.opacity)) : DEFAULT_OPACITY,
  };
}

// --- px ↔ feet ---------------------------------------------------------------

// Scene-Space pixels per real-world foot for this Grid: one cell (cell px) spans
// feetPerCell feet, so a foot is cell / feetPerCell pixels. The single scale both
// square and hex measurements read straight-line distance through.
export function pixelsPerFoot(grid) {
  const g = normalizeGrid(grid);
  return g.cell / g.feetPerCell;
}

// Convert a straight-line distance in Scene-Space pixels to real-world feet.
export function pixelsToFeet(grid, px) {
  return px / pixelsPerFoot(grid);
}

// Convert a real-world distance in feet to Scene-Space pixels — the inverse, used
// to size a measurement (e.g. a 30 ft cone) on this map.
export function feetToPixels(grid, feet) {
  return feet * pixelsPerFoot(grid);
}

// --- Shift-snap --------------------------------------------------------------

// Snap a Scene-Space point to the Grid — what holding Shift does to a move or
// resize under the Select tool. Square grids snap to a lattice of
// `fraction` × cell pitch — the DM-selectable snap size (1, ½, ¼, ⅛ of a
// cell; ½ is the long-standing default: corners, centres and edge midpoints).
// Hex grids snap to the nearest hex centre whatever the fraction — centres
// are the only lattice a staggered layout honestly offers.
export function snapPointToGrid(grid, p, fraction = 0.5) {
  const g = normalizeGrid(grid);
  if (g.type === 'hex') return snapToHexCentre(g, p);
  const step = g.cell * snapFractionOf(fraction);
  return {
    x: g.offsetX + Math.round((p.x - g.offsetX) / step) * step,
    y: g.offsetY + Math.round((p.y - g.offsetY) / step) * step,
  };
}

// Snap a Scene-Space point to the nearest cell CENTRE — what placing or dragging
// a Token does when snap is on (ticket 01/map). A one-cell chip must sit inside a
// cell, not straddle four, so this ignores the corner/half-cell lattice
// snapPointToGrid offers and always lands on centres. Hex grids already snap to
// centres (snapToHexCentre), so those reuse it; a square grid lands on the middle
// of whatever cell the point falls in, offset-aware.
export function snapPointToCell(grid, p) {
  const g = normalizeGrid(grid);
  if (g.type === 'hex') return snapToHexCentre(g, p);
  const c = g.cell;
  return {
    x: g.offsetX + (Math.floor((p.x - g.offsetX) / c) + 0.5) * c,
    y: g.offsetY + (Math.floor((p.y - g.offsetY) / c) + 0.5) * c,
  };
}

// Does this gesture snap to the Grid? The single gate every snappable gesture
// asks (move, resize, rotate 45°, Wall/Door vertex placement, nudge). The
// statusbar Snap-to-Grid toggle sets the default via `snapMode`; Shift always
// yields the opposite of the current mode, so Shift keeps meaning "the other
// thing" whether the mode is on or off. Mode off is the historic feel: snap
// only while Shift is held.
export function snapActive(snapMode, shiftKey) {
  return Boolean(snapMode) !== Boolean(shiftKey);
}

// The Scene-Space pixel step an arrow-key nudge should move. When snap is
// active (snapMode XOR shiftKey) the step is one snap lattice unit — the
// statusbar fraction of a cell; otherwise it is 1 Scene-Space pixel. Callers
// pass the raw snapMode flag and shiftKey so the Shift-inverts rule from
// dragging applies identically here.
export function nudgeStep(grid, snapMode, shiftKey, fraction = 0.5) {
  const g = normalizeGrid(grid);
  if (!snapActive(snapMode, shiftKey)) return 1;
  // Hex grids snap to centres; the lattice step is one full cell along the
  // denser axis (edge-adjacent centres are one `cell` apart).
  if (g.type === 'hex') return g.cell;
  return g.cell * snapFractionOf(fraction);
}

// The legal snap fractions, coarse to fine. Junk coerces to the ½ default so
// a bad caller degrades to the historic behaviour, never to a zero step.
export const SNAP_FRACTIONS = [1, 0.5, 0.25, 0.125];

function snapFractionOf(fraction) {
  return SNAP_FRACTIONS.includes(fraction) ? fraction : 0.5;
}

// The nearest hex centre, by inverting the same staggered layout hexPath
// draws: round to the staggered axis first, then to the full axis with that
// line's interlock nudge applied.
function snapToHexCentre(g, p) {
  const R = g.cell / SQRT3;
  const step = 1.5 * R;
  if (g.orientation !== 'flat') {
    const j = Math.round((p.y - g.offsetY) / step);
    const nudge = j & 1 ? g.cell / 2 : 0;
    const i = Math.round((p.x - g.offsetX - nudge) / g.cell);
    return { x: g.offsetX + i * g.cell + nudge, y: g.offsetY + j * step };
  }
  const i = Math.round((p.x - g.offsetX) / step);
  const nudge = i & 1 ? g.cell / 2 : 0;
  const j = Math.round((p.y - g.offsetY - nudge) / g.cell);
  return { x: g.offsetX + i * step, y: g.offsetY + j * g.cell + nudge };
}

// Snap a length to multiples of the snap lattice, never collapsing below one
// step — the Shift-resize for overlays, whose aspect lock means one axis rules.
export function snapLengthToGrid(grid, len, fraction = 0.5) {
  const g = normalizeGrid(grid);
  const step = g.cell * snapFractionOf(fraction);
  return Math.max(step, Math.round(len / step) * step);
}

// --- geometry (SVG path over Scene Space) ------------------------------------

// Build one SVG path `d` string drawing the whole Grid across a Scene of (w, h)
// Scene-Space pixels. A single stroked <path> renders the grid on the DM View
// (viewBox over the whole Scene) and the Viewer (viewBox over the Camera crop)
// alike — the crop is declarative, so the same path serves both. Pure string
// building, no DOM: the client just drops the returned `d` onto a <path>.
export function gridPath(grid, w, h) {
  const g = normalizeGrid(grid);
  return g.type === 'hex' ? hexPath(g, w, h) : squarePath(g, w, h);
}

function round(x) {
  return Math.round(x * 100) / 100;
}

// Always-positive modulo, so an offset lands the first line inside [0, cell).
function mod(a, n) {
  return ((a % n) + n) % n;
}

// Vertical then horizontal lines, spaced `cell` apart from the offset, spanning
// the Scene. The offset (mod cell) aligns the lines to the map's printed grid.
function squarePath(g, w, h) {
  const c = g.cell;
  let d = '';
  for (let x = mod(g.offsetX, c); x <= w + 1e-6; x += c) d += `M${round(x)} 0V${round(h)}`;
  for (let y = mod(g.offsetY, c); y <= h + 1e-6; y += c) d += `M0 ${round(y)}H${round(w)}`;
  return d;
}

// Corner offsets (from a hex centre) for a hexagon of circumradius R. Pointy-top
// puts a vertex up/down (corners at 60k−30°); flat-top puts a flat edge up/down
// (corners at 60k°). Orientation is purely this rotation plus the layout below.
function hexCorners(R, pointy) {
  const corners = [];
  for (let k = 0; k < 6; k++) {
    const deg = 60 * k + (pointy ? -30 : 0);
    const rad = (deg * Math.PI) / 180;
    corners.push([R * Math.cos(rad), R * Math.sin(rad)]);
  }
  return corners;
}

// Every hex whose centre falls within the Scene (plus a one-cell pad so hexes
// straddling an edge are drawn), each as a closed subpath. Shared edges are
// stroked twice; with an opaque line that is invisible and keeps the code simple.
function hexPath(g, w, h) {
  const R = g.cell / SQRT3; // flat-to-flat = √3·R = cell (one centre-to-centre step)
  const pointy = g.orientation !== 'flat';
  const corners = hexCorners(R, pointy);
  const pad = g.cell;
  const step = 1.5 * R; // spacing along the staggered axis (rows for pointy, cols for flat)

  // Centre of hex (i, j): the "full" axis steps by cell, the staggered axis by
  // 1.5·R with alternating lines nudged half a cell to interlock the hexes.
  const centre = pointy
    ? (i, j) => [g.offsetX + i * g.cell + (j & 1 ? g.cell / 2 : 0), g.offsetY + j * step]
    : (i, j) => [g.offsetX + i * step, g.offsetY + j * g.cell + (i & 1 ? g.cell / 2 : 0)];

  // Index ranges generous enough (±1) to cover the padded Scene under either axis.
  const iStep = pointy ? g.cell : step;
  const jStep = pointy ? step : g.cell;
  const iMin = Math.floor((-pad - g.offsetX) / iStep) - 1;
  const iMax = Math.ceil((w + pad - g.offsetX) / iStep) + 1;
  const jMin = Math.floor((-pad - g.offsetY) / jStep) - 1;
  const jMax = Math.ceil((h + pad - g.offsetY) / jStep) + 1;

  let d = '';
  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      const [cx, cy] = centre(i, j);
      if (cx < -pad || cx > w + pad || cy < -pad || cy > h + pad) continue;
      for (let k = 0; k < 6; k++) {
        const x = round(cx + corners[k][0]);
        const y = round(cy + corners[k][1]);
        d += k === 0 ? `M${x} ${y}` : `L${x} ${y}`;
      }
      d += 'Z';
    }
  }
  return d;
}
