// The pure copy/paste clipboard core (Seam A, ticket 03). No DOM, no network,
// no navigator.clipboard — just the shape of an internal in-memory payload and
// the geometry a paste applies. The DM View keeps one live payload in a module
// variable (lost on reload) and drives it through here; the store lands the
// pasted descriptors like any other object/add.
//
// A payload is a frozen snapshot of the copied Objects with their ids stripped
// (paste mints fresh ones) plus the payload's bounding-box centre — the anchor
// a paste pins to the cursor (or the DM View centre). Every state axis is
// copied as-is EXCEPT lock: a paste always arrives unlocked, whatever the copy
// held (the map ruling — pins are per-placement, not per-shape). Groups will
// ride the same seam in ticket 06: a Group is just another Object here, so its
// snapshot and re-anchor flow through unchanged.

import { groupBounds } from './selection.js';
import { translateDrawing } from './drawing.js';

// Snapshot the picked Objects into a clipboard payload, or null when there's
// nothing to copy. Each item is a structural clone with its id removed, so a
// later edit to the source can't leak into the payload and paste is free to
// mint fresh ids. `center` is the combined bounding-box centre — what a paste
// pins to the anchor so the payload keeps its on-screen relationship to the
// pointer.
export function copyPayload(objects) {
  const picked = Array.isArray(objects) ? objects : [];
  if (picked.length === 0) return null;
  const box = groupBounds(picked);
  const center = box ? { x: box.x + box.w / 2, y: box.y + box.h / 2 } : null;
  const items = picked.map((o) => {
    const { id, ...rest } = structuredClone(o);
    return rest;
  });
  return { items, center };
}

// Slide one snapshotted Object by a Scene-Space delta — the per-type geometry
// the group-move gesture already speaks, kept in lock-step with it so a pasted
// shape lands exactly where a dragged one would. Returns a fresh object; the
// input is never mutated.
function translateObject(o, dx, dy) {
  if (o.type === 'group') {
    // A Group carries no geometry of its own (ADR-0011): sliding it slides each
    // member by the same delta, so the unit keeps its internal layout. One level
    // deep, so no child is itself a Group — the recursion bottoms out at once.
    return { ...o, children: (o.children ?? []).map((c) => translateObject(c, dx, dy)) };
  }
  if (o.type === 'drawing') {
    return { ...o, ...translateDrawing(o, dx, dy) };
  }
  if (o.type === 'measurement') {
    return {
      ...o,
      origin: { x: o.origin.x + dx, y: o.origin.y + dy },
      end: { x: o.end.x + dx, y: o.end.y + dy },
    };
  }
  if (o.type === 'wall' || o.type === 'door') {
    return { ...o, points: o.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  }
  // overlay, text, light — a top-left / point placement translated in place.
  return { ...o, x: o.x + dx, y: o.y + dy };
}

// Produce fresh object descriptors from a payload, translated so its centre
// lands on `anchor`, always unlocked, each with a freshly minted id. Empty or
// null payloads yield nothing. `newId` mints ids the way the store's own
// injectable minter does, so a caller can hand out stable ids in a test.
export function pastePayload(payload, anchor, newId) {
  const items = payload?.items;
  if (!Array.isArray(items) || items.length === 0) return [];
  const c = payload.center ?? { x: 0, y: 0 };
  const dx = anchor.x - c.x;
  const dy = anchor.y - c.y;
  return items.map((o) => ({ ...translateObject(o, dx, dy), id: newId(), locked: false }));
}
