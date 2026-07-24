// Undo/Redo driven through the real reducer (issue #104, ADR-0021).
//
// object-undo.test.js pins the shape of a derived inverse; app-undo-wiring pins
// that app.js hooks it up. Neither proves the thing that actually matters: that
// applying the inverse to a real Scene puts it back. These do — each test edits
// a live store, replays the derived undo, and asserts the Scene is byte-for-byte
// what it was, then replays the redo and asserts the edit is back.
//
// That round trip is the acceptance criteria of #104, so the cases here follow
// them: every Object edit undoable and redoable, a Group delete restoring its
// members in one step, and a repeated cycle never drifting.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.js';
import { inverseFor, createdEntry } from '../public/object-undo.js';

const name = (o) => o.name ?? o.type;

// A store with one Scene that has a background, so Objects can live on it.
// Deterministic ids, the same shape store.test.js uses.
function editor() {
  let n = 0;
  const store = new Store(undefined, { newId: () => `id${++n}` });
  store.apply({ type: 'campaign/create', name: 'C' }); // id1
  store.apply({ type: 'scene/create', campaignId: 'id1', name: 'S' }); // id2
  const sceneId = store.getState().campaigns[0].scenes[0].id;
  store.apply({
    type: 'scene/set-background',
    id: sceneId,
    background: { file: 'bg.png', w: 1600, h: 1000, mime: 'image/png' },
  });
  const objects = () => store.getState().campaigns[0].scenes[0].objects;
  const send = (m) => store.apply({ ...m, id: sceneId });
  return { store, sceneId, objects, send };
}

// Make an edit and hand back the pair of message lists that reverse it — the
// exact thing app.js records, built against the pre-edit Scene.
function edit(ed, message) {
  const before = ed.objects();
  const derived = inverseFor({ message: { ...message, id: ed.sceneId }, objects: before, displayName: name });
  ed.send(message);
  return derived;
}

function create(ed, message) {
  const before = ed.objects();
  ed.send(message);
  return createdEntry({
    message: { ...message, id: ed.sceneId },
    before,
    after: ed.objects(),
    sceneId: ed.sceneId,
    displayName: name,
  });
}

const play = (ed, messages) => messages.forEach((m) => ed.store.apply(m));

// A light placed through paste, so the test controls its id.
const LID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const LID2 = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const LID3 = 'cccccccc-3333-4333-8333-cccccccccccc';
const TID = 'dddddddd-4444-4444-8444-dddddddddddd';
const lightAt = (id, x) => ({ type: 'object/paste', object: { id, type: 'light', x, y: 1 } });
const textAt = (id, x) => ({ type: 'object/paste', object: { id, type: 'text', text: 'Ware', x, y: 1 } });

// The round trip every case runs: undo restores the Scene exactly, redo reapplies
// the edit exactly, and a second lap changes nothing (ids must not drift).
function assertRoundTrip(ed, entry, before, after, what) {
  play(ed, entry.undo);
  assert.deepEqual(ed.objects(), before, `${what}: undo restores the Scene exactly`);
  play(ed, entry.redo);
  assert.deepEqual(ed.objects(), after, `${what}: redo reapplies it exactly`);
  play(ed, entry.undo);
  assert.deepEqual(ed.objects(), before, `${what}: a second lap lands in the same place — no id drift`);
  play(ed, entry.redo);
  assert.deepEqual(ed.objects(), after, `${what}: and forward again`);
}

test('every Object edit undoes and redoes back to the exact Scene', () => {
  const cases = {
    resize: { type: 'object/update', objectId: LID, patch: { radius: 700 } },
    // A Light has no rotation; a Text does, so that is what proves rotate.
    rotate: { type: 'object/update', objectId: TID, patch: { rotation: 45 } },
    rename: { type: 'object/rename', objectId: LID, name: 'Brazier' },
    recolour: { type: 'object/update', objectId: LID, patch: { color: '#123456' } },
    move: { type: 'object/update', objectId: LID, patch: { x: 900 } },
    visible: { type: 'object/set-visible', objectId: LID, visible: false },
    // A pasted Light arrives unshared, so sharing it is the real edit.
    shared: { type: 'object/set-shared', objectId: LID, shared: true },
    locked: { type: 'object/set-lock', objectId: LID, locked: true },
    delete: { type: 'object/remove', objectId: LID },
  };
  for (const [what, message] of Object.entries(cases)) {
    const ed = editor();
    ed.send(lightAt(LID, 100));
    ed.send(lightAt(LID2, 200)); // a bystander, to prove the edit is surgical
    ed.send(textAt(TID, 300));
    const before = ed.objects();
    const entry = edit(ed, message);
    assert.ok(entry, `${what}: the edit is recorded`);
    const after = ed.objects();
    assert.notDeepEqual(after, before, `${what}: the edit actually changed something`);
    assertRoundTrip(ed, entry, before, after, what);
  }
});

test('a reorder undoes back to the slot it came from', () => {
  const ed = editor();
  for (const [id, x] of [[LID, 1], [LID2, 2], [LID3, 3]]) ed.send(lightAt(id, x));
  const before = ed.objects();
  const entry = edit(ed, { type: 'object/reorder', objectId: LID3, toIndex: 1 });
  const after = ed.objects();
  assert.notDeepEqual(after.map((o) => o.id), before.map((o) => o.id), 'the stack really moved');
  assertRoundTrip(ed, entry, before, after, 'reorder');
});

test('deleting a Group restores the Group and every member in one step', () => {
  const ed = editor();
  ed.send(lightAt(LID, 1));
  ed.send(lightAt(LID2, 2));
  ed.send({ type: 'object/group', objectIds: [LID, LID2] });
  const before = ed.objects();
  const gid = before.find((o) => o.type === 'group').id;

  const entry = edit(ed, { type: 'object/remove', objectId: gid });
  assert.equal(ed.objects().some((o) => o.type === 'group'), false, 'the Group is gone, with its members');

  // One undo, one step — and the members come back with the ids they had, which
  // is what keeps older entries in the stack alive.
  assert.equal(entry.undo.length, 1, 'the whole Group is a single message');
  assertRoundTrip(ed, entry, before, ed.objects(), 'group delete');
  play(ed, entry.undo);
  const g = ed.objects().find((o) => o.type === 'group');
  assert.deepEqual(g.children.map((c) => c.id), [LID, LID2], 'member ids survive the round trip');
});

test('an older entry still works after a delete of its Object is undone', () => {
  // The reason ids must not churn. Move a Light, then delete it, then walk both
  // back: the move's undo names an id that has been through a delete/restore.
  const ed = editor();
  ed.send(lightAt(LID, 100));
  const atStart = ed.objects();

  const moved = edit(ed, { type: 'object/update', objectId: LID, patch: { x: 900 } });
  const deleted = edit(ed, { type: 'object/remove', objectId: LID });

  play(ed, deleted.undo); // the Light is back, still at x 900
  assert.equal(ed.objects().find((o) => o.id === LID).x, 900);
  play(ed, moved.undo); // and the older entry still finds it
  assert.deepEqual(ed.objects(), atStart, 'the older step lands, because the id never changed');
});

test('ungroup undoes in one message, sweeping the loose members back in', () => {
  const ed = editor();
  ed.send(lightAt(LID, 1));
  ed.send(lightAt(LID2, 2));
  ed.send({ type: 'object/group', objectIds: [LID, LID2] });
  const before = ed.objects();
  const gid = before.find((o) => o.type === 'group').id;

  const entry = edit(ed, { type: 'object/ungroup', objectId: gid });
  assert.equal(ed.objects().length, 3, 'Fog plus the two loose members');
  assert.equal(entry.undo.length, 1, 'one restore does the whole job');
  assertRoundTrip(ed, entry, before, ed.objects(), 'ungroup');
});

test('add, paste and group undo and redo without ever minting a second id', () => {
  for (const message of [
    { type: 'object/add', object: { type: 'light', x: 5, y: 5 } },
    lightAt(LID3, 7),
  ]) {
    const ed = editor();
    ed.send(lightAt(LID, 1));
    const before = ed.objects();
    const entry = create(ed, message);
    const after = ed.objects();
    assert.ok(entry, 'the create is recorded once its echo lands');
    assert.equal(after.length, before.length + 1);
    assertRoundTrip(ed, entry, before, after, message.type);
  }

  // Grouping is a create too — the server mints the Group id.
  const ed = editor();
  ed.send(lightAt(LID, 1));
  ed.send(lightAt(LID2, 2));
  const before = ed.objects();
  const entry = create(ed, { type: 'object/group', objectIds: [LID, LID2] });
  assertRoundTrip(ed, entry, before, ed.objects(), 'group');
});

test('a member deleted out of a Group is restored inside it, not loose on the stack', () => {
  const ed = editor();
  ed.send(lightAt(LID, 1));
  ed.send(lightAt(LID2, 2));
  ed.send({ type: 'object/group', objectIds: [LID, LID2] });
  const before = ed.objects();

  const entry = edit(ed, { type: 'object/remove', objectId: LID });
  const g = ed.objects().find((o) => o.type === 'group');
  assert.deepEqual(g.children.map((c) => c.id), [LID2], 'the Group survives, one member down');
  assertRoundTrip(ed, entry, before, ed.objects(), 'member delete');
});

test('undoing a Group of scattered members puts every one back where it was', () => {
  // The members are grouped from either side of a bystander, so the Group's
  // slot can't stand in for both. A plain ungroup would splice them back
  // shoulder to shoulder, leaving the lower one above the bystander.
  const ed = editor();
  for (const [id, x] of [[LID, 1], [LID2, 2], [LID3, 3]]) ed.send(lightAt(id, x));
  const before = ed.objects();
  assert.deepEqual(before.map((o) => o.id).slice(1), [LID, LID2, LID3]);

  const entry = create(ed, { type: 'object/group', objectIds: [LID, LID3] });
  const after = ed.objects();
  assert.ok(after.find((o) => o.type === 'group'), 'the Group was made');

  play(ed, entry.undo);
  assert.deepEqual(ed.objects(), before, 'the bystander is back between them, not under both');
  play(ed, entry.redo);
  assert.deepEqual(ed.objects(), after, 'and redo re-gathers exactly');
});

test('walking a whole session backwards lands on the Scene it started from', () => {
  // The real test of a stack: many edits of every kind, then Cmd-Z to the
  // bottom. Any inverse that is even slightly off shows up here as drift.
  const ed = editor();
  ed.send(lightAt(LID, 100));
  ed.send(lightAt(LID2, 200));
  ed.send(textAt(TID, 300));
  const start = ed.objects();

  const stack = [
    edit(ed, { type: 'object/update', objectId: LID, patch: { x: 900, y: 400 } }),
    edit(ed, { type: 'object/rename', objectId: LID, name: 'Brazier' }),
    edit(ed, { type: 'object/set-shared', objectId: LID, shared: true }),
    edit(ed, { type: 'object/update', objectId: TID, patch: { rotation: 90, text: 'Beware' } }),
    edit(ed, { type: 'object/reorder', objectId: LID2, toIndex: 1 }),
    create(ed, { type: 'object/group', objectIds: [LID, LID2] }),
    edit(ed, { type: 'object/set-lock', objectId: TID, locked: true }),
    edit(ed, { type: 'object/remove', objectId: TID }),
  ];
  assert.ok(stack.every(Boolean), 'every edit recorded an entry');
  const end = ed.objects();

  for (const entry of [...stack].reverse()) play(ed, entry.undo);
  assert.deepEqual(ed.objects(), start, 'undo to the bottom restores the opening Scene exactly');
  for (const entry of stack) play(ed, entry.redo);
  assert.deepEqual(ed.objects(), end, 'and redo to the top restores the closing one');
});
