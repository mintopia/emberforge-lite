// Regression guard for the Undo/Redo wiring in app.js (issue #103, ADR-0021).
//
// The stack itself, the hotkey decision, the text-field guard and the staleness
// guard are exercised directly in undo.test.js (the pure Seam-A core). app.js is
// a browser entry module that can't run under node (see app-load.test.js), so —
// the app-*-wiring idiom — these static checks assert the pieces that hang the
// history off the real editor: one keydown owner, gesture coalescing at
// pointerdown/pointerup, the invalidation rules, and the native Edit-menu bridge.
// They go red on exactly the class of regression that unhooks Undo.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');
const preload = readFileSync(fileURLToPath(new URL('../electron/preload.js', import.meta.url)), 'utf8');
const appMenu = readFileSync(fileURLToPath(new URL('../electron/app-menu.js', import.meta.url)), 'utf8');

// The body of a named function declaration, bounded by the next one — no magic
// character counts to slide off the end as the file grows.
function fn(name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} must exist`);
  const next = src.indexOf('\nfunction ', start + 1);
  return src.slice(start, next === -1 ? src.length : next);
}

test('app.js pulls the history, the hotkey and the guards from the pure core', () => {
  assert.match(src, /from\s*'\.\/undo\.js'/, 'the Undo core is imported');
  assert.match(src, /createUndoHistory/);
  assert.match(src, /createStalenessGuard/);
  assert.match(src, /sceneEditSignature/);
  assert.match(src, /isSceneEdit/);
  assert.match(src, /undoHotkey/);
  assert.match(src, /isTextEntry/);
});

// --- one hotkey owner ---------------------------------------------------------

test('exactly one keydown handler owns Cmd-Z, and it routes through undoHotkey', () => {
  const owners = src.match(/const action = undoHotkey\(e\)/g) ?? [];
  assert.equal(owners.length, 1, 'a single dispatcher decides Undo/Redo');
  // Nothing else may sniff the Z key for itself — that was the two-owner bug the
  // consolidation removed (the old Fog-only listener).
  assert.doesNotMatch(src, /e\.key === 'z'/, 'no second handler reads the Z key directly');
  assert.doesNotMatch(src, /e\.key !== 'z'/, 'the old Fog-undo keydown guard is gone');
});

test('the dispatcher leaves text fields alone and only swallows the key when it acted', () => {
  const idx = src.indexOf('const action = undoHotkey(e)');
  const body = src.slice(idx, idx + 500);
  assert.match(body, /isTextEntry\(e\.target\)/, 'Cmd-Z in a rename box is text undo');
  assert.match(body, /e\.preventDefault\(\)/);
  assert.match(body, /if \(acted\)/, 'the shortcut is only consumed when something happened');
});

test('Undo walks back whichever rail the DM last edited, Fog included', () => {
  // Fog keeps its own stack until a later slice folds it in, so the dispatcher
  // has to know which one "the last thing I did" is on — Cmd-Z straight after a
  // stroke must undo the stroke, not an older Object move.
  const body = fn('undoStep');
  assert.match(body, /lastEditRail === 'fog' \? undoFog\(\) \|\| undoScene\(\) : undoScene\(\) \|\| undoFog\(\)/);
  assert.match(fn('pushUndoEntry'), /lastEditRail = 'scene'/);
  assert.match(fn('pushFogUndo'), /lastEditRail = 'fog'/);
  // Redo is the Scene stack's alone — the Fog stack has no forward direction.
  assert.match(src, /window\.emberforgeRedo = \(\) => \{\s*redoScene\(\);/);
});

// --- applying a step ----------------------------------------------------------

test('undo/redo apply an entry’s command and refresh the Edit menu', () => {
  assert.match(fn('undoScene'), /undoHistory\.undo\(editingSceneId\)/, 'the edited Scene’s stack, not a global one');
  assert.match(fn('redoScene'), /undoHistory\.redo\(editingSceneId\)/);
  const replay = fn('replayStep');
  assert.match(replay, /entry\[direction\]\(\)/);
  assert.match(replay, /pushEditMenuState\(\)/);
});

test('a replaying step is not a new edit — it must not clear what it is walking through', () => {
  const replay = fn('replayStep');
  assert.match(replay, /undoReplaying = true/);
  assert.match(replay, /finally \{\s*undoReplaying = false/, 'the flag is released even if a command throws');
  assert.match(src, /if \(!undoReplaying\) undoHistory\.clearRedo\(message\.id\)/);
});

test('a new edit clears the redo stack, even one not yet on the rail', () => {
  // Only object/* and the Scene setters count — a Camera pan streams sends too,
  // and it is explicitly outside what Undo covers (ADR-0021).
  const idx = src.indexOf('sync.send = (message) =>');
  const body = src.slice(idx, src.indexOf('function scheduleStateRender'));
  assert.match(body, /isSceneEdit\(message\)/);
  assert.match(body, /undoHistory\.clearRedo\(message\.id\)/);
  assert.match(body, /undoStaleness\.localEdit\(message\.id, Date\.now\(\)\)/);
});

test('a step re-sends an ordinary object/update, so the Viewer follows for free', () => {
  const body = fn('commitMoveUndo');
  assert.match(body, /sync\.send\(\{ type: 'object\/update'/, 'the existing message vocabulary');
  assert.doesNotMatch(src, /type: 'undo'/, 'no new server contract');
  assert.doesNotMatch(src, /type: 'redo'/);
});

// --- gesture coalescing -------------------------------------------------------

test('a move drag captures its pre-state at pointerdown and commits at pointerup', () => {
  const begin = fn('beginGroupMove');
  assert.match(begin, /objDrag\.undo = \{/, 'the pre-drag geometry is snapshotted on press');
  assert.match(begin, /before: objDrag\.items\.map\(/);
  assert.match(begin, /dragPatch\(item, 'start'\)/, 'the snapshot uses the pre-drag values');

  const up = fn('onObjUp');
  assert.match(up, /commitMoveUndo\(objDrag, objDrag\.items\.map\(/, 'the entry lands on release, not per frame');
  assert.match(up, /dragPatch\(item, 'end'\)/, 'against where the drag actually ended');
});

test('the streamed sends record nothing — one drag is one entry, not one per frame', () => {
  for (const name of ['sendObjDrag', 'scheduleObjSend', 'scheduleTokenSend', 'scheduleWallEditSend']) {
    assert.doesNotMatch(fn(name), /pushUndoEntry|commitMoveUndo/, `${name} streams, it does not record`);
  }
});

test('a drag that moved nothing records nothing', () => {
  assert.match(fn('commitMoveUndo'), /JSON\.stringify\(before\) === JSON\.stringify\(after\)/);
  assert.match(fn('pointMoveAfter'), /d\?\.patch \? \[/, 'a gesture that never streamed a patch has no after');
});

test('the single-Object move gestures (Token chip, Light marker, Effect body, Door line) join the rail', () => {
  for (const name of ['onTokenUp', 'onLightUp', 'onEffectUp', 'onWallEditUp']) {
    assert.match(fn(name), /commitMoveUndo\(\w+, pointMoveAfter\(/, `${name} commits its gesture`);
  }
  // A Light's radius grip and an Effect's resize/rotate are not moves — they arm
  // no entry, so they stay off the stack until a later slice.
  assert.match(src, /undo: grip \? null :/, 'a radius drag records nothing');
  assert.match(src, /if \(effectDrag\.mode === 'move'\)/, 'only an Effect body move records');
});

test('the menu label names the Object that moved', () => {
  const body = fn('moveUndoLabel');
  assert.match(body, /objectDisplayName\(/, 'a renamed Object reads by its own name');
  assert.match(body, /Move Group/);
  assert.match(body, /Objects/, 'a multi-pick move counts what moved');
});

// --- lifetime and invalidation ------------------------------------------------

test('the Undo History is per-Scene and survives a Scene switch', () => {
  const body = fn('onEditedSceneChanged');
  // The Scene we have just opened may have been changed by another window while
  // we were away, so it is re-checked — but nothing is dropped just for switching.
  assert.match(body, /dropStaleUndoHistory\(\)/);
  assert.match(body, /pushEditMenuState\(\)/);
  assert.doesNotMatch(body, /undoHistory\.clear/, 'switching Scenes must NOT drop A’s stack');
  // Wired into every path that changes the edited Scene.
  const switches = src.match(/onEditedSceneChanged\(\);/g) ?? [];
  assert.ok(switches.length >= 3, 'reconcile, campaign switch and openForEditing all re-check');
});

test('a deleted or reimported Scene loses its stack on the next snapshot', () => {
  const onState = src.slice(src.indexOf('onState(next)'), src.indexOf('onStatus(link)'));
  assert.match(onState, /undoHistory\.prune\(allSceneIds\(\)\)/);
  assert.match(onState, /undoStaleness\.prune\(allSceneIds\(\)\)/);
  assert.match(onState, /dropStaleUndoHistory\(\)/);
  assert.match(src, /undoHistory\.clearAll\(\)/, 'a Campaign import drops every stack');
});

test('an external-window change clears that Scene’s stack, on any Scene', () => {
  const body = fn('dropStaleUndoHistory');
  assert.match(body, /undoHistory\.hasHistory\(sceneId\)/, 'no stack, no work');
  assert.match(body, /undoStaleness\.observe\(\s*sceneId,/, 'the guard is keyed by Scene');
  assert.match(body, /\(\) => sceneEditSignature\(/, 'the signature is built lazily');
  assert.match(body, /pointerGestureInFlight\(\)/, 'our own drag never pays to build one');
  assert.match(body, /undoHistory\.clear\(sceneId\)/);
  assert.match(body, /undoStaleness\.forget\(sceneId\)/);
});

// --- the Edit-menu bridge -----------------------------------------------------

test('the renderer pushes the top of the stack to the native menu, deduped', () => {
  const body = fn('pushEditMenuState');
  assert.match(body, /undoHistory\.state\(editingSceneId\)/);
  assert.match(body, /lastEditMenuSignature/, 'a drag streams entries; the menu rebuild must not');
  assert.match(body, /window\.emberforge\?\.setEditMenuState\?\.\(/, 'desktop-only, capability-checked');
});

test('the menu’s Undo/Redo drive the renderer through a window hook', () => {
  assert.match(src, /window\.emberforgeUndo = \(\)/);
  assert.match(src, /window\.emberforgeRedo = \(\)/);
  assert.match(appMenu, /window\.emberforgeUndo\?\.\(\)/);
  assert.match(appMenu, /window\.emberforgeRedo\?\.\(\)/);
});

test('the preload and the main process agree on the Edit-menu channel name', () => {
  const channel = /const IPC_EDIT_MENU_STATE = '([^']+)'/;
  const inPreload = preload.match(channel);
  const inMain = appMenu.match(channel);
  assert.ok(inPreload && inMain, 'both sides name the channel');
  assert.equal(inPreload[1], inMain[1], 'a mismatch would be a silently dead Edit menu');
  assert.match(preload, /setEditMenuState: \(state\) => ipcRenderer\.send\(IPC_EDIT_MENU_STATE, state\)/);
  assert.match(appMenu, /ipcMain\.on\(IPC_EDIT_MENU_STATE/);
  assert.match(appMenu, /event\.sender !== dmWindow\.webContents/, 'only the DM window drives the menu');
});
