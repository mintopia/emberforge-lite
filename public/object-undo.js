// What puts an Object edit back (issue #104, ADR-0021). Pure: no DOM, no
// network, no clock — given the Scene's objects as they stood before an edit and
// the message about to be sent, this derives the messages Undo and Redo replay.
// app.js wraps them into the opaque commands the stack in undo.js stores, so the
// stack still knows nothing about Objects and a Fog snapshot can ride it too.
//
// The shape of every answer here is the same: undo and redo are both *ordinary
// messages*, so applying either is a plain `sync.send` — the server applies it,
// bumps `rev`, and the change reaches the Viewer with no undo-specific contract.
//
// The one rule everything else follows from: **ids must not churn.** Every entry
// in the Undo History names the ids it edited, so a restore that re-mints an id
// silently kills every older entry that touches it. That is why an Object comes
// back through `object/restore` (which trusts the descriptor whole) rather than
// `object/add` or `object/paste`, and why a redo of a create restores the
// snapshot instead of re-running the create.

import { isFogLayer } from './objects.js';

// Where an Object lives right now: the object itself, the index of the slot it
// occupies, and the Group holding it (null at the top level). Indices are real
// stack indices with the Fog marker counted, because that is what the server
// splices against.
export function locate(objects, id) {
  const list = objects ?? [];
  const top = list.findIndex((o) => !isFogLayer(o) && o.id === id);
  if (top !== -1) return { object: list[top], index: top, groupId: null };
  for (const g of list) {
    if (g?.type !== 'group' || !Array.isArray(g.children)) continue;
    const ci = g.children.findIndex((c) => c.id === id);
    if (ci !== -1) return { object: g.children[ci], index: ci, groupId: g.id };
  }
  return null;
}

// A detached copy of an Object, members and all. An entry can sit on the stack
// for the rest of the session, so it must not hold a reference into live state
// that later edits mutate under it.
function snapshot(object) {
  return structuredClone(object);
}

// A restore built straight from what `locate` returned — the object, its slot,
// and the Group holding it travel together, so they are passed together.
function restoreOf(sceneId, at) {
  return { type: 'object/restore', id: sceneId, object: snapshot(at.object), toIndex: at.index, toGroupId: at.groupId };
}

// Which messages create an Object, and so can't be inverted until the echo says
// what the server minted. Everything else is answerable from the pre-edit state
// alone. (`object/paste` mints the id client-side, but a pasted Group's children
// are re-minted by the server, so it learns from the echo like the others.)
const CREATES = new Set(['object/add', 'object/paste', 'object/group']);

export function isCreate(message) {
  return CREATES.has(message?.type);
}

// The messages that stream at frame rate during one gesture — a drag, a slider —
// and must collapse to a single undo step. Two sends share a key when they are
// the same kind of edit to the same Object: same message type, same target, same
// set of patched fields. Key order inside the patch is irrelevant, so a drag that
// happens to serialize `{y, x}` one frame doesn't split the step in two. Null for
// anything discrete (a delete, an axis toggle) — those never merge into a stream.
export function coalesceKey(message) {
  if (message?.type !== 'object/update' || !message.patch) return null;
  return `${message.objectId}:${Object.keys(message.patch).sort().join(',')}`;
}

// The action name the Edit menu appends ("Undo Rotate Torch"). Keyed off what the
// patch actually touched, so the menu names the edit the DM just made rather than
// a generic "Edit".
const PATCH_VERBS = [
  [['rotation'], 'Rotate'],
  [['w', 'h', 'size', 'radius', 'thickness', 'outlineWidth'], 'Resize'],
  [['x', 'y', 'origin', 'end', 'points', 'strokes'], 'Move'],
  [['text'], 'Edit Text'],
  [['name'], 'Rename'],
  [['color', 'fill', 'outlineColor'], 'Recolour'],
  [['opacity'], 'Fade'],
];

function patchVerb(patch) {
  // An Effect Region carries its geometry one level down, in `shape` — so a
  // resize and a move both look like the single key `shape` from out here.
  // Reading through it is what keeps the menu saying Resize rather than a
  // shrugging "Edit" for a whole Object type.
  const keys = Object.keys(patch ?? {});
  const fields = keys.includes('shape') && patch.shape ? [...keys, ...Object.keys(patch.shape)] : keys;
  for (const [names, verb] of PATCH_VERBS) {
    if (fields.some((k) => names.includes(k))) return verb;
  }
  return 'Edit';
}

// Derive the pair of message lists for an edit, plus the menu label. Returns null
// when there is nothing to record — an unknown message, a target that isn't
// there, or a patch that changes nothing.
export function inverseFor({ message, objects, displayName }) {
  const sceneId = message?.id;
  const type = message?.type;
  if (!sceneId || !type) return null;
  const name = (o) => displayName?.(o) ?? o?.name ?? o?.type ?? 'Object';

  if (type === 'object/update') {
    const at = locate(objects, message.objectId);
    if (!at || !message.patch) return null;
    const patch = {};
    let changed = false;
    for (const k of Object.keys(message.patch)) {
      // A key the Object doesn't carry yet inverts to an explicit null — the
      // patch is introducing it, and `undefined` would vanish through JSON.
      patch[k] = at.object[k] ?? null;
      if (JSON.stringify(patch[k]) !== JSON.stringify(message.patch[k])) changed = true;
    }
    if (!changed) return null; // a patch that changes nothing is not an edit
    const verb = patchVerb(message.patch);
    return {
      verb,
      label: `${verb} ${name(at.object)}`,
      undo: [{ type, id: sceneId, objectId: message.objectId, patch }],
      redo: [message],
    };
  }

  // The three state axes share one shape: a message carrying a single boolean.
  // Each reads against *its own* default, the way normalizeObject writes them —
  // `visible` is on unless said otherwise, `shared` and `locked` are off (an
  // Object is composed privately and unpinned, ADR-0007). Reading all three the
  // same way would make Undo flip an axis the DM never touched.
  const AXES = {
    'object/set-visible': { key: 'visible', on: true, verbs: ['Show', 'Hide'] },
    'object/set-shared': { key: 'shared', on: false, verbs: ['Share', 'Unshare'] },
    'object/set-lock': { key: 'locked', on: false, verbs: ['Lock', 'Unlock'] },
  };
  if (AXES[type]) {
    const { key, on, verbs } = AXES[type];
    const at = locate(objects, message.objectId);
    if (!at || typeof message[key] !== 'boolean') return null;
    const was = on ? at.object[key] !== false : at.object[key] === true;
    if (was === message[key]) return null;
    const verb = message[key] ? verbs[0] : verbs[1];
    return {
      verb,
      label: `${verb} ${name(at.object)}`,
      undo: [{ type, id: sceneId, objectId: message.objectId, [key]: was }],
      redo: [message],
    };
  }

  if (type === 'object/rename') {
    const at = locate(objects, message.objectId);
    if (!at || typeof message.name !== 'string') return null;
    const was = at.object.name ?? '';
    if (was === message.name) return null;
    return {
      verb: 'Rename',
      label: `Rename ${name(at.object)}`,
      undo: [{ type, id: sceneId, objectId: message.objectId, name: was }],
      redo: [message],
    };
  }

  if (type === 'object/reorder') {
    const at = locate(objects, message.objectId);
    if (!at || at.index === message.toIndex) return null;
    return {
      verb: 'Reorder',
      label: `Reorder ${name(at.object)}`,
      undo: [{ type, id: sceneId, objectId: message.objectId, toIndex: at.index }],
      redo: [message],
    };
  }

  if (type === 'object/move') {
    // Every id goes back to the container and slot it left. They are replayed in
    // ascending original index so each splice lands against a stack that already
    // holds the ones below it — the same order the list itself would rebuild in.
    const ids = Array.isArray(message.objectIds) ? message.objectIds : [message.objectId];
    const homes = ids.map((id) => ({ id, at: locate(objects, id) })).filter((h) => h.at);
    if (!homes.length) return null;
    homes.sort((a, b) => a.at.index - b.at.index);
    return {
      verb: 'Move',
      label: homes.length === 1 ? `Move ${name(homes[0].at.object)}` : `Move ${homes.length} Objects`,
      undo: homes.map((h) => ({
        type,
        id: sceneId,
        objectId: h.id,
        toGroupId: h.at.groupId,
        toIndex: h.at.index,
      })),
      redo: [message],
    };
  }

  if (type === 'object/remove') {
    const at = locate(objects, message.objectId);
    if (!at) return null;
    return {
      verb: 'Delete',
      label: `Delete ${name(at.object)}`,
      undo: [restoreOf(sceneId, at)],
      redo: [message],
    };
  }

  if (type === 'object/ungroup') {
    const at = locate(objects, message.objectId);
    if (!at || at.object.type !== 'group') return null;
    // One restore is the whole inverse: it puts the Group back at its slot and
    // sweeps the members — loose at the top level after the ungroup — back into
    // it. Redo re-dissolves the same Group id, so cycling never churns ids.
    return {
      verb: 'Ungroup',
      label: `Ungroup ${name(at.object)}`,
      undo: [restoreOf(sceneId, { ...at, groupId: null })],
      redo: [message],
    };
  }

  return null; // not an Object edit this rail records
}

// Everything the top-level stack holds, minus the Fog marker — the marker appears
// the first time a Scene gains a stack, and is never the thing the DM created.
function topLevel(objects) {
  return (objects ?? []).filter((o) => !isFogLayer(o));
}

// Resolve a create once its echo lands: whatever top-level Object is there now
// that wasn't before is what the edit made. Undo removes it (or dissolves it,
// for a Group, so its members survive); redo restores that exact snapshot rather
// than re-running the create, so a second pass never mints a second id.
// `claimed` holds the ids an earlier create in the same batch already took — a
// paste of three Objects sends three messages before a single echo answers them
// all, and without it each would claim the same first new Object.
export function createdEntry({ message, before, after, sceneId, displayName, claimed }) {
  const had = new Set(topLevel(before).map((o) => o.id));
  const born = topLevel(after).find((o) => !had.has(o.id) && !claimed?.has(o.id));
  if (!born) return null; // the edit was refused, or changed nothing top-level
  const index = (after ?? []).findIndex((o) => o.id === born.id);
  const name = displayName?.(born) ?? born.name ?? born.type ?? 'Object';
  const isGroup = message?.type === 'object/group';
  const verb = isGroup ? 'Group' : message?.type === 'object/paste' ? 'Paste' : 'Add';
  return {
    id: born.id, // what this create claimed, so the next in the batch skips it
    verb,
    label: isGroup ? `Group ${(message.objectIds ?? []).length} Objects` : `${verb} ${name}`,
    undo: isGroup
      ? [{ type: 'object/ungroup', id: sceneId, objectId: born.id }, ...rehomeMembers(message, before, sceneId)]
      : [{ type: 'object/remove', id: sceneId, objectId: born.id }],
    redo: [restoreOf(sceneId, { object: born, index, groupId: null })],
  };
}

// Grouping gathers members from wherever they sat and drops the Group at the
// frontmost one's slot, so a plain ungroup splices them back *contiguously* —
// an Object grouped from the bottom of the stack would resurface above whatever
// used to cover it. These send each one home. Only the members whose slot the
// ungroup wouldn't already restore are named, lowest index first so each
// reorder lands against a stack that already holds the ones below it.
function rehomeMembers(message, before, sceneId) {
  const homes = (message.objectIds ?? [])
    .map((id) => ({ id, index: (before ?? []).findIndex((o) => o.id === id) }))
    .filter((h) => h.index !== -1)
    .sort((a, b) => a.index - b.index);
  // Already adjacent (and in order) ⇒ the ungroup alone puts them back.
  const contiguous = homes.every((h, i) => i === 0 || h.index === homes[i - 1].index + 1);
  if (contiguous) return [];
  return homes.map((h) => ({ type: 'object/reorder', id: sceneId, objectId: h.id, toIndex: h.index }));
}

// Fold a batch of entries into the single step the DM will expect — a paste of
// three Objects is one Cmd-Z, not three. Undo runs newest-first (the mirror of
// the order they were made); redo replays them in creation order so each lands
// against a stack that already holds the ones below it.
export function mergeEntries(entries, label) {
  const live = (entries ?? []).filter(Boolean);
  if (live.length <= 1) return live[0] ?? null;
  return {
    label: label ?? live[0].label,
    undo: live.map((e) => e.undo).reverse().flat(),
    redo: live.map((e) => e.redo).flat(),
  };
}
