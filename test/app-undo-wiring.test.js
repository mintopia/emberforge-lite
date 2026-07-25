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

test('there is one stack, and the dispatcher goes straight to it', () => {
  // #103 left Fog on its own stack with an interim delegation, so the dispatcher
  // had to pick a rail. #106 folded Fog in: there is nothing left to pick between.
  const idx = src.indexOf('const action = undoHotkey(e)');
  const body = src.slice(idx, idx + 400);
  assert.match(body, /action === 'redo' \? redoScene\(\) : undoScene\(\)/, 'one stack, both directions');
  assert.match(src, /window\.emberforgeUndo = \(\) => \{\s*undoScene\(\);/);
  assert.match(src, /window\.emberforgeRedo = \(\) => \{\s*redoScene\(\);/);
});

test('the dispatcher leaves text fields alone and only swallows the key when it acted', () => {
  const idx = src.indexOf('const action = undoHotkey(e)');
  const body = src.slice(idx, idx + 500);
  assert.match(body, /isTextEntry\(e\.target\)/, 'Cmd-Z in a rename box is text undo');
  assert.match(body, /e\.preventDefault\(\)/);
  assert.match(body, /if \(acted\)/, 'the shortcut is only consumed when something happened');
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
  // A Light's radius grip and an Effect's resize/rotate are not moves, so they
  // arm no *gesture* entry. Since #104 they are recorded anyway — by the generic
  // recorder, which coalesces their streamed updates — so what these pin is that
  // the gesture path still leaves them alone, and the two never both record.
  assert.match(src, /undo: grip \? null :/, 'a radius drag arms no gesture entry');
  assert.match(src, /if \(effectDrag\.mode === 'move'\)/, 'only an Effect body move arms one');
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
  // The drop itself is shared with the other "this history no longer describes
  // this Scene" path (a reshaped Fog mask, #106) — asserted whole below.
  assert.match(body, /dropUndoHistoryForScene\(sceneId\)/);
  const drop = fn('dropUndoHistoryForScene');
  assert.match(drop, /undoHistory\.clear\(sceneId\)/);
  assert.match(drop, /undoStaleness\.forget\(sceneId\)/);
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

// --- every Object edit on the rail (issue #104) -------------------------------
// #103 hung one action (a move) off the stack with bespoke wiring. #104 puts the
// rest on it generically: the inverse of an edit is derivable from the message
// plus the pre-edit Scene, so a single hook on the outbound path records add,
// delete, resize, rotate, update, reorder, group, ungroup, paste and the three
// state axes. These pin the seams that make that safe.

test('app.js derives inverses from the pure core rather than hand-rolling them', () => {
  assert.match(src, /from\s*'\.\/object-undo\.js'/, 'the inverse core is imported');
  for (const fnName of ['inverseFor', 'createdEntry', 'mergeEntries', 'isCreate', 'coalesceKey']) {
    assert.match(src, new RegExp(fnName), `${fnName} is used, not reimplemented`);
  }
});

test('the recorder reads the Scene before the edit touches it', () => {
  // The inverse is the *old* value, so recording has to happen ahead of the
  // optimistic layer — which is the edit already half-applied.
  const idx = src.indexOf('sync.send = (message) =>');
  const body = src.slice(idx, src.indexOf('function scheduleStateRender'));
  assert.ok(
    body.indexOf('recordEdit(message)') < body.indexOf('recordOptimistic(message)'),
    'recordEdit runs before recordOptimistic',
  );
});

test('the recorder ignores replays, messages off the rail and other Scenes', () => {
  const body = fn('recordEdit');
  assert.match(body, /if \(undoReplaying\) return/, 'a replay is the stack walking itself, not a new edit');
  assert.match(body, /startsWith\('object\/'\)/);
  assert.match(body, /isSceneSetting\(message\)/, 'and the Scene document’s own settings');
  assert.match(body, /sceneId !== editingSceneId/, 'the stack is per-Scene');
});

test('a move drag still records itself once — the generic recorder stands off it', () => {
  // #103's drags stream object/update per frame and commit one entry on
  // pointerup. Without this guard the generic recorder would fold the same
  // stream into a second entry, and one drag would take two Cmd-Z.
  const body = fn('recordObjectEdit');
  assert.match(body, /gestureRecordsItself\(\)/);
  const guard = fn('gestureRecordsItself');
  for (const drag of ['objDrag', 'tokenDrag', 'lightDrag', 'effectDrag', 'wallEdit']) {
    assert.match(guard, new RegExp(`${drag}\\?\\.undo`), `${drag} commits its own entry`);
  }
});

test('a create waits for the echo, because the server mints the id', () => {
  const body = fn('recordObjectEdit');
  assert.match(body, /isCreate\(message\)/);
  assert.match(body, /pendingCreates\.push/);
  const resolve = fn('resolvePendingCreates');
  assert.match(resolve, /createdEntry\(/);
  assert.match(resolve, /claimed\.add/, 'a batch of creates must not all claim the same new Object');
  assert.match(resolve, /mergeEntries\(/, 'a paste of three is one Cmd-Z');
  assert.match(resolve, /UNDO_CREATE_TTL_MS/, 'a create the server refused is dropped, not held for ever');
  // Wired into the snapshot path, ahead of the staleness check.
  const onState = src.slice(src.indexOf('onState(next)'), src.indexOf('onStatus(link)'));
  assert.match(onState, /resolvePendingCreates\(\)/);
  assert.ok(
    onState.indexOf('resolvePendingCreates()') < onState.indexOf('dropStaleUndoHistory()'),
    'the entry it records is already under the guard when staleness is judged',
  );
});

test('one DM action is one step, whether it streams or loops', () => {
  const body = fn('recordEntry');
  // A stream: same Object, same fields, frame after frame.
  assert.match(body, /openUndoEntry\.key === key/);
  assert.match(body, /UNDO_COALESCE_MS/);
  assert.match(body, /openUndoEntry\.messages\.redo = derived\.redo/, 'the newest after-state wins');
  // A burst: many Objects, one type, one synchronous loop (a multi-delete).
  assert.match(body, /undoBurst\.type === burstType/);
  assert.match(body, /queueMicrotask/, 'the tick closes the burst, so the next action is its own step');
  assert.match(body, /\[\.\.\.derived\.undo, \.\.\.undoBurst\.messages\.undo\]/, 'undo unwinds newest-first');
});

test('a coalescing gesture rewrites its own entry in place, and the stack never knows', () => {
  // The stack stores opaque commands (undo.js). Folding works by mutating the
  // message lists the commands read, so an entry can grow without being re-pushed.
  const body = fn('commandEntry');
  assert.match(body, /for \(const m of messages\[side\]\) sync\.send\(m\)/, 'a command re-sends ordinary messages');
});

test('no undo-specific server contract was invented', () => {
  // Which messages an inverse is built from is asserted where it can be run,
  // in object-undo.test.js. What only app.js can answer is that nothing here
  // reaches for an undo/redo message of its own (ADR-0021).
  assert.doesNotMatch(src, /type: 'undo'/);
  assert.doesNotMatch(src, /type: 'redo'/);
});

test('deleting a Group no longer asks — it is undoable now', () => {
  const from = src.indexOf("btn.dataset.groupAction === 'ungroup'");
  // To the end of this listener — the next one begins the following block.
  const body = src.slice(from, src.indexOf('inspectorEl.addEventListener', from));
  assert.doesNotMatch(body, /confirmDialog/, 'a confirm on a reversible action is the ceremony Undo removes');
  assert.doesNotMatch(body, /can’t be undone/);
  assert.match(body, /sendObject\(\{ type: 'object\/remove', objectId: id \}\)/, 'the delete is immediate');
  // The genuinely permanent deletes keep theirs.
  assert.match(src, /“\$\{scene\.name\}” and its fog will be permanently deleted/);
  assert.match(src, /will be permanently deleted\. This can’t be undone/);
});

test('a gesture holds its own entry open, and every press starts a fresh one', () => {
  const body = fn('recordEntry');
  assert.match(body, /pointerGestureInFlight\(\)/, 'a rest mid-drag must not split the drag in two');
  // The other half of that bargain: without a reset on press, an in-flight
  // gesture could adopt the entry a previous one left open and weld two
  // separate edits into a single Cmd-Z.
  assert.match(
    src,
    /window\.addEventListener\('pointerdown', closeOpenUndoEntry, true\)/,
    'a press closes the open entry, in capture phase ahead of any handler',
  );
  const close = fn('closeOpenUndoEntry');
  assert.match(close, /openUndoEntry = null/);
  assert.match(close, /undoBurst = null/, 'a burst ends with the action too');
  // And walking the stack ends it: the open entry is a reference *into* the
  // stack, so folding a fresh edit into one that Cmd-Z has just moved to the
  // redo side would lose the edit outright when clearRedo fires.
  assert.match(fn('replayStep'), /closeOpenUndoEntry\(\)/);
});

test('one stuck create cannot block recording in another Scene', () => {
  // A create the server refused never answers. Draining only the Scene at the
  // head of the queue would let it sit there for its whole TTL, silently
  // dropping every add/paste/group in whatever Scene the DM has opened since.
  const body = fn('resolvePendingCreates');
  assert.match(body, /new Set\(pendingCreates\.map\(\(p\) => p\.sceneId\)\)/, 'every waiting Scene is drained');
  assert.doesNotMatch(body, /pendingCreates\[0\]/, 'not just the head of the queue');
});

test('the menu label comes from the derived verb, not from re-reading the label', () => {
  // The inverse core knows the verb it chose; parsing it back out of the
  // display string would break the moment a label is worded differently.
  assert.doesNotMatch(src, /label\.split\(' '\)\[0\]/);
  assert.match(fn('recordEntry'), /verb: derived\.verb/);
});

// --- the Scene's own settings on the rail (issue #105) ------------------------
// The Grid, the Ambient Light and the Player Vision toggle are Scene edits like
// any other, and they join through the same one hook. What they must NOT inherit
// is the Object machinery that makes no sense for them.

test('app.js derives Scene-setting inverses from the pure core too', () => {
  assert.match(src, /from\s*'\.\/scene-undo\.js'/, 'the Scene-setting core is imported');
  for (const fnName of ['sceneSettingInverse', 'sceneCoalesceKey', 'isSceneSetting']) {
    assert.match(src, new RegExp(fnName), `${fnName} is used, not reimplemented`);
  }
  const body = fn('recordSceneSetting');
  assert.match(body, /sceneSettingInverse\(\{ message, scene \}\)/, 'against the Scene as it stood before the edit');
  assert.match(body, /recordEntry\(sceneId, derived, sceneCoalesceKey\(message\), null, needsVisionSnapshot\(/);
});

test('a Scene setting never joins a burst — there is one Grid, not a selection of them', () => {
  // A burst folds many Objects of one message type into a single step. Letting
  // the Grid into it would label a Cmd-Z "Resize 2 Objects" and, worse, weld two
  // unrelated settings changes made in the same tick.
  assert.match(fn('recordSceneSetting'), /sceneCoalesceKey\(message\), null,/, 'no burst type is offered');
  const body = fn('recordEntry');
  assert.match(body, /if \(burstType && undoBurst/, 'a null burst type cannot match an open burst');
  assert.match(body, /undoBurst = burstType \?/, 'and it opens no burst of its own');
});

test('a slider drag is one step even when the DM rests on the thumb', () => {
  // The browser owns a range control's drag, so pointerGestureInFlight — which
  // only knows the drags app.js runs itself — cannot see one.
  assert.match(fn('recordEntry'), /pointerGestureInFlight\(\) \|\| sliderDragging/);
  // It has to be the press that raises it. The inspector's own `gridSliding` is
  // raised by the same `input` whose send is being recorded, so it is up at
  // every decision point and never expires — two keyboard nudges a minute apart
  // would weld into one Cmd-Z. Reading it here is the bug this pins shut.
  assert.doesNotMatch(fn('recordEntry'), /gridSliding/);
  assert.match(
    src,
    /sliderDragging = e\.target\?\.matches\?\.\('input\[type="range"\]'\) === true/,
    'the flag follows the pointer, not the stream',
  );
  assert.match(src, /for \(const end of \['pointerup', 'pointercancel'\]\)/, 'and it is cleared on release');
});

// --- Fog folded into the one stack (issue #106) --------------------------------
// A stroke has no message to invert, so its entry is a snapshot command: the
// cells it painted, restored on Undo and re-applied on Redo, each PUT so the
// Viewer re-syncs. The old standalone Fog stack — and #103's interim delegation
// to it — are gone, which is what makes the timeline a single interleaved one and
// what gives Fog a Redo it never had.

test('app.js takes the snapshot record from the pure core', () => {
  assert.match(src, /from\s*'\.\/fog-undo\.js'/, 'the Fog snapshot core is imported');
  for (const fnName of ['maskDiff', 'applyMaskDiff', 'fogStrokeLabel']) {
    assert.match(src, new RegExp(`\\b${fnName}\\(`), `${fnName} is used, not reimplemented`);
  }
});

test('the old standalone Fog undo path is gone, with nothing left to double-fire', () => {
  for (const gone of ['fogUndo', 'pushFogUndo', 'undoFog', 'FOG_UNDO_MAX', 'lastEditRail', 'undoStep']) {
    assert.doesNotMatch(src, new RegExp(`\\b${gone}\\b`), `${gone} belonged to the interim two-stack world`);
  }
  // And Fog no longer keeps a private cap or a private lifetime rule: switching
  // Scenes must not drop a Scene's Fog history, because the shared stack keeps it.
  assert.doesNotMatch(fn('ensureDmFog'), /= \[\]/, 'a Scene change no longer clears a Fog stack');
});

test('a reshaped Fog mask takes the Scene’s history with it', () => {
  // The Fog resolution follows the Scene Space, so a mask that changes shape
  // means the background was swapped — an edit outside Undo (ADR-0021) that
  // voids every Fog step in that Scene, since they name cells of a mask that has
  // gone. Left alone, Cmd-Z would walk through steps that quietly do nothing.
  const body = fn('ensureDmFog');
  assert.match(body, /dmFog\.mask\.w !== scene\.fog\.w \|\| dmFog\.mask\.h !== scene\.fog\.h/);
  assert.match(body, /dropUndoHistoryForScene\(scene\.id\)/);
  // One door for "this history no longer describes this Scene", shared with the
  // external-window guard, so the two can't drift.
  const drop = fn('dropUndoHistoryForScene');
  assert.match(drop, /undoHistory\.clear\(sceneId\)/);
  assert.match(drop, /undoStaleness\.forget\(sceneId\)/);
  assert.match(drop, /pushEditMenuState\(\)/);
  assert.match(fn('dropStaleUndoHistory'), /dropUndoHistoryForScene\(sceneId\)/);
});

test('a stroke snapshots the pre-stroke mask on press and records one entry on release', () => {
  const down = src.slice(src.indexOf("if (!isFogTool() || isPanGesture(e)) return;"));
  const press = down.slice(0, down.indexOf('function onFogMove'));
  assert.match(press, /before: captureFogMask\(scene\.id\)/, 'the pre-stroke mask is captured at pointerdown');
  assert.match(press, /mode: fogBrush\.mode/, 'and the brush the label names');

  const up = fn('onFogUp');
  assert.match(up, /commitFogStroke\(drag\)/, 'the entry lands once, on release');
  // The streaming path records nothing — a stroke is one Cmd-Z, not one per frame.
  for (const name of ['paintFogAt', 'flushFogStamps', 'scheduleFogSend']) {
    assert.doesNotMatch(fn(name), /pushUndoEntry|commitFogStroke/, `${name} streams, it does not record`);
  }
});

test('a stroke that changed no cell records nothing', () => {
  assert.match(fn('commitFogStroke'), /if \(!commands\) return/, 'no diff, no step');
  assert.match(fn('fogSnapshotCommands'), /maskDiff\(before, dmFog\.mask\)/);
});

test('the entry rides the shared rail — same push, same cap, same per-Scene lifetime', () => {
  const body = fn('commitFogStroke');
  assert.match(body, /pushUndoEntry\(drag\.sceneId, \{/, 'the one door onto the stack');
  assert.match(body, /label: fogStrokeLabel\(drag\.mode\)/, 'the Edit menu names the brush');
  assert.doesNotMatch(src, /fogHistory|createUndoHistory\(\)[\s\S]{0,80}createUndoHistory\(\)/, 'one stack, not two');
});

test('undo and redo restore the mask and persist it, so the Viewer re-syncs', () => {
  const body = fn('restoreFogCells');
  assert.match(body, /dmFog\.sceneId !== sceneId/, 'never write a mask belonging to another Scene');
  assert.match(body, /applyMaskDiff\(dmFog\.mask, diff, direction\)/, 'the direction decides which cells are written');
  assert.match(body, /paintDmFogCanvas\(\)/, 'the DM sees it immediately');
  assert.match(body, /persistFog\(sceneId, campaign\)/, 'the PUT bumps fog.rev and the Viewer re-fetches');
  // Both directions are the same command with the side flipped — a Redo that
  // re-derived the post-stroke mask instead could drift from the state it claims.
  const commands = fn('fogSnapshotCommands');
  assert.match(commands, /restore\('undo'\)/);
  assert.match(commands, /restore\('redo'\)/);
});

test('a Fog snapshot is an ordinary entry, so it interleaves with the rest', () => {
  // The stack stores opaque commands (undo.js), and nothing about a Fog entry is
  // special-cased on the way in or out: it is pushed through the same
  // pushUndoEntry and replayed through the same replayStep as a message entry.
  assert.doesNotMatch(fn('replayStep'), /fog/i, 'replay knows nothing about Fog');
  assert.doesNotMatch(fn('undoScene'), /fog/i);
  assert.doesNotMatch(fn('redoScene'), /fog/i);
});

test('the Scene settings on the rail are exactly the three ADR-0021 names', () => {
  // The Camera, the background swap and the tile cache are deliberately out
  // (ADR-0021), and the one place that decides is the pure core — so what app.js
  // must not do is grow a second, drifting opinion of its own.
  const body = fn('recordSceneSetting');
  assert.doesNotMatch(body, /scene\/set-/, 'the message names live in scene-undo.js, not here');
  assert.doesNotMatch(fn('recordEdit'), /scene\/set-/);
});

// --- Undo retracts the Explored it caused (issue #107) ------------------------
// ADR-0021's amendment to ADR-0013: a vision-affecting edit snapshots the Fog
// mask into its undo entry while Player Vision is on, so one Cmd-Z returns the
// Token *and* re-hides the corridor its sight swept. The snapshot has to be
// taken before the edit and sealed after it, and neither moment is when the
// entry is recorded — these pin the two ends of that.

test('app.js takes the vision verdict and the wrapper from the pure core', () => {
  assert.match(src, /from\s*'\.\/vision-undo\.js'/, 'the Explored core is imported');
  for (const fnName of ['needsVisionSnapshot', 'touchesVision', 'withMaskRestore']) {
    assert.match(src, new RegExp(`\\b${fnName}\\(`), `${fnName} is used, not reimplemented`);
  }
  // The list of Object types the vision solve reads lives there, not here.
  assert.doesNotMatch(fn('attachVisionRestore'), /'token'|'light'|'wall'|'door'/);
});

test('the pre-edit mask is snapshotted on the press, not when the entry is recorded', () => {
  // A gesture stamps Explored as it runs — a Token drag reveals frame by frame —
  // so by the time the drag commits its step on pointerup the mask has moved.
  const idx = src.indexOf('visionBefore = stampingExplored(editingSceneId)');
  assert.notEqual(idx, -1, 'the press takes the snapshot');
  const listener = src.slice(src.lastIndexOf("window.addEventListener(\n  'pointerdown'", idx), idx + 120);
  assert.match(listener, /sealVisionStep\(\)/, 'and closes the previous step first');
  assert.match(listener, /true,\n\);/, 'capture phase, ahead of the Fog brush’s own snapshot');
});

test('Player Vision off means no snapshot at all — nothing was stamped to retract', () => {
  // The Scene's own reading gates the press and the two gesture-committed
  // producers; the message-driven recorder gets the same answer from the pure
  // core, which also covers the toggle the Scene can't be asked about.
  assert.match(fn('stampingExplored'), /playerVision === true/);
  assert.match(src, /stampingExplored\(editingSceneId\) \? captureVisionMask/, 'no press pays for a copy');
  assert.match(fn('commitMoveUndo'), /stampingExplored\(sceneId\) &&/);
  assert.match(fn('resolvePendingCreates'), /stampingExplored\(sceneId\) &&/);
  assert.match(fn('attachVisionRestore'), /if \(!before\) return/, 'no snapshot, no wrapper, a plain entry');
});

test('the step is sealed wherever something else is about to write the mask', () => {
  // A step must only ever claim the Explored its own edit stamped — never the
  // DM's next Fog stroke, and never another window's.
  assert.match(fn('pushUndoEntry'), /sealVisionStep\(\)/, 'the next edit');
  assert.match(fn('replayStep'), /sealVisionStep\(\)/, 'a walk of the stack');
  assert.match(fn('onRelayedFogStroke'), /sealVisionStep\(\)/, 'another window’s stroke');
  assert.match(fn('sealVisionStep'), /maskDiff\(step\.before, dmFog\.mask\)/, 'the diff is the step’s own change');
  assert.match(fn('sealVisionStep'), /dmFog\.sceneId !== step\.sceneId/, 'never against another Scene’s mask');
});

test('a mask that has gone takes its pending snapshot with it', () => {
  // Sealing against a reloaded or reshaped mask would name cells that no longer
  // mean what they meant — the same rule that voids a Fog step.
  assert.match(fn('ensureDmFog'), /discardVisionStep\(\)/);
  assert.match(fn('dropUndoHistoryForScene'), /discardVisionStep\(\)/);
  assert.match(fn('onEditedSceneChanged'), /discardVisionStep\(\)/);
  const discard = fn('discardVisionStep');
  assert.match(discard, /openVisionStep = null/);
  assert.match(discard, /visionBefore = null/);
});

test('every producer of an entry says whether its edit moves what the party sees', () => {
  // The generic recorder reads it off the message; the gesture-committed entries
  // read it off the ids they touched, because they have no message to read.
  assert.match(fn('recordObjectEdit'), /needsVisionSnapshot\(message, objects, playerVision\)/);
  assert.match(fn('recordSceneSetting'), /needsVisionSnapshot\(message, scene\.objects, scene\.playerVision\)/);
  assert.match(fn('commitMoveUndo'), /touchesVision\(/, 'a Token, Light, Wall or Door drag');
  assert.match(fn('resolvePendingCreates'), /touchesVision\(after, entries\.map/, 'a born Light or Wall');
  assert.match(fn('commitFogStroke'), /pushUndoEntry\(drag\.sceneId, \{/);
  assert.doesNotMatch(fn('commitFogStroke'), /touchesVision|needsVisionSnapshot/, 'a stroke already carries its own cells');
});

test('a burst or a stream can be upgraded by a later member', () => {
  // Deleting a Text and a Wall together is one step, and the Wall's message is
  // the one that reveals — the entry is already on the stack by then, so the
  // snapshot is attached in place rather than by replacing it.
  const body = fn('recordEntry');
  assert.match(body, /attachVisionRestore\(sceneId, openUndoEntry\.entry\)/);
  assert.match(body, /attachVisionRestore\(sceneId, undoBurst\.entry\)/);
  const attach = fn('attachVisionRestore');
  assert.match(attach, /if \(openVisionStep\) return/, 'one snapshot per step, not one per message');
  assert.match(attach, /const inner = \{ label: entry\.label, undo: entry\.undo, redo: entry\.redo \}/, 'or the wrapper wraps itself');
  assert.match(attach, /entry\.undo = wrapped\.undo/, 'mutated in place — the stack already holds it');
});

test('a replayed step is protected from the vision pass until its echo lands', () => {
  // Undo sends the inverse message and restores the mask at once, but the Scene
  // it restored against is only true once the echo arrives: repaint before that
  // and the pass would re-stamp the reveal just retracted, from a Wall that is
  // still deleted.
  assert.match(fn('replayStep'), /holdVisionStamp\(\)/);
  assert.match(fn('paintDmFogCanvas'), /!visionStampHeld\(\) && stampVisionReveal/);
  const onState = src.slice(src.indexOf('onState(next)'), src.indexOf('onStatus(link)'));
  assert.match(onState, /visionStampHeldUntil = 0/, 'the echo releases it');
  assert.match(fn('holdVisionStamp'), /VISION_STAMP_HOLD_MS/, 'and a backstop, so a dropped link can’t hold it for ever');
});

test('the mask restore rides the Fog step’s own write-and-PUT, so the Viewer follows', () => {
  // Same mask, same PUT, same free ride to the Viewer — a vision step is not a
  // second Fog mechanism.
  assert.match(fn('attachVisionRestore'), /restoreFogCells\(sceneId, findScene\(sceneId\)\?\.campaign, diff, direction\)/);
  assert.doesNotMatch(src, /type: 'fog\/retract'/, 'no new server contract');
});
