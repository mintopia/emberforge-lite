// The pure Object list-core (Seam A). No DOM, no network, no disk — just the
// shape of a Scene's ordered `objects[]` stack: the common axes every Object
// carries, the per-type geometry gates, the Fog layer marker, and the one-time
// overlays[] → objects[] migration.
//
// A Scene's content is one ordered array of typed Objects (ADR-0007):
//   { id, type: overlay|measurement|text|drawing|light|wall|door, name, visible, shared, locked, …typeSpecific }
// Array order is the z-order (earlier paints underneath). Every Object carries
// two independent axes — `visible` (off ⇒ hidden on the DM View and the Viewer
// alike) and `shared` (off ⇒ the Viewer never sees it) — plus `locked`, the
// edit-time pin. The exceptions: a Wall and a Door have no `shared` field at
// all (ADR-0010) — their lines are DM chrome, but their occlusion hits both
// views.
// This module owns those common fields; each type's geometry is
// normalised by its own core (overlays.js, measure.js, text.js, drawing.js)
// behind the same Seam-A contract (ADR-0005), so a new Object type is a new
// entry in the registry.
//
// Fog is a layer in the same stack but not an Object (ADR-0008): the ordering
// carries a single marker row `{ id: 'fog', type: 'fog' }` for its z-position.
// Objects below the marker are occluded by fog on the Viewer, Objects above it
// float over; the marker can only be re-ordered — never hidden, locked, shared
// or removed.

import { normalizeOverlay } from './overlays.js';
import { normalizeMeasurement } from './measure.js';
import { normalizeText } from './text.js';
import { normalizeDrawing } from './drawing.js';
import { normalizeLight, normalizeLighting } from './light.js';
import { normalizeEffect } from './effect.js';
import { normalizeWall } from './wall.js';
import { normalizeDoor } from './door.js';
import { normalizeToken } from './token.js';

export const FOG_LAYER_ID = 'fog';

// The Fog marker row. A bare `{ id, type }` — deliberately no visible/shared/
// locked, so nothing can treat it as an Object by accident.
export function fogLayer() {
  return { id: FOG_LAYER_ID, type: 'fog' };
}

export function isFogLayer(entry) {
  return (
    entry != null &&
    typeof entry === 'object' &&
    (entry.type === 'fog' || entry.id === FOG_LAYER_ID)
  );
}

// Each type's geometry, read through its own core's gate so an Object and a
// standalone shape can never normalise differently. The common axes are owned
// here, so the per-type slice carries geometry only.
const GEOMETRY = {
  overlay(o) {
    const g = normalizeOverlay(o);
    return { file: g.file, mime: g.mime, x: g.x, y: g.y, w: g.w, h: g.h, rotation: g.rotation, opacity: g.opacity };
  },
  measurement(o) {
    const g = normalizeMeasurement(o);
    return { shape: g.shape, origin: g.origin, end: g.end, highlight: g.highlight, rotation: g.rotation };
  },
  text(o) {
    const g = normalizeText(o);
    return {
      litBy: g.litBy,
      text: g.text,
      x: g.x,
      y: g.y,
      w: g.w,
      size: g.size,
      font: g.font,
      fill: g.fill,
      outlineColor: g.outlineColor,
      outlineWidth: g.outlineWidth,
      align: g.align,
      bold: g.bold,
      rotation: g.rotation,
      opacity: g.opacity,
    };
  },
  drawing(o) {
    const g = normalizeDrawing(o);
    return { strokes: g.strokes, color: g.color, thickness: g.thickness, rotation: g.rotation, litBy: g.litBy };
  },
  light(o) {
    const g = normalizeLight(o);
    return {
      x: g.x,
      y: g.y,
      color: g.color,
      intensity: g.intensity,
      radius: g.radius,
      falloff: g.falloff,
      lit: g.lit,
      flicker: g.flicker,
      animation: g.animation,
      speed: g.speed,
    };
  },
  // An Effect Region is a shape-clipped, edge-feathered atmosphere Object
  // (ADR-0019). It carries the common Shared axis (born Shared at placement,
  // like a Light) and a pure-data geometry slice — no asset `.file`, so it
  // round-trips through campaign export/import for free. `shape` is the
  // Scene-Space region it fills (circle now; rect/polygon later).
  effect(o) {
    const g = normalizeEffect(o);
    return { kind: g.kind, shape: g.shape, feather: g.feather, color: g.color, density: g.density, speed: g.speed };
  },
  wall(o) {
    const g = normalizeWall(o);
    return { points: g.points, closed: g.closed };
  },
  door(o) {
    const g = normalizeDoor(o);
    return { points: g.points, open: g.open };
  },
  // A Token is a chip standing where the party stands, with an embedded light
  // and a Vision (ADR-0013).
  // Like a Wall/Door it carries no Shared axis — the chip is DM chrome players
  // never see, while its light illuminates both views; the strip below drops a
  // stray one. The geometry gate owns position, label, colour, the None-or-
  // Light-slice `light`, and the darkvision Vision.
  token(o) {
    const g = normalizeToken(o);
    return { x: g.x, y: g.y, label: g.label, color: g.color, light: g.light, vision: g.vision };
  },
  // A Group's "geometry" is its ordered members (ADR-0011): a stack within the
  // stack, one level deep. Each child passes back through this same gate, and a
  // child that can't be grouped — a Group (no nesting), the Fog layer, or the
  // Camera — is dropped here, so the store can never wedge an illegal nest in.
  group(o) {
    const src = Array.isArray(o.children) ? o.children : [];
    const children = [];
    for (const c of src) {
      if (!c || typeof c !== 'object') continue;
      if (c.type === 'group' || c.type === 'camera' || isFogLayer(c)) continue;
      children.push(normalizeObject(c));
    }
    return { children };
  },
};

export const OBJECT_TYPES = Object.keys(GEOMETRY);

// Coerce any inbound Object into a valid stored shape — the single gate every
// stored or rendered Object passes through. Common axes default visible-on,
// not-shared (a new Object is composed privately, then revealed — ADR-0007)
// and unlocked; an unknown type falls back to overlay, like the shape cores'
// own fallbacks. `name` is the DM's own label for the object list — empty
// means unnamed (the list derives a per-type default), capped so a stray
// message can't wedge an essay into every row.
export function normalizeObject(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  if (isFogLayer(o)) return fogLayer();
  const type = OBJECT_TYPES.includes(o.type) ? o.type : 'overlay';
  return {
    id: o.id,
    type,
    name: typeof o.name === 'string' ? o.name.trim().slice(0, 80) : '',
    visible: o.visible !== false,
    // A Wall carries no Shared axis at all (ADR-0010): its lines are DM chrome
    // players never see, while a visible Wall occludes both views alike — so
    // the field is absent, not false, and a stray one is stripped right here.
    // A Door is the same kind of thing (ticket 05): its marker is DM chrome,
    // its Closed state occludes both views. A Token (ADR-0013) joins them: its
    // chip is DM-only, but its embedded light illuminates both views, so it has
    // no Shared axis either.
    ...(type === 'wall' || type === 'door' || type === 'token' ? {} : { shared: o.shared === true }),
    locked: o.locked === true,
    ...GEOMETRY[type](o),
  };
}

// Where Fog sits in the stack. A stack with no marker treats Fog as topmost —
// the fixed slot it held before it became movable — so callers can always
// split "below fog" from "above fog" without a special case.
export function fogIndex(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const i = list.findIndex(isFogLayer);
  return i === -1 ? list.length : i;
}

// The render / hit-test / lighting view of the stack (ADR-0011): every Group is
// replaced in place by its members, so a Group draws nothing itself and its
// children paint contiguously at the Group's slot (array order is z, ADR-0007).
// Each member's effective axes resolve restrictive-wins against the Group —
// a hidden / DM-only / locked Group imposes that on every member, a visible /
// Shared / unlocked Group defers to the member's own flag — so a Wall inside a
// hidden Group blocks nothing and a Light inside it emits nothing, without any
// site reading a member's flags raw. Fog and plain Objects pass through
// untouched. The list, selection and edit code keep reading the raw stack;
// only this resolved view feeds the paint.
export function flattenResolved(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const out = [];
  for (const entry of list) {
    if (entry && entry.type === 'group') {
      const gVisible = entry.visible !== false;
      const gShared = entry.shared === true;
      const gLocked = entry.locked === true;
      for (const child of entry.children ?? []) {
        const resolved = {
          ...child,
          visible: gVisible && child.visible !== false,
          locked: gLocked || child.locked === true,
        };
        // A Wall/Door child has no Shared axis to resolve (ADR-0010); leave the
        // field absent rather than minting a false one.
        if ('shared' in child) resolved.shared = gShared && child.shared === true;
        out.push(resolved);
      }
      continue;
    }
    out.push(entry);
  }
  return out;
}

// The inspector object list's display order: top of the list = front of the
// stack (ADR-0007: array order is z-order, earlier paints underneath), so the
// rows are the stack reversed. Each row keeps its stack index — the coordinate
// object/reorder speaks — since display position and array position count from
// opposite ends.
export function objectListRows(objects) {
  const list = Array.isArray(objects) ? objects : [];
  return list.map((entry, stackIndex) => ({ entry, stackIndex })).reverse();
}

// The `toIndex` an object/reorder must carry for a row dropped at `rowIndex` —
// its position among the list's rows (top first) once the dragged row is lifted
// out, which is exactly what an HTML drop handler measures. The stack keeps its
// length across a move, so display position k is stack position N-1-k; a drop
// below every row clamps to the back of the stack.
export function rowDropToStackIndex(objects, rowIndex) {
  const list = Array.isArray(objects) ? objects : [];
  return Math.max(0, list.length - 1 - rowIndex);
}

// The flat sequence of object-list rows as the DM sees them (ticket 06), top of
// the list = front of the stack. A Group row is followed, in place, by its child
// rows in child order — unless the Group is collapsed (`collapsedIds`), which
// folds the children away. Each row is tagged with what dropping there means:
//   { id, kind: 'top' }                      — a top-level Object or the Fog marker
//   { id, kind: 'group' }                    — a Group's own row (a top-level entry)
//   { id, kind: 'child', groupId, childIndex } — a member row inside its Group
// The drag-in / drag-out / child-reorder resolver walks this to turn a flat drop
// index into a stack destination.
export function visibleObjectRows(objects, collapsedIds = new Set()) {
  const rows = [];
  for (const { entry } of objectListRows(objects)) {
    if (entry && entry.type === 'group') {
      rows.push({ id: entry.id, kind: 'group' });
      if (!collapsedIds.has(entry.id)) {
        (entry.children ?? []).forEach((c, childIndex) =>
          rows.push({ id: c.id, kind: 'child', groupId: entry.id, childIndex }),
        );
      }
    } else {
      rows.push({ id: entry.id, kind: 'top' });
    }
  }
  return rows;
}

// Where a list drag lands, in store terms (ticket 06). `dragId` is the row being
// dragged — or, for a multi-select drag, the whole set of dragged ids (a Set or
// array); the drop then relocates the block, so the resolver measures against
// every moving row lifted out, not just the pressed one. `rowIndex` is the flat
// drop position the HTML handler measured among the rows with the dragged one(s)
// lifted out. Returns one of:
//   { reorder: toIndex }            — a plain top-level shuffle (object/reorder)
//   { toGroupId, toIndex }          — a drop into a Group's children (object/move)
//   { toGroupId: null, toIndex }    — a splice out to the main stack (object/move)
// or null when the drag can't land there (a Group can't nest one level, Fog never
// joins a Group). Dropping before a Group's first child (right after its row) is
// index 0 inside it; dropping before a top-level or Group row is a top-level slot.
// A multi-drag always resolves to object/move (a plain reorder can't express a
// block that spans the main stack and a Group's children).
export function objectListDropTarget(objects, collapsedIds, dragId, rowIndex) {
  const list = Array.isArray(objects) ? objects : [];
  const dragIds = dragId instanceof Set ? dragId : new Set(Array.isArray(dragId) ? dragId : [dragId]);
  if (dragIds.size === 0) return null;
  const dragEntries = [...dragIds].map((id) => findAnyEntry(list, id));
  if (dragEntries.some((e) => !e)) return null;
  const isBatch = dragIds.size > 1;
  const rows = visibleObjectRows(list, collapsedIds).filter((r) => !dragIds.has(r.id));
  const before = rowIndex < rows.length ? rows[rowIndex] : null;
  const dragHasGroup = dragEntries.some((e) => e.type === 'group');
  const dragHasFog = dragEntries.some((e) => isFogLayer(e));

  // The destination context: the Group the drop lands inside, or top-level.
  // Dropping before a child row lands in that child's Group at the child's index;
  // before a Group row or a top-level row (or past the end) lands at top level.
  const destGroupId = before && before.kind === 'child' ? before.groupId : null;

  if (destGroupId !== null) {
    // A Group never nests and Fog never joins a Group (ADR-0011) — one such row in
    // the batch refuses the whole drop, so it snaps back rather than land wrong.
    if (dragHasGroup || dragHasFog) return null;
    return { toGroupId: destGroupId, toIndex: before.childIndex };
  }

  // Top level. If any dragged row currently lives inside a Group, this is a
  // drag-out (object/move to the main stack); otherwise a plain reorder. The
  // top-level toIndex counts the top-level entries that sit ahead of the drop
  // in the stack (rows render front-first, the stack is that reversed).
  const topId = before && (before.kind === 'top' || before.kind === 'group') ? before.id : null;
  const toIndex = topLevelInsertIndex(list, dragIds, topId);
  const insideGroup = [...dragIds].some((id) => groupOfMember(list, id) !== null);
  if (isBatch || insideGroup) return { toGroupId: null, toIndex };
  return { reorder: toIndex };
}

// The raw stack entry for an id — a top-level Object/Group/Fog, or a Group member.
function findAnyEntry(list, id) {
  for (const o of list) {
    if (o.id === id) return o;
    if (o && o.type === 'group') {
      const c = (o.children ?? []).find((x) => x.id === id);
      if (c) return c;
    }
  }
  return null;
}

// The Group id that owns a member, or null when the id is top-level.
function groupOfMember(list, id) {
  const g = list.find((o) => o && o.type === 'group' && (o.children ?? []).some((c) => c.id === id));
  return g ? g.id : null;
}

// The stack index a top-level insert lands at, dropping *before* top-level entry
// `beforeId` (null = past the last row, the back of the stack). The dragged
// row(s) are lifted out first, so the target counts the remaining top-level
// entries: a drop before entry E lands just above E once the moved slots are
// accounted for. `dragIds` is the set of ids being moved (one, or a selection).
function topLevelInsertIndex(list, dragIds, beforeId) {
  const remaining = list.filter((o) => !dragIds.has(o.id));
  if (beforeId == null) return 0; // past the last visible row = back of the stack
  const bi = remaining.findIndex((o) => o.id === beforeId);
  if (bi === -1) return remaining.length; // shouldn't happen; land on top
  // Rows are front-first, the stack is reversed: dropping before display entry
  // `beforeId` lands just above it in the stack, i.e. at its index + 1.
  return bi + 1;
}

// One Scene's overlays[] → objects[] migration (ADR-0007). Existing overlays
// become `type:'overlay', shared:true` in their old z-order — a visible overlay
// was on the players' screen before the two axes existed, so migrating it
// not-shared would yank it off mid-campaign. The Fog marker lands on top, the
// fixed slot it occupied in the old layer cake (ADR-0008). Idempotent: an
// already-migrated scene just re-normalises (and regains a lost Fog marker), so
// the Store can run it on every load.
export function migrateSceneObjects(scene) {
  const s = scene && typeof scene === 'object' ? scene : {};
  let objects;
  if (Array.isArray(s.objects)) {
    // Re-normalise, keeping only the first Fog marker — the stack carries
    // exactly one (ADR-0008), whatever a hand-edited save might hold.
    let seenFog = false;
    objects = [];
    for (const o of s.objects) {
      if (isFogLayer(o)) {
        if (seenFog) continue;
        seenFog = true;
      }
      objects.push(normalizeObject(o));
    }
  } else {
    objects = (s.overlays ?? []).map((o) => normalizeObject({ ...o, type: 'overlay', shared: true }));
  }
  if (!objects.some(isFogLayer)) objects.push(fogLayer());
  const { overlays, ...rest } = s;
  // The Ambient Light rides the same lazy migration: a Scene from before
  // lighting existed has no `lighting` field, and the gate's default (level 1,
  // white) renders pixel-identically to no lighting at all (ADR-0009).
  // Player Vision (ADR-0013) rides it too: a Scene from before Tokens existed
  // has no `playerVision` field, and the default (off) is exactly today's
  // behaviour — no vision gating, no Explored stamping — so every saved Scene
  // is untouched until the DM opts in from the Lighting tab.
  return { ...rest, objects, lighting: normalizeLighting(s.lighting), playerVision: s.playerVision === true };
}

// The whole library's migration: every Scene in every Campaign, everything else
// untouched. The Store runs this on construction, so a legacy library.json (or
// an in-memory seed from an old test) is migrated before the first message.
export function migrateLibrary(state) {
  const s = state && typeof state === 'object' ? state : {};
  return {
    ...s,
    campaigns: (s.campaigns ?? []).map((c) => ({
      ...c,
      scenes: (c.scenes ?? []).map(migrateSceneObjects),
    })),
  };
}
