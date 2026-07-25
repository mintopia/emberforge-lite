// The pure selection core (Seam A). No DOM, no network, no disk — just the
// geometry a unified selection needs (ticket 03): where an Object sits on the
// map (rotation-aware bounds), the combined bounds a multi-selection outlines,
// which Objects a marquee drag picks up, and the 45° snap the rotation grabber
// applies while Shift is held.
//
// Shared by the DM View only for now, but it lives behind the same Seam-A
// contract (ADR-0005) as the shape cores it leans on: each Object's real
// geometry comes from its own core (measurementRegion, the overlay rect), so a
// marquee can never select by a different shape than the map paints.

import { isFogLayer } from './objects.js';
import { measurementRegion, normalizeRotation, regionHitsRect, rotateAboutDeg } from './measure.js';
import { textRect } from './text.js';
import { drawingRect } from './drawing.js';
import { wallBounds, wallHitsRect } from './wall.js';

// Snap an angle to the nearest `step`-degree increment, wrapped into [0, 360) —
// what Shift does to the rotation grabber.
export function snapAngleDeg(deg, step = 45) {
  return normalizeRotation(Math.round(deg / step) * step);
}

// An overlay's four corners in paint order, spun about its centre when rotated —
// x/y/w/h stay the unrotated placement (the renderers rotate about the centre).
export function overlayCorners(o) {
  const pts = [
    [o.x, o.y],
    [o.x + o.w, o.y],
    [o.x + o.w, o.y + o.h],
    [o.x, o.y + o.h],
  ];
  if (!o.rotation) return pts;
  const c = { x: o.x + o.w / 2, y: o.y + o.h / 2 };
  return pts.map(([x, y]) => {
    const p = rotateAboutDeg({ x, y }, c, o.rotation);
    return [p.x, p.y];
  });
}

// An Object's covered region in the shape cores' vocabulary (kind + bbox), so
// the marquee tests real geometry: a measurement through its own region, an
// overlay as its (possibly spun) rect.
function objectRegion(o) {
  if (o.type === 'measurement') return measurementRegion(o);
  // A Light is a point in Scene Space — a zero-size rect, so a marquee picks
  // it when its point is swept and a group outline pins to it. Its radius is
  // glow, not footprint, so it deliberately doesn't widen the region.
  if (o.type === 'light') {
    return { kind: 'rect', x: o.x, y: o.y, w: 0, h: 0, bbox: [o.x, o.y, o.x, o.y] };
  }
  // A Token is a chip centred on its point, like a Light marker — a marquee
  // picks it when its centre is swept. The chip disc is chrome sized off the
  // grid, not a footprint, so (as with a Light's glow radius) the region stays
  // the point, not the disc.
  if (o.type === 'token') {
    return { kind: 'rect', x: o.x, y: o.y, w: 0, h: 0, bbox: [o.x, o.y, o.x, o.y] };
  }
  // An Effect Region is its shape — a circle here (ADR-0019) — so a marquee
  // picks it by real geometry (sweeping the glow selects it) and a selection
  // outline wraps the circle, not a point.
  if (o.type === 'effect') {
    const { x, y, r } = o.shape;
    return { kind: 'circle', cx: x, cy: y, r, bbox: [x - r, y - r, x + r, y + r] };
  }
  // A Wall is its chain's extent — an infinitely thin line has no thickness
  // to pad, and walls never rotate at all (user decision, ticket 04) — their
  // orientation is their points. A Door is a 2-point chain to this module
  // (ticket 05), so it measures identically.
  if (o.type === 'wall' || o.type === 'door') {
    const r = wallBounds(o);
    return { kind: 'rect', ...r, bbox: [r.x, r.y, r.x + r.w, r.y + r.h] };
  }
  // A Text is its wrap box with the derived (auto-fit) height, a Drawing its
  // ink's padded box — from here on both behave exactly like an overlay's
  // rect, spin included.
  const r =
    o.type === 'text' ? { ...o, ...textRect(o) } : o.type === 'drawing' ? { ...o, ...drawingRect(o) } : o;
  if (!r.rotation) {
    return { kind: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, bbox: [r.x, r.y, r.x + r.w, r.y + r.h] };
  }
  const pts = overlayCorners(r);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { kind: 'quad', pts, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
}

// An Object's axis-aligned bounds in Scene Space — what a selection outline
// wraps. Rotation is folded in (a spun rect's bounds are its corners' extent).
// A Group carries no geometry of its own (ADR-0011): its bounds are its members'
// union, so a Group copied whole anchors on where its members sit. An empty
// Group has a zero box at the origin rather than a NaN one.
export function objectBounds(o) {
  if (o.type === 'group') return groupBounds(o.children ?? []) ?? { x: 0, y: 0, w: 0, h: 0 };
  const [x0, y0, x1, y1] = objectRegion(o).bbox;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// The combined bounds of a multi-selection — the one outline a group shows —
// or null when there's nothing to wrap.
export function groupBounds(objects) {
  let box = null;
  for (const o of objects ?? []) {
    const b = objectBounds(o);
    box = box
      ? {
          x: Math.min(box.x, b.x),
          y: Math.min(box.y, b.y),
          x1: Math.max(box.x1, b.x + b.w),
          y1: Math.max(box.y1, b.y + b.h),
        }
      : { x: b.x, y: b.y, x1: b.x + b.w, y1: b.y + b.h };
  }
  return box ? { x: box.x, y: box.y, w: box.x1 - box.x, h: box.y1 - box.y } : null;
}

// The inclusive run of ids between two endpoints in a displayed order — the set
// a shift-click picks in a list box (ticket 03). `order` is the ids as shown
// (front to back); `anchor` is where the range originates and `target` is the
// clicked row. Returns [] when either endpoint isn't in the order, so a stale
// anchor or an off-screen row falls back to a plain pick. Direction-agnostic:
// dragging the range up or down spans the same rows.
export function rangeBetween(order, anchor, target) {
  const from = (order ?? []).indexOf(anchor);
  const to = (order ?? []).indexOf(target);
  if (from === -1 || to === -1) return [];
  const [lo, hi] = from < to ? [from, to] : [to, from];
  return order.slice(lo, hi + 1);
}

// The ids a marquee rect selects, in stack order: every visible, unlocked
// Object whose real shape intersects the rect. Fog is a layer, not an Object;
// locked Objects are only reachable via their list row (ticket 03); hidden ones
// are ghosts a marquee shouldn't scoop up. A Wall's swept region is its segment
// chain, not its bounds (ticket 04) — sweeping the middle of a walled room must
// not scoop up the room.
export function marqueeHits(objects, rect) {
  return (objects ?? [])
    .filter(
      (o) =>
        !isFogLayer(o) &&
        o.visible !== false &&
        o.locked !== true &&
        (o.type === 'wall' || o.type === 'door'
          ? wallHitsRect(o, rect)
          : regionHitsRect(objectRegion(o), rect.x, rect.y, rect.w, rect.h)),
    )
    .map((o) => o.id);
}
