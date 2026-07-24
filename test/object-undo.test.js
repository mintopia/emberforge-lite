// The pure inverse-derivation core for Object edits (issue #104, ADR-0021).
//
// Every undoable Object edit hangs off one question: "what message puts this
// back?". That question is answered here, with no DOM, no network and no clock —
// given the Scene's objects as they stood *before* an edit and the message about
// to be sent, produce the pair of message lists Undo and Redo replay. app.js
// wraps them in the opaque commands the stack in undo.js stores.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  locate,
  inverseFor,
  createdEntry,
  isCreate,
  coalesceKey,
  mergeEntries,
} from '../public/object-undo.js';

const SCENE = 'scene-1';
// A stub display name: the real one lives in app.js and knows every type's
// fallback wording. The module only needs *a* name, so the tests pin the label
// shape without dragging the editor in.
const name = (o) => o.name ?? o.type;

const light = (id, extra = {}) => ({ id, type: 'light', x: 1, y: 1, lit: true, color: '#fff', ...extra });
const fog = { id: 'fog', type: 'fog' };

// A stack with the Fog marker at the bottom, the way a real Scene carries it —
// indices in a restore are real stack indices, Fog counted.
const stack = (...objects) => [fog, ...objects];

// --- locate -------------------------------------------------------------------

test('locate finds a top-level Object with its real stack index', () => {
  const objects = stack(light('a'), light('b'));
  const at = locate(objects, 'b');
  assert.equal(at.object.id, 'b');
  assert.equal(at.index, 2, 'the index counts the Fog marker, like the server stack');
  assert.equal(at.groupId, null);
});

test('locate reaches inside a Group and reports the member’s index within it', () => {
  const group = { id: 'g', type: 'group', children: [light('a'), light('b')] };
  const at = locate(stack(group), 'b');
  assert.equal(at.object.id, 'b');
  assert.equal(at.index, 1, 'the index is the child slot, not the top-level one');
  assert.equal(at.groupId, 'g');
});

test('locate returns null for an unknown id', () => {
  assert.equal(locate(stack(light('a')), 'nope'), null);
});

// --- update: the inverse is the old value of exactly the patched keys ----------

test('an update inverts to the previous value of every key it touched', () => {
  const objects = stack(light('a', { x: 10, y: 20, color: '#abc' }));
  const message = { type: 'object/update', id: SCENE, objectId: 'a', patch: { x: 99, color: '#fff' } };
  const { undo, redo } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo, [
    { type: 'object/update', id: SCENE, objectId: 'a', patch: { x: 10, color: '#abc' } },
  ]);
  assert.deepEqual(redo, [message], 'redo is the very message the edit sent');
});

test('an update that touches a key the Object lacks inverts to null, not undefined', () => {
  // A patch can introduce a field (a Token gaining a light). Undo has to clear
  // it, and `undefined` would vanish through JSON on the wire.
  const objects = stack({ id: 't', type: 'token', x: 1, y: 1 });
  const message = { type: 'object/update', id: SCENE, objectId: 't', patch: { light: { radius: 30 } } };
  const { undo } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo[0].patch, { light: null });
});

test('an update on a Group member inverts against the member, not the Group', () => {
  const group = { id: 'g', type: 'group', children: [light('a', { x: 5 })] };
  const message = { type: 'object/update', id: SCENE, objectId: 'a', patch: { x: 50 } };
  const { undo } = inverseFor({ message, objects: stack(group), displayName: name });
  assert.deepEqual(undo[0], { type: 'object/update', id: SCENE, objectId: 'a', patch: { x: 5 } });
});

test('an update that changes nothing is not an edit', () => {
  const objects = stack(light('a', { x: 10 }));
  const message = { type: 'object/update', id: SCENE, objectId: 'a', patch: { x: 10 } };
  assert.equal(inverseFor({ message, objects, displayName: name }), null);
});

// --- the state axes -----------------------------------------------------------

for (const [type, key] of [
  ['object/set-visible', 'visible'],
  ['object/set-shared', 'shared'],
  ['object/set-lock', 'locked'],
]) {
  test(`${type} inverts to the axis's old value`, () => {
    const objects = stack(light('a', { [key]: false }));
    const message = { type, id: SCENE, objectId: 'a', [key]: true };
    const { undo, redo } = inverseFor({ message, objects, displayName: name });
    assert.deepEqual(undo, [{ type, id: SCENE, objectId: 'a', [key]: false }]);
    assert.deepEqual(redo, [message]);
  });
}

test('each axis inverts against its own default, not a shared guess', () => {
  // normalizeObject defaults `visible` on but `shared` and `locked` off
  // (objects.js). An Object that carries none of the three must inevert to those
  // defaults, or Undo would silently flip an axis the DM never touched.
  const bare = { id: 'a', type: 'light', x: 1, y: 1 };
  const inv = (type, key, to) =>
    inverseFor({ message: { type, id: SCENE, objectId: 'a', [key]: to }, objects: stack(bare), displayName: name });
  assert.deepEqual(inv('object/set-visible', 'visible', false).undo[0].visible, true, 'visible defaults on');
  assert.deepEqual(inv('object/set-shared', 'shared', true).undo[0].shared, false, 'shared defaults off');
  assert.deepEqual(inv('object/set-lock', 'locked', true).undo[0].locked, false, 'locked defaults off');
  // And a toggle to the value it already holds is not an edit.
  assert.equal(inv('object/set-shared', 'shared', false), null);
  assert.equal(inv('object/set-visible', 'visible', true), null);
});

test('an axis label says which way the toggle went', () => {
  const objects = stack(light('a', { name: 'Torch' }));
  const label = (type, key, to) =>
    inverseFor({ message: { type, id: SCENE, objectId: 'a', [key]: to }, objects, displayName: name })?.label;
  assert.equal(label('object/set-visible', 'visible', false), 'Hide Torch');
  assert.equal(label('object/set-shared', 'shared', true), 'Share Torch');
  assert.equal(label('object/set-lock', 'locked', true), 'Lock Torch');
});

test('a rename inverts to the old name', () => {
  const objects = stack(light('a', { name: 'Torch' }));
  const message = { type: 'object/rename', id: SCENE, objectId: 'a', name: 'Brazier' };
  const { undo, label } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo, [{ type: 'object/rename', id: SCENE, objectId: 'a', name: 'Torch' }]);
  assert.match(label, /^Rename/);
});

// --- reorder and move ---------------------------------------------------------

test('a reorder inverts to the slot it came from', () => {
  const objects = stack(light('a'), light('b'), light('c'));
  const message = { type: 'object/reorder', id: SCENE, objectId: 'c', toIndex: 1 };
  const { undo } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo, [{ type: 'object/reorder', id: SCENE, objectId: 'c', toIndex: 3 }]);
});

test('a move out of a Group inverts back into it, at its old child slot', () => {
  const group = { id: 'g', type: 'group', children: [light('a'), light('b')] };
  const message = { type: 'object/move', id: SCENE, objectId: 'b', toGroupId: null, toIndex: 0 };
  const { undo } = inverseFor({ message, objects: stack(group), displayName: name });
  assert.deepEqual(undo, [{ type: 'object/move', id: SCENE, objectId: 'b', toGroupId: 'g', toIndex: 1 }]);
});

test('a multi-select move inverts each id back, in stack order so the slots land right', () => {
  const objects = stack(light('a'), light('b'), light('c'));
  const message = { type: 'object/move', id: SCENE, objectIds: ['c', 'a'], toGroupId: null, toIndex: 1 };
  const { undo } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo, [
    { type: 'object/move', id: SCENE, objectId: 'a', toGroupId: null, toIndex: 1 },
    { type: 'object/move', id: SCENE, objectId: 'c', toGroupId: null, toIndex: 3 },
  ]);
});

// --- remove: the case object/restore exists for ---------------------------------

test('a remove inverts to a restore of the whole Object at its exact slot', () => {
  const victim = light('b', { name: 'Brazier', locked: true });
  const objects = stack(light('a'), victim, light('c'));
  const message = { type: 'object/remove', id: SCENE, objectId: 'b' };
  const { undo, redo, label } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo, [{ type: 'object/restore', id: SCENE, object: victim, toIndex: 2, toGroupId: null }]);
  assert.deepEqual(redo, [message]);
  assert.match(label, /^Delete/);
});

test('a removed Group carries its members into the restore, ids and all', () => {
  const group = { id: 'g', type: 'group', name: 'Braziers', children: [light('a'), light('b')] };
  const objects = stack(group);
  const message = { type: 'object/remove', id: SCENE, objectId: 'g' };
  const { undo } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo[0].object.children.map((c) => c.id), ['a', 'b']);
});

test('removing a Group member restores it back inside the Group', () => {
  const group = { id: 'g', type: 'group', children: [light('a'), light('b')] };
  const message = { type: 'object/remove', id: SCENE, objectId: 'b' };
  const { undo } = inverseFor({ message, objects: stack(group), displayName: name });
  assert.deepEqual(undo[0], {
    type: 'object/restore',
    id: SCENE,
    object: light('b'),
    toIndex: 1,
    toGroupId: 'g',
  });
});

test('the restore snapshot is a copy — a later mutation of the live Object can’t reach it', () => {
  const victim = light('b', { x: 1 });
  const objects = stack(victim);
  const { undo } = inverseFor({
    message: { type: 'object/remove', id: SCENE, objectId: 'b' },
    objects,
    displayName: name,
  });
  victim.x = 999;
  assert.equal(undo[0].object.x, 1, 'the entry holds the Object as it was at delete time');
});

// --- ungroup ------------------------------------------------------------------

test('an ungroup inverts to a restore of the Group, which sweeps the loose members back in', () => {
  const group = { id: 'g', type: 'group', children: [light('a'), light('b')] };
  const objects = stack(light('z'), group);
  const message = { type: 'object/ungroup', id: SCENE, objectId: 'g' };
  const { undo, redo } = inverseFor({ message, objects, displayName: name });
  assert.deepEqual(undo, [{ type: 'object/restore', id: SCENE, object: group, toIndex: 2, toGroupId: null }]);
  assert.deepEqual(redo, [message], 'redo re-dissolves the same Group id — stable across cycles');
});

// --- the creates, which need the echo to learn what was minted ------------------

test('add, paste and group are creates: their inverse waits for the echo', () => {
  assert.equal(isCreate({ type: 'object/add' }), true);
  assert.equal(isCreate({ type: 'object/paste' }), true);
  assert.equal(isCreate({ type: 'object/group' }), true);
  assert.equal(isCreate({ type: 'object/remove' }), false);
  assert.equal(isCreate({ type: 'object/update' }), false);
});

test('a create resolves against the echo: undo removes what appeared, redo restores it', () => {
  const before = stack(light('a'));
  const after = stack(light('a'), light('new', { name: 'Torch' }));
  const entry = createdEntry({
    message: { type: 'object/add', id: SCENE },
    before,
    after,
    sceneId: SCENE,
    displayName: name,
  });
  assert.deepEqual(entry.undo, [{ type: 'object/remove', id: SCENE, objectId: 'new' }]);
  assert.deepEqual(
    entry.redo,
    [{ type: 'object/restore', id: SCENE, object: light('new', { name: 'Torch' }), toIndex: 2, toGroupId: null }],
    'redo restores the exact snapshot, so a second add never mints a second id',
  );
  assert.match(entry.label, /^Add/);
});

test('a group create undoes by ungrouping the minted Group and redoes by restoring it', () => {
  const before = stack(light('a'), light('b'));
  const group = { id: 'g', type: 'group', children: [light('a'), light('b')] };
  const after = stack(group);
  const entry = createdEntry({
    message: { type: 'object/group', id: SCENE, objectIds: ['a', 'b'] },
    before,
    after,
    sceneId: SCENE,
    displayName: name,
  });
  assert.deepEqual(entry.undo, [{ type: 'object/ungroup', id: SCENE, objectId: 'g' }]);
  assert.deepEqual(entry.redo, [{ type: 'object/restore', id: SCENE, object: group, toIndex: 1, toGroupId: null }]);
  assert.match(entry.label, /Group/);
});

test('a create whose echo shows nothing new records nothing', () => {
  const before = stack(light('a'));
  assert.equal(
    createdEntry({ message: { type: 'object/add', id: SCENE }, before, after: before, sceneId: SCENE, displayName: name }),
    null,
  );
});

test('a create ignores the Fog marker when hunting for what appeared', () => {
  // A Scene that had no stack at all still gains Fog on its first object; the
  // marker is not the thing the DM added.
  const entry = createdEntry({
    message: { type: 'object/add', id: SCENE },
    before: [],
    after: stack(light('new')),
    sceneId: SCENE,
    displayName: name,
  });
  assert.deepEqual(entry.undo, [{ type: 'object/remove', id: SCENE, objectId: 'new' }]);
});

// --- coalescing ---------------------------------------------------------------

test('a stream of updates to the same keys on the same Object shares a coalesce key', () => {
  const a = coalesceKey({ type: 'object/update', objectId: 'x', patch: { x: 1, y: 2 } });
  const b = coalesceKey({ type: 'object/update', objectId: 'x', patch: { y: 9, x: 8 } });
  assert.equal(a, b, 'key order in the patch must not split a drag into two steps');
});

test('a different Object, a different key-set, or a different message kind does not coalesce', () => {
  const base = coalesceKey({ type: 'object/update', objectId: 'x', patch: { x: 1 } });
  assert.notEqual(base, coalesceKey({ type: 'object/update', objectId: 'y', patch: { x: 1 } }));
  assert.notEqual(base, coalesceKey({ type: 'object/update', objectId: 'x', patch: { rotation: 1 } }));
  assert.equal(coalesceKey({ type: 'object/remove', objectId: 'x' }), null, 'a delete is never merged into a stream');
  assert.equal(coalesceKey({ type: 'object/set-lock', objectId: 'x' }), null);
});

// --- labels -------------------------------------------------------------------

test('the label names the action and the Object, so the Edit menu reads plainly', () => {
  const objects = stack(light('a', { name: 'Torch' }));
  const label = (patch) =>
    inverseFor({ message: { type: 'object/update', id: SCENE, objectId: 'a', patch }, objects, displayName: name })
      .label;
  assert.equal(label({ rotation: 45 }), 'Rotate Torch');
  assert.equal(label({ radius: 500 }), 'Resize Torch');
  assert.equal(label({ color: '#000' }), 'Recolour Torch');
  assert.equal(label({ lit: false }), 'Edit Torch');
});

test('a batch of creates claims a different Object each, then folds into one step', () => {
  // A paste of two sends two messages against one echo. Without the claimed set
  // both would name the same new Object and the second entry would be a lie.
  const before = stack(light('a'));
  const after = stack(light('a'), light('p1'), light('p2'));
  const message = { type: 'object/paste', id: SCENE };
  const claimed = new Set();
  const first = createdEntry({ message, before, after, sceneId: SCENE, displayName: name, claimed });
  claimed.add(first.id);
  const second = createdEntry({ message, before, after, sceneId: SCENE, displayName: name, claimed });
  assert.equal(first.id, 'p1');
  assert.equal(second.id, 'p2', 'the second create takes the next new Object, not the first again');

  const merged = mergeEntries([first, second], 'Paste 2 Objects');
  assert.equal(merged.label, 'Paste 2 Objects');
  assert.deepEqual(
    merged.undo.map((m) => m.objectId),
    ['p2', 'p1'],
    'undo unwinds newest-first',
  );
  assert.deepEqual(
    merged.redo.map((m) => m.object.id),
    ['p1', 'p2'],
    'redo replays in creation order so each restore lands against the stack below it',
  );
});

test('merging one entry (or none) is a no-op', () => {
  const only = { label: 'Add Light', undo: [], redo: [] };
  assert.equal(mergeEntries([only]), only);
  assert.equal(mergeEntries([null, null]), null);
  assert.equal(mergeEntries([]), null);
});

test('undoing a Group puts scattered members back at their own slots', () => {
  // object/group lifts members out of wherever they sat and drops the Group at
  // the frontmost one's slot, so plain ungroup would splice them back
  // *contiguously* — an Object grouped from index 1 would resurface above the
  // non-members that used to cover it. The reorders put each one home.
  const before = stack(light('a'), light('x'), light('b'));
  const group = { id: 'g', type: 'group', children: [light('a'), light('b')] };
  const after = stack(light('x'), group);
  const entry = createdEntry({
    message: { type: 'object/group', id: SCENE, objectIds: ['a', 'b'] },
    before,
    after,
    sceneId: SCENE,
    displayName: name,
  });
  assert.deepEqual(entry.undo[0], { type: 'object/ungroup', id: SCENE, objectId: 'g' });
  assert.deepEqual(
    entry.undo.slice(1),
    [
      { type: 'object/reorder', id: SCENE, objectId: 'a', toIndex: 1 },
      { type: 'object/reorder', id: SCENE, objectId: 'b', toIndex: 3 },
    ],
    'each member is sent back to the index it held, lowest first',
  );
});

test('undoing a Group of already-adjacent members needs no reordering', () => {
  const before = stack(light('a'), light('b'));
  const group = { id: 'g', type: 'group', children: [light('a'), light('b')] };
  const entry = createdEntry({
    message: { type: 'object/group', id: SCENE, objectIds: ['a', 'b'] },
    before,
    after: stack(group),
    sceneId: SCENE,
    displayName: name,
  });
  assert.equal(entry.undo.length, 1, 'the ungroup alone already lands them right');
});

test('no inverse is ever built from a command that re-mints ids', () => {
  // The rule the whole module rests on. object/add mints a fresh id and
  // object/paste re-mints a Group's children, so neither can put an Object
  // back — a renamed id silently kills every older entry that names it.
  // Asserted over the messages actually emitted, across every kind of edit.
  const objects = stack(light('a'), { id: 'g', type: 'group', children: [light('m')] });
  const emitted = [
    inverseFor({ message: { type: 'object/remove', id: SCENE, objectId: 'a' }, objects, displayName: name }),
    inverseFor({ message: { type: 'object/remove', id: SCENE, objectId: 'g' }, objects, displayName: name }),
    inverseFor({ message: { type: 'object/remove', id: SCENE, objectId: 'm' }, objects, displayName: name }),
    inverseFor({ message: { type: 'object/ungroup', id: SCENE, objectId: 'g' }, objects, displayName: name }),
    inverseFor({ message: { type: 'object/update', id: SCENE, objectId: 'a', patch: { x: 9 } }, objects, displayName: name }),
    inverseFor({ message: { type: 'object/reorder', id: SCENE, objectId: 'a', toIndex: 2 }, objects, displayName: name }),
    createdEntry({
      message: { type: 'object/add', id: SCENE },
      before: stack(),
      after: stack(light('new')),
      sceneId: SCENE,
      displayName: name,
    }),
  ];
  assert.ok(emitted.every(Boolean), 'every case produced an entry');
  const types = new Set(emitted.flatMap((e) => [...e.undo, ...e.redo]).map((m) => m.type));
  assert.equal(types.has('object/add'), false, 'add mints a fresh id — never an inverse');
  assert.equal(types.has('object/paste'), false, 'paste re-mints a Group’s children');
  assert.ok(types.has('object/restore'), 'restoring is how an Object comes back');
});
