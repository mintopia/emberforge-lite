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

// The nearest point ON the segment `a`–`b` to `p` — the projection, clamped to
// the ends. This is where a tapped-in vertex lands (insertWallVertex), so
// growing a point never bends the wall until the point is dragged.
export function nearestPointOnSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)) : 0;
  return { x: a.x + t * dx, y: a.y + t * dy };
}

// Distance from `p` to the segment `a`–`b` — to the nearest point ON the
// segment, not the infinite line, so a click past an endpoint measures to the
// endpoint (unlike the drawing core's RDP ruler, which wants the line).
export function distToSegment(p, a, b) {
  const q = nearestPointOnSegment(p, a, b);
  return Math.hypot(p.x - q.x, p.y - q.y);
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

// --- occlusion (ticket 02) ---------------------------------------------------

// Every blocking segment in a Scene's Object stack: a visible Wall occludes
// both views alike (no Shared axis, ADR-0010), and a visible Closed Door
// blocks exactly like a wall while an Open one doesn't exist for the light
// math (ticket 05). Hidden blocks nothing; Locked is a gesture guard, not an
// optical property. This is the one place "what blocks light" is decided, so
// the two views can never disagree.
export function blockingSegments(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const segments = [];
  for (const o of list) {
    if (!o || typeof o !== 'object' || o.visible === false) continue;
    if (o.type === 'wall' || (o.type === 'door' && o.open !== true)) segments.push(...wallSegments(o));
  }
  return segments;
}

const RAY_EPS = 1e-9; // a hit at the origin itself is no hit — it would collapse the polygon

// The nearest intersection of the ray from `origin` at `angle` (radians) with
// any segment: { x, y, dist }, or null if every segment misses. Solved
// parametrically — ray o + t·d against segment a + u·(b−a), keeping the
// smallest t ≥ 0 with u in [0, 1].
export function castRay(origin, angle, segments) {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let best = Infinity;
  for (const s of segments) {
    const ex = s.b.x - s.a.x;
    const ey = s.b.y - s.a.y;
    const denom = ex * dy - ey * dx;
    if (Math.abs(denom) < 1e-12) continue; // parallel — grazing along a wall is not a hit
    const ax = s.a.x - origin.x;
    const ay = s.a.y - origin.y;
    const t = (ex * ay - ey * ax) / denom;
    const u = (dx * ay - dy * ax) / denom;
    if (t > RAY_EPS && u >= -RAY_EPS && u <= 1 + RAY_EPS && t < best) best = t;
  }
  if (best === Infinity) return null;
  return { x: origin.x + dx * best, y: origin.y + dy * best, dist: best };
}

// The area lit from `origin`: rays cast to every segment endpoint plus a hair
// to either side (the ±epsilon pair lets light peek past a corner instead of
// smearing to it), nearest hit per ray, hits sorted by angle into a polygon.
// `bounds` (a Scene's background rect) closes the world so every ray lands —
// stretched to include an origin dragged outside it, so the solve never
// degenerates. With no blocking segments the polygon is just the bounds rect:
// the caller may clip with it or skip clipping entirely, identically.
const CORNER_EPS = 1e-4;

export function visibilityPolygon(origin, segments, bounds) {
  const pad = 1;
  const x0 = Math.min(bounds.x, origin.x - pad);
  const y0 = Math.min(bounds.y, origin.y - pad);
  const x1 = Math.max(bounds.x + bounds.w, origin.x + pad);
  const y1 = Math.max(bounds.y + bounds.h, origin.y + pad);
  const world = [
    ...segments,
    { a: { x: x0, y: y0 }, b: { x: x1, y: y0 } },
    { a: { x: x1, y: y0 }, b: { x: x1, y: y1 } },
    { a: { x: x1, y: y1 }, b: { x: x0, y: y1 } },
    { a: { x: x0, y: y1 }, b: { x: x0, y: y0 } },
  ];
  const hits = [];
  for (const s of world) {
    for (const p of [s.a, s.b]) {
      const angle = Math.atan2(p.y - origin.y, p.x - origin.x);
      for (const a of [angle - CORNER_EPS, angle, angle + CORNER_EPS]) {
        const hit = castRay(origin, a, world);
        if (hit) hits.push({ angle: a, x: hit.x, y: hit.y });
      }
    }
  }
  hits.sort((p, q) => p.angle - q.angle);
  return hits.map(({ x, y }) => ({ x, y }));
}

// --- drawing: endpoint snap & fuse (ticket 03) -------------------------------

// The open ends of every visible open Wall in a Scene's Object stack — the
// endpoint-snap targets the Wall tool offers while drawing. A closed loop has
// no open ends; a hidden Wall offers none (you cannot aim at what you cannot
// see). A Locked wall's ends still snap — locking guards its geometry, not the
// geometry of walls drawn against it — but carry the flag so the fuse can
// refuse them. Door endpoints join this list when Doors arrive (ticket 05).
export function openWallEnds(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const ends = [];
  list.forEach((o, stackIndex) => {
    if (!o || typeof o !== 'object' || o.type !== 'wall' || o.visible === false) return;
    const { points, closed } = normalizeWall(o);
    if (closed || !points.length) return;
    const locked = o.locked === true;
    ends.push(
      { id: o.id, locked, stackIndex, which: 'start', x: points[0].x, y: points[0].y },
      { id: o.id, locked, stackIndex, which: 'end', x: points.at(-1).x, y: points.at(-1).y },
    );
  });
  return ends;
}

// Every vertex of every visible Wall — open, closed, ends and interiors alike
// (ticket 09: an end drawn onto ANY vertex of another wall should connect) —
// plus both ends of every visible Door (ticket 05: a wall drawn to a doorway
// should meet the Door exactly, and a Door dragged to a gap should plug it).
// These are weld targets, not fuse targets: landing on one puts the exact same
// coordinates in both chains, which is all occlusion needs — the flat points
// array cannot branch at a T-junction, so the Objects stay separate
// (ADR-0010). Locked ones offer all of theirs (the weld edits only the new
// chain); hidden ones offer none — you cannot aim at what you cannot see.
export function wallVertices(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const targets = [];
  list.forEach((o, stackIndex) => {
    if (!o || typeof o !== 'object' || o.visible === false) return;
    if (o.type !== 'wall' && o.type !== 'door') return;
    normalizeWall(o).points.forEach((p, index) => {
      targets.push({ id: o.id, stackIndex, index, x: p.x, y: p.y });
    });
  });
  return targets;
}

// The nearest wall vertex within `tolerance` of `p`, or null — the weld snap
// the Wall tool falls back to when no open end is in reach (open ends outrank
// vertices: a fuse is the stronger connect). Same contract as nearestOpenEnd:
// strictly nearer wins, a dead tie keeps the earlier (older) target.
export function nearestWallVertex(p, objects, tolerance) {
  let best = null;
  let bestDist = tolerance;
  for (const v of wallVertices(objects)) {
    const d = Math.hypot(p.x - v.x, p.y - v.y);
    if (best ? d < bestDist : d <= tolerance) {
      best = v;
      bestDist = d;
    }
  }
  return best;
}

// The nearest open end within `tolerance` of `p`, or null — the snap the Wall
// tool applies to a click (tolerance arrives in Scene pixels; the ~10 screen-px
// feel is the caller's conversion, so the snap holds at any zoom).
export function nearestOpenEnd(p, objects, tolerance) {
  let best = null;
  let bestDist = tolerance;
  for (const end of openWallEnds(objects)) {
    const d = Math.hypot(p.x - end.x, p.y - end.y);
    // Strictly nearer wins; a dead tie keeps the earlier (older) end.
    if (best ? d < bestDist : d <= tolerance) {
      best = end;
      bestDist = d;
    }
  }
  return best;
}

// Points already snapped to the same end coordinates match exactly after the
// 0.01-px rounding both sides pass through; the hair of tolerance only absorbs
// float noise. Fusing is deliberate (you snapped there), never coincidental.
const FUSE_EPS = 0.005;

function samePoint(a, b) {
  return Math.abs(a.x - b.x) <= FUSE_EPS && Math.abs(a.y - b.y) <= FUSE_EPS;
}

// Orient a chain so the matched end is last / first — fusing concatenates
// chains, so each piece must face the join.
const endingAt = (points, which) => (which === 'end' ? points : [...points].reverse());
const startingAt = (points, which) => (which === 'start' ? points : [...points].reverse());

// The meaning of a finished open draw (fusing happens at draw-finish only,
// ADR-0010): what the freshly traced chain does to the Scene's Object stack.
//   { op: 'add', points, closed: false }              — lands as its own Wall
//   { op: 'update', id, points, closed, removeId? }   — absorbed into a wall
// An end landing exactly on another wall's open end fuses the chains — the
// older wall (earlier in the stack) keeps its id, name and axes; both ends
// landing on the two open ends of the same wall close it. Endpoint-to-endpoint
// only: mid-segment contact (a T-junction) and interior vertices stay separate
// Objects. Locked and hidden walls never merge.
export function fuseDraw(points, objects) {
  const chain = normalizeWall({ points }).points;
  const add = { op: 'add', points: chain, closed: false };
  if (chain.length < WALL_MIN_OPEN) return add;
  const ends = openWallEnds(objects).filter((e) => !e.locked);
  const head = chain[0];
  const tail = chain.at(-1);
  const headEnd = ends.find((e) => samePoint(head, e)) ?? null;
  // A chain whose own ends coincide is already a loop onto itself — only the
  // head can fuse, or the same end would be claimed twice.
  const tailEnd = samePoint(head, tail)
    ? null
    : (ends.find((e) => samePoint(tail, e) && !(headEnd && e.id === headEnd.id && e.which === headEnd.which)) ?? null);
  if (!headEnd && !tailEnd) return add;

  const wallPoints = (end) => normalizeWall(objects[end.stackIndex]).points;

  if (headEnd && tailEnd && headEnd.id === tailEnd.id) {
    // Both ends on the same wall's two open ends: the bridge closes the loop.
    const merged = [...endingAt(wallPoints(headEnd), headEnd.which), ...chain.slice(1, -1)];
    if (merged.length < WALL_MIN_CLOSED) return add; // a zero-area loop is nothing
    return { op: 'update', id: headEnd.id, points: merged, closed: true };
  }
  if (headEnd && tailEnd) {
    // A bridge between two walls: one chain over all three pieces. The older
    // wall — earlier in the stack — keeps its identity; the newer is absorbed.
    const merged = [
      ...endingAt(wallPoints(headEnd), headEnd.which),
      ...chain.slice(1, -1),
      ...startingAt(wallPoints(tailEnd), tailEnd.which),
    ];
    const [older, newer] = headEnd.stackIndex < tailEnd.stackIndex ? [headEnd, tailEnd] : [tailEnd, headEnd];
    return { op: 'update', id: older.id, points: merged, closed: false, removeId: newer.id };
  }
  // One end fused: the wall continues into the drawn chain (or vice versa).
  if (headEnd) {
    return { op: 'update', id: headEnd.id, points: [...endingAt(wallPoints(headEnd), headEnd.which), ...chain.slice(1)], closed: false };
  }
  return { op: 'update', id: tailEnd.id, points: [...chain, ...startingAt(wallPoints(tailEnd), tailEnd.which).slice(1)], closed: false };
}

// --- in-progress trace (tickets 95 & 96) -------------------------------------
//
// The Wall tool traces a chain click by click. Each placed segment carries a
// type — 'wall' or 'door' — toggled mid-trace by the Wall/Door hotkeys so one
// continuous path can interleave the two (ticket 96). By convention
// `segTypes[i]` is the type of the segment from `points[i]` to `points[i+1]`,
// so an open trace of n points runs one segType behind at n−1; a closed trace
// adds one more segment (the last point back to the first) and so carries an
// n-th closing entry. Both helpers are pure (fresh arrays, no mutation) so the
// Effect Region polygon tool can borrow the same idioms later.

// Drop the most recently placed vertex from an in-progress trace — the
// Backspace idiom (ticket 95), walking the trace back one point at a time. The
// vertex and the segment that reached it fall together, keeping points and
// segTypes paired. An already-empty trace stays empty: a safe no-op.
export function traceRemoveLast(points, segTypes) {
  const pts = Array.isArray(points) ? points.slice() : [];
  const types = Array.isArray(segTypes) ? segTypes.slice() : [];
  if (!pts.length) return { points: [], segTypes: [] };
  pts.pop();
  types.pop(); // the trailing segment goes with the point it reached
  return { points: pts, segTypes: types };
}

// Split a finished mixed trace into the Objects it commits as (ticket 96):
// runs of consecutive wall segments become open Wall chains, and every door
// segment becomes its own two-point Door. A door breaks a wall run — and on a
// closed trace a door breaks the ring, so a mixed loop yields only open wall
// chains, never a closed Wall (the caller keeps the plain closed-loop and fuse
// paths for a single-type trace, so that drawing is unaffected). Returns
// { type: 'wall'|'door', points, closed:false } objects; each Door's two
// points and each Wall run pass the store's normalize gate on commit.
export function splitTrace(points, segTypes, closed) {
  const pts = (Array.isArray(points) ? points : []).filter(isPoint);
  const types = Array.isArray(segTypes) ? segTypes : [];
  const n = pts.length;
  const segCount = closed ? n : n - 1;
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= WALL_MIN_OPEN) out.push({ type: 'wall', points: run, closed: false });
    run = [];
  };
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (types[i] === 'door') {
      flush();
      out.push({ type: 'door', points: [a, b], closed: false });
    } else {
      if (!run.length) run.push(a);
      run.push(b);
    }
  }
  flush();
  // A closed trace whose first and last segments are both walls has one chain
  // that passes through the start point — join the trailing run onto the
  // leading one so it commits as a single Wall, not two that meet at a seam.
  if (closed && segCount >= 2 && types[0] !== 'door' && types[segCount - 1] !== 'door' && out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first.type === 'wall' && last.type === 'wall') {
      out.pop();
      out[0] = { type: 'wall', points: [...last.points, ...first.points.slice(1)], closed: false };
    }
  }
  return out;
}

// --- vertex editing (ticket 04) -----------------------------------------------
//
// The pure half of the Google Maps grips. Every editor returns a fresh
// normalized geometry ({ points, closed }) or null for a refusal — a refusal
// leaves the Wall exactly as it was, because with no undo the safe answer to
// an illegal edit is nothing. (removeWallSegment returns a plan instead:
// deleting a segment can open or split a wall, which is more than one
// geometry.) Vertex edits never fuse walls (ADR-0010: snapping and merging
// are draw-time moves, editing stays side-effect-free).

// Grow a vertex on segment `segIndex`, projected ONTO the segment so the
// wall's shape is unchanged until the new point is dragged — the "click the
// line to add a point" gesture. On a loop's closing segment the point lands
// between last and first, which in a flat points array means the end.
export function insertWallVertex(w, segIndex, p) {
  const s = normalizeWall(w);
  const segments = wallSegments(s);
  if (!isPoint(p) || !Number.isInteger(segIndex) || segIndex < 0 || segIndex >= segments.length) return null;
  const at = nearestPointOnSegment(p, segments[segIndex].a, segments[segIndex].b);
  const points = [...s.points];
  points.splice(segIndex + 1, 0, at);
  return normalizeWall({ points, closed: s.closed });
}

// Drop the vertex at `index` — the "click a point to remove it" gesture. At
// the shape's floor (2 open / 3 closed) the delete refuses: a Wall dies by its
// list row's delete, never by one grip-tap too many.
export function removeWallVertex(w, index) {
  const s = normalizeWall(w);
  if (!Number.isInteger(index) || index < 0 || index >= s.points.length) return null;
  if (s.points.length <= (s.closed ? WALL_MIN_CLOSED : WALL_MIN_OPEN)) return null;
  return normalizeWall({ points: s.points.toSpliced(index, 1), closed: s.closed });
}

// Move the vertex at `index` to `p` — the grip drag, resolved per pointer
// event from the drag's pristine start geometry (absolute, not incremental).
export function moveWallVertex(w, index, p) {
  const s = normalizeWall(w);
  if (!isPoint(p) || !Number.isInteger(index) || index < 0 || index >= s.points.length) return null;
  return normalizeWall({ points: s.points.with(index, { x: p.x, y: p.y }), closed: s.closed });
}

// Knock one segment out of the chain — the Alt-click gesture (ticket 08; a
// whole wall never moves, so reshaping is vertices and segments only). The
// meaning depends on where the segment sits, returned as a plan like fuseDraw:
//   null                                — refusal: bad index, or the only
//                                         segment of a 2-point wall (deleting
//                                         it would delete the wall, and a Wall
//                                         dies by its list row)
//   { op: 'update', points, closed }    — a loop opened (same points, rewound
//                                         to walk from the cut), or an open
//                                         chain trimmed at an end
//   { op: 'split', keep, add }          — an interior segment removed: the
//                                         original wall keeps its head chain,
//                                         the tail becomes a new wall
export function removeWallSegment(w, segIndex) {
  const s = normalizeWall(w);
  const count = wallSegments(s).length;
  if (!Number.isInteger(segIndex) || segIndex < 0 || segIndex >= count) return null;
  if (s.closed) {
    // Any segment of a loop just opens it: the chain keeps every point but
    // now starts at the cut's far side and walks all the way round to its
    // near side. n ≥ 3 points, so the opened chain is always legal.
    const points = [...s.points.slice(segIndex + 1), ...s.points.slice(0, segIndex + 1)];
    return { op: 'update', points, closed: false };
  }
  if (count === 1) return null; // the wall IS this segment — refuse
  if (segIndex === 0) return { op: 'update', points: s.points.slice(1), closed: false };
  if (segIndex === count - 1) return { op: 'update', points: s.points.slice(0, -1), closed: false };
  return { op: 'split', keep: s.points.slice(0, segIndex + 1), add: s.points.slice(segIndex + 1) };
}

// Proper segment-segment intersection (shared endpoints and collinear touches
// count — a marquee grazing a wall should catch it).
function orient(a, b, c) {
  const v = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

function onSpan(a, b, c) {
  return (
    Math.min(a.x, b.x) <= c.x && c.x <= Math.max(a.x, b.x) && Math.min(a.y, b.y) <= c.y && c.y <= Math.max(a.y, b.y)
  );
}

function segmentsCross(p1, p2, q1, q2) {
  const o1 = orient(p1, p2, q1);
  const o2 = orient(p1, p2, q2);
  const o3 = orient(q1, q2, p1);
  const o4 = orient(q1, q2, p2);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSpan(p1, p2, q1)) return true;
  if (o2 === 0 && onSpan(p1, p2, q2)) return true;
  if (o3 === 0 && onSpan(q1, q2, p1)) return true;
  return o4 === 0 && onSpan(q1, q2, p2);
}

// Does any of the Wall's segments touch the rect? The marquee's hit-test: the
// region is the chain itself, not its bounding box and not a loop's interior —
// sweeping the middle of a walled room must not scoop up the room.
export function wallHitsRect(w, rect) {
  const x1 = rect.x + rect.w;
  const y1 = rect.y + rect.h;
  const inside = (p) => p.x >= rect.x && p.x <= x1 && p.y >= rect.y && p.y <= y1;
  const corners = [
    { x: rect.x, y: rect.y },
    { x: x1, y: rect.y },
    { x: x1, y: y1 },
    { x: rect.x, y: y1 },
  ];
  return wallSegments(w).some(
    (s) =>
      inside(s.a) ||
      inside(s.b) ||
      corners.some((c, i) => segmentsCross(s.a, s.b, c, corners[(i + 1) % 4])),
  );
}

// The Wall as an SVG group in Scene Space — one straight-line path along the
// chain, closed with Z for a loop. DM View only (players never see wall lines,
// ADR-0010), so the whole presentation — the dedicated wall hue (never
// azure/DM violet), the zoom-stable stroke, the show-wall-lines toggle
// (ticket 07) — lives in CSS, the Measurement idiom; this markup stays bare.
// Pure string building, no DOM. The invisible fat twin drawn first (the
// `wall-hit` path) is the pick surface: an infinitely thin line needs a
// grabbable stroke, and CSS arms it only under the tools that pick walls
// (ticket 04) — everywhere else the layer stays pointer-inert chrome.
export function wallSvg(w, extraClass = '') {
  const s = normalizeWall(w);
  if (!s.points.length) return '';
  const d = wallPathD(s);
  const cls = `wall-object${extraClass ? ` ${extraClass}` : ''}`;
  return `<g class="${cls}" data-wall-id="${s.id ?? ''}"><path class="wall-hit" d="${d}" /><path d="${d}" /></g>`;
}

// The chain as an SVG path string — shared by wallSvg and the DM View's
// in-place drag repaint, so a mid-drag wall can never trace a different line
// than the next render would.
export function wallPathD(w) {
  const s = normalizeWall(w);
  if (!s.points.length) return '';
  return `M ${s.points.map((p) => `${p.x} ${p.y}`).join(' L ')}${s.closed ? ' Z' : ''}`;
}
