// Undo/Redo of the Scene's own settings, driven through the real reducer
// (issue #105, ADR-0021).
//
// scene-undo.test.js pins the shape of a derived inverse; app-undo-wiring pins
// that app.js hooks it up. Neither proves the thing that actually matters: that
// applying the inverse to a real Scene puts it back. These do — each test edits
// a live store, replays the derived undo, and asserts the Scene is byte-for-byte
// what it was, then replays the redo and asserts the edit is back.
//
// That round trip is the acceptance criteria of #105, so the cases follow them:
// the Grid, the Ambient Light and the Player Vision toggle each undoable and
// redoable in one step, and a slider drag folding to a single exact step rather
// than one per intermediate value.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.js';
import { sceneSettingInverse, sceneCoalesceKey } from '../public/scene-undo.js';

// A store with one Scene that has a background, so the Grid has something to sit
// on. Deterministic ids, the same shape store.test.js uses.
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
  const scene = () => store.getState().campaigns[0].scenes[0];
  return { store, sceneId, scene };
}

// Make an edit and hand back the pair of message lists that reverse it — the
// exact thing app.js records, built against the pre-edit Scene.
function edit(ed, message) {
  const full = { ...message, id: ed.sceneId };
  const derived = sceneSettingInverse({ message: full, scene: ed.scene() });
  ed.store.apply(full);
  return derived;
}

const play = (ed, messages) => messages.forEach((m) => ed.store.apply(m));

// The round trip every case runs: undo restores the Scene exactly, redo reapplies
// the edit exactly, and a second lap changes nothing.
function roundTrip(ed, before, derived) {
  assert.ok(derived, 'the edit was recordable');
  const after = structuredClone(ed.scene());
  assert.notDeepEqual(after, before, 'the edit actually changed the Scene');

  play(ed, derived.undo);
  assert.deepEqual(ed.scene(), before, 'undo restores the Scene exactly');

  play(ed, derived.redo);
  assert.deepEqual(ed.scene(), after, 'redo reapplies the edit exactly');

  play(ed, derived.undo);
  assert.deepEqual(ed.scene(), before, 'a second lap does not drift');
  play(ed, derived.redo);
  assert.deepEqual(ed.scene(), after);
}

// --- the Grid -----------------------------------------------------------------

test('changing the Grid undoes and redoes in one step', () => {
  const ed = editor();
  const before = structuredClone(ed.scene());
  roundTrip(ed, before, edit(ed, { type: 'scene/set-grid', grid: { cell: 120 } }));
});

test('undoing a cell-size change also brings the offsets it moved back', () => {
  // The reducer folds the offset into [0, cell), so shrinking the cell rewrites
  // offsetX behind the DM's back. One Cmd-Z has to put both back.
  const ed = editor();
  play(ed, [{ type: 'scene/set-grid', id: ed.sceneId, grid: { cell: 100, offsetX: 80, offsetY: 90 } }]);
  const before = structuredClone(ed.scene());
  const derived = edit(ed, { type: 'scene/set-grid', grid: { cell: 50 } });
  assert.equal(ed.scene().grid.offsetX, 30, 'the edit really did move the offset');
  roundTrip(ed, before, derived);
});

test('every Grid field round-trips, not just the ones with their own control', () => {
  for (const patch of [
    { type: 'hex' },
    { orientation: 'flat' },
    { offsetX: 17 },
    { offsetY: 23 },
    { feetPerCell: 10 },
    { unit: 'm' },
    { color: '#ff8800' },
    { lineWidth: 4 },
    { opacity: 0.25 },
    { showOnViewer: false },
  ]) {
    const ed = editor();
    const before = structuredClone(ed.scene());
    roundTrip(ed, before, edit(ed, { type: 'scene/set-grid', grid: patch }));
  }
});

// --- the Ambient Light --------------------------------------------------------

test('changing the ambient Light Level undoes and redoes in one step', () => {
  const ed = editor();
  const before = structuredClone(ed.scene());
  roundTrip(ed, before, edit(ed, { type: 'scene/set-lighting', lighting: { level: 0.15 } }));
});

test('changing the ambient Colour undoes and redoes in one step', () => {
  const ed = editor();
  const before = structuredClone(ed.scene());
  const derived = edit(ed, { type: 'scene/set-lighting', lighting: { color: '#6688aa' } });
  assert.equal(derived.label, 'Recolour Ambient Light');
  roundTrip(ed, before, derived);
});

// --- Player Vision ------------------------------------------------------------

test('toggling Player Vision undoes and redoes in one step', () => {
  const ed = editor();
  const before = structuredClone(ed.scene());
  roundTrip(ed, before, edit(ed, { type: 'scene/set-player-vision', playerVision: true }));
});

test('toggling Player Vision back off undoes and redoes in one step', () => {
  const ed = editor();
  play(ed, [{ type: 'scene/set-player-vision', id: ed.sceneId, playerVision: true }]);
  const before = structuredClone(ed.scene());
  roundTrip(ed, before, edit(ed, { type: 'scene/set-player-vision', playerVision: false }));
});

// --- one gesture, one step ----------------------------------------------------

// What app.js's recordEntry does to a stream: the first entry's undo side is
// kept (where the gesture began) and the newest redo side replaces the old one.
// Replayed here against the real reducer, which is the only way to prove the
// folded step is still exact after a hundred intermediate values.
function foldedDrag(ed, message, values) {
  let folded = null;
  let key = null;
  for (const value of values) {
    const m = { ...message(value), id: ed.sceneId };
    const derived = sceneSettingInverse({ message: m, scene: ed.scene() });
    ed.store.apply(m);
    if (!derived) continue;
    if (folded && key === sceneCoalesceKey(m)) folded.redo = derived.redo;
    else folded = { label: derived.label, undo: derived.undo, redo: derived.redo };
    key = sceneCoalesceKey(m);
  }
  return folded;
}

test('a Light Level drag is a single undo step, not one per intermediate value', () => {
  const ed = editor();
  const before = structuredClone(ed.scene());
  const levels = [0.9, 0.8, 0.72, 0.61, 0.55, 0.4, 0.33, 0.2];
  const folded = foldedDrag(ed, (level) => ({ type: 'scene/set-lighting', lighting: { level } }), levels);
  assert.equal(ed.scene().lighting.level, 0.2);
  roundTrip(ed, before, folded);
});

test('a Grid cell-size drag folds to one step that is still exact', () => {
  // The interesting case: each frame re-folds the offsets, so a folded step whose
  // sides were partial patches would land somewhere neither end of the drag was.
  const ed = editor();
  play(ed, [{ type: 'scene/set-grid', id: ed.sceneId, grid: { cell: 100, offsetX: 80, offsetY: 90 } }]);
  const before = structuredClone(ed.scene());
  const cells = [95, 88, 74, 60, 50, 44, 40];
  const folded = foldedDrag(ed, (cell) => ({ type: 'scene/set-grid', grid: { cell } }), cells);
  assert.equal(ed.scene().grid.cell, 40);
  roundTrip(ed, before, folded);
});

test('a Grid offset drag folds to one step, and the Cell-size drag beside it stays its own', () => {
  const ed = editor();
  const before = structuredClone(ed.scene());
  const folded = foldedDrag(ed, (offsetX) => ({ type: 'scene/set-grid', grid: { offsetX } }), [4, 9, 14, 21]);
  const afterOffsets = structuredClone(ed.scene());
  const second = foldedDrag(ed, (cell) => ({ type: 'scene/set-grid', grid: { cell } }), [80, 90, 110]);

  // Walking back the newest step first, the way the stack hands them over.
  play(ed, second.undo);
  assert.deepEqual(ed.scene(), afterOffsets, 'the cell drag undid without disturbing the offsets');
  play(ed, folded.undo);
  assert.deepEqual(ed.scene(), before, 'and the offset drag undid to where the DM started');
});
