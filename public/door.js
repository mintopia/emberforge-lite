// The pure Door core (Seam A). No DOM, no network, no disk — just the shape of
// a Door Object: one segment in Scene Space that opens and closes (ADR-0010,
// ticket 05). "A wall that can block/unblock is a Door": Closed it blocks
// placed Lights exactly like a wall, Open it doesn't exist for the light math
// — that rule lives in wall.js blockingSegments, the one place "what blocks
// light" is decided. Everything else about a Door's geometry (segments,
// hit-tests, bounds, welds) rides the wall core's helpers, because a Door IS a
// 2-point open chain to them; this module owns only what is Door-specific:
// the exactly-two-points gate, the Open/Closed state, and the DM View's
// amber segment. Like a Wall, a Door has no Shared axis — the axis is
// stripped by objects.js, not here.
//
// A Door's stored geometry is:
//   { points: [{x,y}, {x,y}], open }
// in Scene-Space pixels. Born Closed: a placed door seals its gap immediately.

import { wallPathD, wallSegments, normalizeWall, removeWallSegment } from './wall.js';

export const DOOR_POINTS = 2; // one segment exactly — a Door is a gap-plug, not a chain

function isPoint(p) {
  return p != null && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function round(x) {
  return Math.round(x * 100) / 100;
}

// Coerce an inbound Door's geometry into a valid stored shape — the single
// gate every stored or rendered Door passes through. Junk points drop (never
// zero-filled, the wall-core rule: a phantom endpoint at the origin would
// occlude wrongly), extras trim to the first two, and fewer than two empties
// the Door outright — a doorless gap is nothing, and the store refuses it
// like a shapeless Wall. Coordinates round to 0.01 px (the shared convention,
// and what makes a snapped Door end match a wall vertex exactly).
export function normalizeDoor(d) {
  const o = d && typeof d === 'object' ? d : {};
  let points = (Array.isArray(o.points) ? o.points : [])
    .filter(isPoint)
    .slice(0, DOOR_POINTS)
    .map((p) => ({ x: round(p.x), y: round(p.y) }));
  if (points.length < DOOR_POINTS) points = [];
  return { id: o.id, points, open: o.open === true };
}

// The meaning of clicking a wall segment with the Door tool (ticket 06): the
// segment's two endpoints become a Door in place, and the Wall splits around
// it. Returned as a plan, the fuseDraw/removeWallSegment idiom:
//   null                                    — bad index: nothing converts
//   { door: { points }, wall: <wall plan> } — the Door to add, plus what the
//     conversion does to the Wall:
//       { op: 'remove' }                    — a 2-point wall's only segment
//                                             converted: no wall remains
//       { op: 'update', points, closed }    — a loop opened at the doorway, or
//                                             an open chain trimmed at an end
//       { op: 'split', keep, add }          — an interior segment converted:
//                                             the original keeps the head
//                                             chain, the tail is a new wall
// The wall half is removeWallSegment's plan verbatim (ticket 08's machinery —
// the doorway IS a segment removal, geometrically), except the sole-segment
// case: removal refuses it (a Wall dies by its list row), conversion means it
// (the Door replaces the wall outright). The Door is born Closed by the
// store's gate, so lighting cannot change at the moment of conversion.
// Locked walls are the caller's refusal — locking is a gesture guard, and
// this core owns geometry only.
export function segmentToDoorPlan(w, segIndex) {
  const s = normalizeWall(w);
  const segments = wallSegments(s);
  if (!Number.isInteger(segIndex) || segIndex < 0 || segIndex >= segments.length) return null;
  const door = { points: [{ ...segments[segIndex].a }, { ...segments[segIndex].b }] };
  if (!s.closed && segments.length === 1) return { door, wall: { op: 'remove' } };
  return { door, wall: removeWallSegment(s, segIndex) };
}

// The Door as an SVG group in Scene Space — one segment, DM View only (players
// never see door geometry, only the light it passes or blocks). Closed is the
// solid amber segment; Open fades the same segment to a near-invisible dashed
// ghost — the door barely exists, exactly like it does for the light math
// (Jess's ruling, 2026-07-22: no swung leaf — a Door isn't necessarily a
// rotating door). The whole presentation lives in CSS keyed off the classes
// here, the wall idiom; this markup stays bare. State stays findable at any
// zoom via the door marker — app.js chrome, like a Light's flame chip, not
// part of this core. The invisible fat `door-hit` twin drawn first is the
// pick surface, armed by CSS only under the tools that pick Doors.
export function doorSvg(d, extraClass = '') {
  const s = normalizeDoor(d);
  if (!s.points.length) return '';
  const path = wallPathD({ points: s.points });
  const cls = `door-object${s.open ? ' is-open' : ''}${extraClass ? ` ${extraClass}` : ''}`;
  return `<g class="${cls}" data-door-id="${s.id ?? ''}"><path class="door-hit" d="${path}" /><path class="door-line" d="${path}" /></g>`;
}
