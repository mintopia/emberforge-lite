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

import { wallPathD } from './wall.js';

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

// The Door as an SVG group in Scene Space — one segment, DM View only (players
// never see door geometry, only the light it passes or blocks). The whole
// presentation — the amber door hue, the zoom-stable stroke, the Open state's
// gapped dash — lives in CSS keyed off the classes here, the wall idiom; this
// markup stays bare. The invisible fat `door-hit` twin drawn first is the pick
// surface, armed by CSS only under the tools that pick Doors.
export function doorSvg(d, extraClass = '') {
  const s = normalizeDoor(d);
  if (!s.points.length) return '';
  const path = wallPathD({ points: s.points });
  const cls = `door-object${s.open ? ' is-open' : ''}${extraClass ? ` ${extraClass}` : ''}`;
  return `<g class="${cls}" data-door-id="${s.id ?? ''}"><path class="door-hit" d="${path}" /><path class="door-line" d="${path}" /></g>`;
}
