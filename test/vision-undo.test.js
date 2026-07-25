// Unit tests for public/vision-undo.js — the core that decides which edits stamp
// Explored, and wraps their undo entry so Cmd-Z takes the reveal back with them
// (issue #107, ADR-0021 amending ADR-0013). Pure: messages and Object stacks in,
// a verdict out; no DOM, no mask, no clock.
//
// Two halves. `isVisionAffecting` / `touchesVision` are the "does this edit move
// what the party can see" question, answered by Object *type* — over-capturing
// on purpose, because a wrong yes costs a mask copy and a wrong no leaves
// Explored that Undo can't reach. `withMaskRestore` is the wrapper that puts the
// mask back alongside the message, and these pin the order it does it in.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isVisionAffecting,
  isVisionObject,
  needsVisionSnapshot,
  touchesVision,
  withMaskRestore,
  VISION_OBJECT_TYPES,
} from '../public/vision-undo.js';

const token = { id: 't1', type: 'token', x: 10, y: 10 };
const light = { id: 'l1', type: 'light', x: 20, y: 20 };
const wall = { id: 'w1', type: 'wall', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] };
const door = { id: 'd1', type: 'door', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], open: false };
const text = { id: 'x1', type: 'text', text: 'hi', x: 1, y: 1 };
const overlay = { id: 'o1', type: 'overlay', x: 0, y: 0, w: 4, h: 4 };

const stack = [token, light, wall, door, text, overlay];

// --- which Objects the party sees by ------------------------------------------

test('the four types the vision solve reads are vision Objects; paint is not', () => {
  assert.deepEqual(VISION_OBJECT_TYPES, ['token', 'light', 'wall', 'door']);
  for (const o of [token, light, wall, door]) assert.equal(isVisionObject(o), true, o.type);
  for (const o of [text, overlay, { id: 'm', type: 'measurement' }, { id: 'e', type: 'effect' }]) {
    assert.equal(isVisionObject(o), false, o.type);
  }
  assert.equal(isVisionObject(null), false);
  assert.equal(isVisionObject('wall'), false);
});

test('a Group is asked of its members — a grouped Wall still blocks (ADR-0011)', () => {
  assert.equal(isVisionObject({ id: 'g', type: 'group', children: [text, wall] }), true);
  assert.equal(isVisionObject({ id: 'g', type: 'group', children: [text, overlay] }), false);
  assert.equal(isVisionObject({ id: 'g', type: 'group', children: [] }), false);
  assert.equal(isVisionObject({ id: 'g', type: 'group' }), false);
});

test('touchesVision looks ids up through Groups — a member is edited by its own id', () => {
  const grouped = [text, { id: 'g', type: 'group', children: [overlay, wall] }];
  assert.equal(touchesVision(grouped, ['w1']), true, 'the Wall inside the Group');
  assert.equal(touchesVision(grouped, ['o1']), false);
  assert.equal(touchesVision(grouped, ['g']), true, 'the Group itself, by its members');
  assert.equal(touchesVision(grouped, ['nope']), false);
  assert.equal(touchesVision(grouped, []), false);
  assert.equal(touchesVision(null, ['w1']), false);
  assert.equal(touchesVision(grouped, null), false);
});

// --- which messages move what the party can see -------------------------------

test('the Scene’s two vision settings always count', () => {
  assert.equal(isVisionAffecting({ type: 'scene/set-lighting', id: 's', lighting: { level: 0.8 } }, stack), true);
  assert.equal(isVisionAffecting({ type: 'scene/set-player-vision', id: 's', playerVision: true }, stack), true);
});

test('the Scene settings that are not about sight do not', () => {
  // The Grid is the Scene's measure, and ADR-0021's list of vision-affecting
  // edits does not carry it; the Camera and the tile cache are outside Undo.
  for (const type of ['scene/set-grid', 'scene/set-camera', 'scene/set-tiles', 'scene/set-background']) {
    assert.equal(isVisionAffecting({ type, id: 's' }, stack), false, type);
  }
});

test('an Object command aimed at a Token, Light, Wall or Door counts', () => {
  assert.equal(isVisionAffecting({ type: 'object/update', objectId: 't1', patch: { x: 40 } }, stack), true);
  assert.equal(isVisionAffecting({ type: 'object/update', objectId: 'd1', patch: { open: true } }, stack), true);
  assert.equal(isVisionAffecting({ type: 'object/update', objectId: 'l1', patch: { lit: false } }, stack), true);
  assert.equal(isVisionAffecting({ type: 'object/remove', objectId: 'w1' }, stack), true);
  assert.equal(isVisionAffecting({ type: 'object/set-visible', objectId: 't1', visible: false }, stack), true);
  assert.equal(isVisionAffecting({ type: 'object/set-shared', objectId: 'l1', shared: false }, stack), true);
  assert.equal(isVisionAffecting({ type: 'object/group', objectIds: ['x1', 'w1'] }, stack), true);
});

test('an Object command aimed at paint does not', () => {
  assert.equal(isVisionAffecting({ type: 'object/update', objectId: 'x1', patch: { text: 'x' } }, stack), false);
  assert.equal(isVisionAffecting({ type: 'object/remove', objectId: 'o1' }, stack), false);
  assert.equal(isVisionAffecting({ type: 'object/reorder', objectId: 'o1', toIndex: 0 }, stack), false);
  assert.equal(isVisionAffecting({ type: 'object/group', objectIds: ['x1', 'o1'] }, stack), false);
});

test('a type rule over-captures on purpose — a rename that changes nothing still snapshots', () => {
  // The snapshot it takes diffs to nothing and no mask is attached, so the cost
  // is a copy; the alternative is tracking every field of every type.
  assert.equal(isVisionAffecting({ type: 'object/rename', objectId: 't1', name: 'Bob' }, stack), true);
});

test('a create or a restore is read from the descriptor it carries, not the stack', () => {
  // object/add mints the id server-side and object/restore puts back something
  // that is *not* in the stack — in both cases the id lookup would find nothing.
  assert.equal(isVisionAffecting({ type: 'object/add', object: { type: 'light', x: 1, y: 1 } }, []), true);
  assert.equal(isVisionAffecting({ type: 'object/restore', object: { id: 'w9', type: 'wall' }, index: 2 }, []), true);
  assert.equal(isVisionAffecting({ type: 'object/paste', object: { id: 'g9', type: 'group', children: [{ type: 'door' }] } }, []), true);
  assert.equal(isVisionAffecting({ type: 'object/add', object: { type: 'text', text: 'x' } }, []), false);
});

test('anything that is not an Object command or a vision setting is out', () => {
  assert.equal(isVisionAffecting({ type: 'fog/stroke', id: 's', stamps: [] }, stack), false);
  assert.equal(isVisionAffecting({ type: 'scene/rename', id: 's', name: 'x' }, stack), false);
  assert.equal(isVisionAffecting(null, stack), false);
  assert.equal(isVisionAffecting({}, stack), false);
  assert.equal(isVisionAffecting({ type: 42 }, stack), false);
});

// --- whether a snapshot is needed at all --------------------------------------

test('Player Vision off means no snapshot — nothing was stamped, so nothing to retract', () => {
  const move = { type: 'object/update', objectId: 't1', patch: { x: 40 } };
  assert.equal(needsVisionSnapshot(move, stack, true), true);
  assert.equal(needsVisionSnapshot(move, stack, false), false);
  assert.equal(needsVisionSnapshot(move, stack, undefined), false);
});

test('an edit that changes nothing the party can see never needs one either', () => {
  assert.equal(needsVisionSnapshot({ type: 'object/update', objectId: 'x1', patch: { text: 'x' } }, stack, true), false);
  assert.equal(needsVisionSnapshot({ type: 'scene/set-grid', id: 's', grid: { cell: 50 } }, stack, true), false);
});

test('the Player Vision toggle is judged on its own message, not on the Scene', () => {
  // Every entry is recorded on the outbound path, before the echo: at that
  // moment the Scene turning it ON still reads false, and judging the snapshot
  // on that reading would skip it for the edit that reveals a whole Scene.
  const on = { type: 'scene/set-player-vision', id: 's', playerVision: true };
  const off = { type: 'scene/set-player-vision', id: 's', playerVision: false };
  assert.equal(needsVisionSnapshot(on, stack, false), true, 'turning it on needs one, though the Scene says off');
  assert.equal(needsVisionSnapshot(off, stack, true), false, 'turning it off stamps nothing on the way out');
});

// --- the wrapper --------------------------------------------------------------

// A recording stand-in for the entry the stack already holds, plus the mask
// restore the wrapper is supposed to call around it.
function harness() {
  const log = [];
  const entry = {
    label: 'Move Goblin',
    undo: () => log.push('message:undo'),
    redo: () => log.push('message:redo'),
  };
  const snapshot = {};
  const wrapped = withMaskRestore(entry, snapshot, (diff, direction) => log.push(`mask:${direction}:${diff.tag}`));
  return { log, snapshot, wrapped };
}

test('the wrapper keeps the entry’s label — the Edit menu still names the edit', () => {
  const { wrapped } = harness();
  assert.equal(wrapped.label, 'Move Goblin');
});

test('before it is sealed the entry is its own plain self — the mask is left alone', () => {
  const { log, wrapped } = harness();
  wrapped.undo();
  wrapped.redo();
  assert.deepEqual(log, ['message:undo', 'message:redo']);
});

test('an edit that explored nothing seals to no diff and still touches no mask', () => {
  const { log, snapshot, wrapped } = harness();
  snapshot.diff = null; // what maskDiff returns for a mask that did not move
  wrapped.undo();
  assert.deepEqual(log, ['message:undo']);
});

test('once sealed, each direction replays the message and then puts that side of the mask back', () => {
  const { log, snapshot, wrapped } = harness();
  snapshot.diff = { tag: 'trail' };
  wrapped.undo();
  wrapped.redo();
  assert.deepEqual(log, ['message:undo', 'mask:undo:trail', 'message:redo', 'mask:redo:trail']);
});

test('the message goes first — the mask is the consequence, not the cause', () => {
  // Restoring the mask before the Token had moved back would hand the settling
  // vision pass a Scene that still justifies the reveal just taken back.
  const { log, snapshot, wrapped } = harness();
  snapshot.diff = { tag: 'trail' };
  wrapped.undo();
  assert.ok(log.indexOf('message:undo') < log.indexOf('mask:undo:trail'));
});

test('the box is read live, so a step sealed after it was recorded still restores', () => {
  const { log, snapshot, wrapped } = harness();
  wrapped.undo(); // walked before the seal: message only
  snapshot.diff = { tag: 'late' };
  wrapped.redo(); // sealed since: message and mask
  assert.deepEqual(log, ['message:undo', 'message:redo', 'mask:redo:late']);
});
