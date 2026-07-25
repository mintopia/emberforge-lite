// The pure tile-geometry core. No DOM, no network, no disk — just the geometry of
// a Tile Pyramid (CONTEXT.md): the Pyramid Level dimensions, the per-Tile crop and
// render rectangles, the axis-independent scale, and the rule that picks the
// coarsest Level a given on-screen density can be served from.
//
// This is the one module the server Tile generator and both renderers (DM View,
// Viewer) share, so the math that decides how a background is cut and drawn lives
// in exactly one place and cannot drift (ADR-0017). It lives under public/ for the
// same reason camera.js does: the browser can only import static assets from there,
// and the server imports it by relative path (ADR-0005).
//
// Terms: a background's native pixel size is Level 0; each Level below halves it
// (ceil, per axis) down to the Level that fits a single Tile. Every Level is cut
// into TILE_SIZE Tiles addressed by (col, row). A Tile has three rectangles:
//   - content box — pure Level pixels, tiles the Level exactly (no overlap);
//   - crop box     — the content box grown by OVERLAP px on interior edges only,
//                    still in Level pixels; this is what the generator extracts;
//   - render rect  — the crop box mapped into Scene Space by the per-axis scale;
//                    this is where a renderer places the Tile's <image>.
// Because render rect === crop box / scale, the two ends can never disagree on
// where a Tile's pixels land.

// A Tile is 512 px square, generated with a 1 px overlap so neighbours share an
// edge column/row of pixels — rendered as outward "bleed" it hides seams between
// independently-decoded Tiles without leaving gaps.
export const TILE_SIZE = 512;
export const OVERLAP = 1;

// The Pyramid Level dimensions: Level 0 is native `w×h`; Level L is `ceil(w/2^L) ×
// ceil(h/2^L)`. Ceil is per-axis, so an odd dimension rounds up independently of
// the other — the root cause of scaleX and scaleY differing (below).
export function levelDimensions({ w, h }, level) {
  const factor = 2 ** level;
  return { w: Math.ceil(w / factor), h: Math.ceil(h / factor) };
}

// How many Pyramid Levels a background has: Levels run 0..L for the smallest L
// where both axes fit a single Tile (`wL <= 512 && hL <= 512`); the count is L+1.
// Whichever axis is larger binds — a wide, short map still descends until its long
// axis fits. Dimensions only shrink, so this always terminates.
export function levelCount(native) {
  let level = 0;
  for (;;) {
    const dim = levelDimensions(native, level);
    if (dim.w <= TILE_SIZE && dim.h <= TILE_SIZE) return level + 1;
    level += 1;
  }
}

// The per-axis scale of a Level relative to native: `{ x: wL/w0, y: hL/h0 }`. Kept
// separate — because each axis ceils independently, a Level can be a hair wider in
// proportion than it is tall (or vice versa), and collapsing the two into one
// scale would smear a Tile's placement. scale is 1 at Level 0 and shrinks with L.
export function levelScale(native, level) {
  const dim = levelDimensions(native, level);
  return { x: dim.w / native.w, y: dim.h / native.h };
}

// The Tile grid of a Level: how many columns and rows of Tiles cover it. The last
// column/row is a partial (sub-512) Tile whenever the Level dimension isn't a
// multiple of TILE_SIZE.
export function tileGrid(native, level) {
  const dim = levelDimensions(native, level);
  return {
    cols: Math.ceil(dim.w / TILE_SIZE),
    rows: Math.ceil(dim.h / TILE_SIZE),
  };
}

// A Tile's content box in Level pixels: its position on the TILE_SIZE grid and its
// true size — full TILE_SIZE for interior Tiles, the remainder for edge Tiles
// (never full-size when the Level dimension runs out). The content boxes of a Level
// partition it exactly: no gaps, no overlaps.
export function tileContentBox(native, level, col, row) {
  const dim = levelDimensions(native, level);
  const x = col * TILE_SIZE;
  const y = row * TILE_SIZE;
  return {
    x,
    y,
    w: Math.min(TILE_SIZE, dim.w - x),
    h: Math.min(TILE_SIZE, dim.h - y),
  };
}

// The OVERLAP bleed a Tile carries on each edge: 1 px on an interior edge (a
// neighbouring Tile lies beyond it), 0 on an outer-boundary edge (the Level's own
// edge). A single-Tile Level is outer on all four sides, so it carries no bleed.
function tileBleed(native, level, col, row) {
  const { cols, rows } = tileGrid(native, level);
  return {
    left: col > 0 ? OVERLAP : 0,
    right: col < cols - 1 ? OVERLAP : 0,
    top: row > 0 ? OVERLAP : 0,
    bottom: row < rows - 1 ? OVERLAP : 0,
  };
}

// A Tile's crop box in Level pixels: the content box grown outward by its bleed.
// This is the exact region the generator extracts from the Level-L image, so the
// written Tile already contains the overlap pixels — no runtime scaling can leave a
// seam. Interior Tiles are (512+2)² here; edge Tiles grow only on their inner sides.
export function tileCropBox(native, level, col, row) {
  const content = tileContentBox(native, level, col, row);
  const bleed = tileBleed(native, level, col, row);
  return {
    x: content.x - bleed.left,
    y: content.y - bleed.top,
    w: content.w + bleed.left + bleed.right,
    h: content.h + bleed.top + bleed.bottom,
  };
}

// A Tile's render rect in Scene Space: the crop box divided by the per-axis scale,
// so the Tile (bleed and all) lands exactly where its slice of the background sits
// in Scene Space, whatever Level it came from. This is what a renderer feeds an
// SVG <image>'s x/y/width/height inside the Scene-Space viewBox.
export function tileRenderRect(native, level, col, row) {
  const crop = tileCropBox(native, level, col, row);
  const scale = levelScale(native, level);
  return {
    x: crop.x / scale.x,
    y: crop.y / scale.y,
    w: crop.w / scale.x,
    h: crop.h / scale.y,
  };
}

// The Tiles of a Level whose render rects intersect a Scene-Space rectangle —
// the culling primitive both renderers use to put ONLY the on-screen Tiles in the
// DOM (ADR-0017: `overflow: clip` bounds rasterisation but not decode, so the
// visible set must be chosen explicitly). `rect` is the visible region in Scene
// Space `{ x, y, w, h }`. Returns `[{ col, row, rect }]` where `rect` is the
// Tile's render rect (crop box mapped into Scene Space, bleed included), ready to
// drop straight onto an SVG `<image>`. The candidate col/row band is derived from
// the Level scale so a huge Level isn't scanned in full; each candidate is then
// intersection-tested precisely (bleed and all), so the returned set is exact.
export function tilesInRect(native, level, rect) {
  const { cols, rows } = tileGrid(native, level);
  const scale = levelScale(native, level);
  const strideX = TILE_SIZE / scale.x; // Scene-Space width of one content Tile
  const strideY = TILE_SIZE / scale.y;
  const x0 = rect.x;
  const x1 = rect.x + rect.w;
  const y0 = rect.y;
  const y1 = rect.y + rect.h;
  // A ±1 margin around the derived band absorbs the overlap bleed and rounding.
  const colMin = Math.max(0, Math.floor(x0 / strideX) - 1);
  const colMax = Math.min(cols - 1, Math.floor(x1 / strideX) + 1);
  const rowMin = Math.max(0, Math.floor(y0 / strideY) - 1);
  const rowMax = Math.min(rows - 1, Math.floor(y1 / strideY) + 1);
  const out = [];
  for (let row = rowMin; row <= rowMax; row += 1) {
    for (let col = colMin; col <= colMax; col += 1) {
      const r = tileRenderRect(native, level, col, row);
      if (r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0) {
        out.push({ col, row, rect: r });
      }
    }
  }
  return out;
}

// Pick the Pyramid Level to render at, given the on-screen pixel density per axis
// (device pixels per Scene-Space pixel = cssPxPerScenePx * devicePixelRatio). The
// answer is the coarsest (lowest-resolution, highest-index) Level whose scale still
// meets or exceeds the density on BOTH axes — so it decodes roughly one screen of
// pixels without ever looking soft. Clamped to native (Level 0) when the density
// exceeds full resolution (nothing is sharper), and to the coarsest available Level
// when zoomed so far out that even the smallest Level oversamples.
export function selectLevel(native, xDensity, yDensity) {
  const maxLevel = levelCount(native) - 1;
  let selected = 0; // the native floor: never return below Level 0
  for (let level = 0; level <= maxLevel; level += 1) {
    const scale = levelScale(native, level);
    if (scale.x >= xDensity && scale.y >= yDensity) selected = level;
  }
  return selected;
}

// Level selection with hysteresis — the anti-flicker guard for a live pan/zoom
// (ADR-0017). A slow zoom parked right on the boundary between two adjacent Levels
// makes bare selectLevel oscillate every frame, and each flip swaps the whole Tile
// set and flashes the background. Given the Level chosen last frame (`prevLevel`,
// null on the first cull), keep it until the density moves a clear `margin` past
// the boundary in the direction of travel; only then commit the freshly-ideal
// Level. `margin` is a fraction of density (0.2 = 20%) — a deadband that sits
// comfortably inside the 2x gap between adjacent Levels, so it never lags a real
// zoom yet swallows the jitter of a hovering one.
export function selectLevelSticky(native, xDensity, yDensity, prevLevel, margin = 0.2) {
  const ideal = selectLevel(native, xDensity, yDensity);
  if (prevLevel == null || ideal === prevLevel) return ideal;
  // Re-test one deadband away, in the direction of the proposed change: if the
  // choice still holds after backing the density off by `margin`, the crossing is
  // decisive; otherwise we're inside the deadband, so stay on prevLevel.
  if (ideal < prevLevel) {
    // proposing a finer (higher-index→lower) Level: confirm at a lower density
    const decisive = selectLevel(native, xDensity / (1 + margin), yDensity / (1 + margin));
    return decisive < prevLevel ? ideal : prevLevel;
  }
  // proposing a coarser Level: confirm at a higher density
  const decisive = selectLevel(native, xDensity * (1 + margin), yDensity * (1 + margin));
  return decisive > prevLevel ? ideal : prevLevel;
}

// The single Tile that previews a whole background as a thumbnail (ADR-0017,
// issue #86): the coarsest Pyramid Level — the one whose whole background fits a
// single Tile — at col 0, row 0. Rendering a Scene's library-row and header
// thumbnails from THIS Tile is what lets them preview a background without ever
// decoding the whole original (no browser-rendered whole-background consumer
// remains). Takes the `background` descriptor and reads its published Pyramid
// Level count; returns `{ level, col, row }`, or null for a background with no
// Pyramid yet (a pre-tiling legacy Scene not yet opened to edit) so the caller
// shows an empty placeholder rather than fall back to the original.
export function backgroundThumbnailTile(background) {
  const levels = background?.tiles?.levels;
  if (!Number.isInteger(levels) || levels < 1) return null;
  return { level: levels - 1, col: 0, row: 0 };
}
