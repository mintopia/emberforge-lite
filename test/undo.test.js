// Unit tests for public/undo.js — the pure Undo History core (issue #103,
// ADR-0021). The stack, the hotkey decision, the text-entry guard, the Scene
// edit signature and the staleness guard are all DOM-free and time-injected, so
// they run under node --test with no browser and no clock.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  UNDO_MAX,
  createUndoHistory,
  undoHotkey,
  isTextEntry,
  isSceneEdit,
  sceneEditSignature,
  createStalenessGuard,
} from '../public/undo.js';

// A history entry is a pair of opaque commands plus the label the Edit menu
// shows. The stack never invokes them — the caller does — which is what lets a
// Fog-mask snapshot ride the same rail later (ADR-0021).
const entry = (label) => ({ label, undo: `undo:${label}`, redo: `redo:${label}` });

// --- the per-Scene stack -----------------------------------------------------

test('a fresh history has nothing to undo or redo', () => {
  const h = createUndoHistory();
  assert.deepEqual(h.state('s1'), { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });
  assert.equal(h.undo('s1'), null);
  assert.equal(h.redo('s1'), null);
  assert.equal(h.hasHistory('s1'), false);
});

test('push then undo returns the entry and moves it to the redo side', () => {
  const h = createUndoHistory();
  h.push('s1', entry('Move Token'));
  assert.deepEqual(h.state('s1'), {
    canUndo: true,
    canRedo: false,
    undoLabel: 'Move Token',
    redoLabel: null,
  });

  const undone = h.undo('s1');
  assert.equal(undone.undo, 'undo:Move Token');
  assert.deepEqual(h.state('s1'), {
    canUndo: false,
    canRedo: true,
    undoLabel: null,
    redoLabel: 'Move Token',
  });

  const redone = h.redo('s1');
  assert.equal(redone.redo, 'redo:Move Token');
  assert.deepEqual(h.state('s1'), {
    canUndo: true,
    canRedo: false,
    undoLabel: 'Move Token',
    redoLabel: null,
  });
});

test('undo walks back one entry at a time, newest first', () => {
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  h.push('s1', entry('b'));
  h.push('s1', entry('c'));
  assert.equal(h.undo('s1').label, 'c');
  assert.equal(h.undo('s1').label, 'b');
  assert.equal(h.undo('s1').label, 'a');
  assert.equal(h.undo('s1'), null);
  // and forward again in the order they were made
  assert.equal(h.redo('s1').label, 'a');
  assert.equal(h.redo('s1').label, 'b');
  assert.equal(h.redo('s1').label, 'c');
});

test('a new edit after an undo clears the redo stack', () => {
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  h.push('s1', entry('b'));
  h.undo('s1');
  assert.equal(h.state('s1').canRedo, true);

  h.push('s1', entry('c'));
  assert.equal(h.state('s1').canRedo, false, 'the branch we walked away from is gone');
  assert.equal(h.state('s1').undoLabel, 'c');
  assert.equal(h.undo('s1').label, 'c');
  assert.equal(h.undo('s1').label, 'a', 'b was overwritten by the new branch');
});

test('clearRedo abandons the branch without recording anything', () => {
  // An edit whose own step isn't recorded yet (a Fog stroke, mid-stroke) still
  // has to invalidate Redo: replaying over the top of it would walk forward into
  // a step that no longer makes sense.
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  h.undo('s1');
  h.clearRedo('s1');
  assert.deepEqual(h.state('s1'), { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });
  h.clearRedo('never-edited'); // inert on a Scene with no history
});

test('clearRedo leaves the undo side alone', () => {
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  h.push('s1', entry('b'));
  h.undo('s1');
  h.clearRedo('s1');
  assert.equal(h.state('s1').undoLabel, 'a', 'what is still undoable stays undoable');
  assert.equal(h.state('s1').canRedo, false);
});

test('the stack is capped per Scene, dropping the oldest entries', () => {
  const h = createUndoHistory({ max: 3 });
  for (const label of ['a', 'b', 'c', 'd']) h.push('s1', entry(label));
  assert.equal(h.undo('s1').label, 'd');
  assert.equal(h.undo('s1').label, 'c');
  assert.equal(h.undo('s1').label, 'b');
  assert.equal(h.undo('s1'), null, 'the oldest entry aged out at the cap');
});

test('the default cap is UNDO_MAX', () => {
  assert.equal(UNDO_MAX, 50);
  const h = createUndoHistory();
  for (let i = 0; i < UNDO_MAX + 5; i++) h.push('s1', entry(`e${i}`));
  let depth = 0;
  while (h.undo('s1')) depth++;
  assert.equal(depth, UNDO_MAX);
});

test('history is per-Scene and survives switching away and back', () => {
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  h.push('s2', entry('x'));
  assert.equal(h.state('s1').undoLabel, 'a');
  assert.equal(h.state('s2').undoLabel, 'x');
  h.undo('s2');
  assert.equal(h.state('s1').undoLabel, 'a', "another Scene's undo leaves this one alone");
  assert.equal(h.state('s1').canRedo, false);
});

test('clear drops one Scene, clearAll drops the lot', () => {
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  h.push('s2', entry('x'));
  h.clear('s1');
  assert.equal(h.hasHistory('s1'), false);
  assert.equal(h.hasHistory('s2'), true);
  h.clearAll();
  assert.equal(h.hasHistory('s2'), false);
});

test('prune drops the history of Scenes that no longer exist', () => {
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  h.push('s2', entry('x'));
  h.push('s3', entry('y'));
  h.prune(['s1', 's3']);
  assert.equal(h.hasHistory('s1'), true);
  assert.equal(h.hasHistory('s2'), false, 'a deleted or reimported Scene loses its history');
  assert.equal(h.hasHistory('s3'), true);
});

test('hasHistory is false once a Scene is fully walked back and forgotten', () => {
  const h = createUndoHistory();
  h.push('s1', entry('a'));
  assert.equal(h.hasHistory('s1'), true);
  h.undo('s1');
  assert.equal(h.hasHistory('s1'), true, 'a redo is still available');
  h.clear('s1');
  assert.equal(h.hasHistory('s1'), false);
});

test('a null Scene id is inert — nothing is stored and nothing is returned', () => {
  const h = createUndoHistory();
  h.push(null, entry('a'));
  assert.equal(h.undo(null), null);
  assert.equal(h.redo(null), null);
  assert.deepEqual(h.state(null), { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });
});

// --- the hotkey decision -----------------------------------------------------

const key = (over) => ({ key: 'z', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over });

test('Cmd-Z and Ctrl-Z are Undo; Cmd-Shift-Z, Ctrl-Shift-Z and Ctrl-Y are Redo', () => {
  assert.equal(undoHotkey(key({ metaKey: true })), 'undo');
  assert.equal(undoHotkey(key({ ctrlKey: true })), 'undo');
  assert.equal(undoHotkey(key({ metaKey: true, shiftKey: true })), 'redo');
  assert.equal(undoHotkey(key({ ctrlKey: true, shiftKey: true })), 'redo');
  assert.equal(undoHotkey(key({ key: 'y', ctrlKey: true })), 'redo');
});

test('the hotkey is case-insensitive (Shift-Z arrives as an uppercase key)', () => {
  assert.equal(undoHotkey(key({ key: 'Z', metaKey: true, shiftKey: true })), 'redo');
  assert.equal(undoHotkey(key({ key: 'Y', ctrlKey: true })), 'redo');
});

test('anything else is not an Undo hotkey', () => {
  assert.equal(undoHotkey(key({})), null, 'plain Z types a letter');
  assert.equal(undoHotkey(key({ metaKey: true, altKey: true })), null, 'Alt is somebody else’s shortcut');
  assert.equal(undoHotkey(key({ key: 'c', metaKey: true })), null);
  assert.equal(undoHotkey(key({ key: 'y', ctrlKey: true, shiftKey: true })), null);
  assert.equal(undoHotkey(null), null);
});

// --- the text-field guard ----------------------------------------------------

// A DOM-free stand-in for an event target: `matches` answers a selector the way
// an Element would, `isContentEditable` the way an editable host would.
const target = (selector, editable = false) => ({
  matches: (sel) => sel.split(',').some((s) => s.trim() === selector),
  isContentEditable: editable,
});

test('Cmd-Z inside a text field belongs to the field, not the Scene', () => {
  assert.equal(isTextEntry(target('input')), true);
  assert.equal(isTextEntry(target('textarea')), true);
  assert.equal(isTextEntry(target('select')), true);
  assert.equal(isTextEntry(target('div', true)), true, 'a contenteditable host types too');
  assert.equal(isTextEntry(target('div')), false);
  assert.equal(isTextEntry(null), false);
  assert.equal(isTextEntry({}), false, 'a target with no matches() is not a field');
});

// --- which messages edit the Scene document ----------------------------------

test('every object message and the three Scene setters are Scene edits', () => {
  for (const type of [
    'object/add',
    'object/remove',
    'object/update',
    'object/move',
    'object/reorder',
    'object/group',
    'object/ungroup',
    'object/paste',
    'object/set-visible',
    'object/set-shared',
    'object/set-lock',
    'object/rename',
    'scene/set-grid',
    'scene/set-lighting',
    'scene/set-player-vision',
    'scene/set-background',
    'fog/stroke',
  ]) {
    assert.equal(isSceneEdit({ type }), true, type);
  }
});

test('navigation, derived caches and library-structural actions are not Scene edits', () => {
  for (const type of [
    'scene/set-camera',
    'scene/set-camera-lock',
    'scene/set-tiles',
    'scene/rename',
    'scene/create',
    'scene/delete',
    'campaign/rename',
    'campaign/import',
    'present',
  ]) {
    assert.equal(isSceneEdit({ type }), false, type);
  }
  assert.equal(isSceneEdit(null), false);
  assert.equal(isSceneEdit({}), false);
});

// --- the staleness guard -----------------------------------------------------

// The undo-relevant slice of a Scene: the Objects, the Grid, the Lighting and
// Player Vision. The Camera, the background and the Scene name sit outside it,
// so moving the Camera must not read as somebody editing the Scene.
test('the signature covers what Undo covers and ignores what it does not', () => {
  const scene = {
    id: 's1',
    name: 'Crypt',
    background: { file: 'a.png', w: 100, h: 100 },
    camera: { x: 0, y: 0, w: 10, h: 10 },
    grid: { size: 50 },
    lighting: { ambient: 0.2 },
    playerVision: false,
    objects: [{ id: 'o1', type: 'token', x: 1, y: 2 }],
    fog: { file: 'f.png', rev: 3 },
  };
  const base = sceneEditSignature(scene);

  assert.equal(sceneEditSignature({ ...scene, name: 'Cellar' }), base, 'a rename is not an edit Undo covers');
  assert.equal(sceneEditSignature({ ...scene, camera: { x: 9, y: 9, w: 1, h: 1 } }), base, 'the Camera is navigation');
  // The Fog descriptor stays out even now that a stroke is on the rail (#106).
  // The mask has writers the guard can't attribute — our own PUT after a stroke,
  // the Explored a Token's Vision stamps (ADR-0013) — and none of them goes
  // through sync.send, so a moving fog.rev would read as another window's edit and
  // throw the stack away. A foreign stroke doesn't invalidate a Fog step anyway: it
  // restores the cells it painted, not the whole mask.
  assert.equal(sceneEditSignature({ ...scene, fog: { file: 'g.png', rev: 4 } }), base, 'the Fog mask is not a signature');

  assert.notEqual(sceneEditSignature({ ...scene, objects: [{ id: 'o1', type: 'token', x: 5, y: 2 }] }), base);
  assert.notEqual(sceneEditSignature({ ...scene, grid: { size: 60 } }), base);
  assert.notEqual(sceneEditSignature({ ...scene, lighting: { ambient: 0.9 } }), base);
  assert.notEqual(sceneEditSignature({ ...scene, playerVision: true }), base);
  assert.equal(sceneEditSignature(null), null);
});

test('the guard adopts the first signature it sees without calling it stale', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  assert.equal(g.observe('s1', () => 'A', 10_000), false);
  assert.equal(g.observe('s1', () => 'A', 20_000), false);
});

test('a signature that moves with no local edit behind it is stale', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  g.observe('s1', () => 'A', 10_000);
  assert.equal(g.observe('s1', () => 'B', 20_000), true, 'another window changed the Scene');
  assert.equal(g.observe('s1', () => 'B', 30_000), false, 'and the new signature becomes the baseline');
});

test('our own edits are not stale — the change is adopted, not flagged', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  g.observe('s1', () => 'A', 10_000);
  g.localEdit('s1', 20_000);
  assert.equal(g.observe('s1', () => 'B', 20_100), false, 'the echo of our own send');
  assert.equal(g.observe('s1', () => 'C', 30_000), true, 'a later foreign change still trips');
});

// The gap this closes: our own edit settles, then nothing happens for a while,
// then another window changes the Scene. If the guard were still waiting to adopt
// a baseline at that point it would swallow the foreign change as its own.
test('a foreign change long after our own edit is still caught', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  g.observe('s1', () => 'A', 10_000);
  g.localEdit('s1', 20_000);
  g.observe('s1', () => 'B', 20_100); // the echo of our own send re-baselines
  assert.equal(g.observe('s1', () => 'C', 90_000), true);
});

test('the guard does not pay for a signature while a gesture of ours is painting', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  let built = 0;
  const sig = () => {
    built++;
    return 'A';
  };
  g.observe('s1', sig, 10_000);
  g.localEdit('s1', 20_000);
  for (let t = 20_000; t < 21_000; t += 16) g.observe('s1', sig, t, true); // mid-drag
  assert.equal(built, 1, 'a drag streaming echoes at frame rate never builds a signature');
});

test('the echo that settles a gesture re-baselines it, and a later foreign change trips', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  g.observe('s1', () => 'A', 10_000);
  g.localEdit('s1', 20_000);
  g.observe('s1', () => 'A', 20_050, true); // mid-drag: skipped, baseline is behind
  g.localEdit('s1', 20_500);
  assert.equal(g.observe('s1', () => 'B', 20_550), false, 'pointer up — the drag’s own echo');
  assert.equal(g.observe('s1', () => 'C', 40_000), true, 'another window, long afterwards');
});

// The point of keying by Scene: edit A, go to B, and while you're away another
// window changes A. On your return A must be judged against the baseline it had
// when you left it — not re-baselined against the state you come back to.
test('a Scene is judged against the baseline it had when the DM left it', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  g.observe('a', () => 'A1', 10_000);
  g.localEdit('b', 20_000); // a whole editing session on another Scene
  g.observe('b', () => 'B1', 20_100);
  g.observe('b', () => 'B2', 40_000);
  assert.equal(g.observe('a', () => 'A2', 50_000), true, 'A changed while we were on B');
});

test('editing one Scene does not open a quiet window on another', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  g.observe('a', () => 'A1', 10_000);
  g.localEdit('b', 20_000);
  assert.equal(g.observe('a', () => 'A2', 20_100), true, 'our send was to B, not to A');
});

test('forget re-baselines one Scene and prune drops the Scenes that are gone', () => {
  const g = createStalenessGuard({ quietMs: 1000 });
  g.observe('a', () => 'A1', 10_000);
  g.forget('a');
  assert.equal(g.observe('a', () => 'A2', 20_000), false, 'a forgotten Scene starts fresh');

  g.observe('b', () => 'B1', 20_000);
  g.prune(['a']);
  assert.equal(g.observe('b', () => 'B2', 30_000), false, 'b was pruned, so this is its first look');
});
