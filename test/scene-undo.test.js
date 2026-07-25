// The pure inverse-derivation core for the Scene's own settings (issue #105,
// ADR-0021) — the Grid, the Ambient Light, and the Player Vision toggle.
//
// object-undo.js answers "what message puts this Object back?"; this answers the
// same question for the Scene document itself. The interesting difference is
// that a setting inverts *whole* rather than field by field, because the
// normalizers are not field-independent: normalizeGrid folds the offsets into
// [0, cell), so a patch naming only `cell` moves them too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sceneSettingInverse, sceneCoalesceKey, isSceneSetting } from '../public/scene-undo.js';
import { normalizeGrid } from '../public/grid.js';
import { normalizeLighting } from '../public/light.js';

const SCENE = 'scene-1';

const gridScene = (grid = {}) => ({ id: SCENE, grid: normalizeGrid(grid) });
const setGrid = (patch) => ({ type: 'scene/set-grid', id: SCENE, grid: patch });
const setLighting = (patch) => ({ type: 'scene/set-lighting', id: SCENE, lighting: patch });
const setVision = (on) => ({ type: 'scene/set-player-vision', id: SCENE, playerVision: on });

// --- which messages this core owns --------------------------------------------

test('isSceneSetting names the three Scene-document settings and nothing else', () => {
  assert.ok(isSceneSetting({ type: 'scene/set-grid' }));
  assert.ok(isSceneSetting({ type: 'scene/set-lighting' }));
  assert.ok(isSceneSetting({ type: 'scene/set-player-vision' }));
  // Deliberately out of scope (ADR-0021): navigation, the background swap, the
  // derived tile cache, and everything that isn't the Scene document.
  for (const type of [
    'scene/set-camera',
    'scene/set-camera-lock',
    'scene/set-background',
    'scene/set-tiles',
    'scene/rename',
    'object/update',
    'fog/stroke',
  ]) {
    assert.equal(isSceneSetting({ type }), false, `${type} is not on this rail`);
  }
  assert.equal(isSceneSetting(null), false);
  assert.equal(isSceneSetting({}), false);
});

// --- the Grid -----------------------------------------------------------------

test('a partial Grid patch inverts to the whole previous Grid', () => {
  const scene = gridScene({ cell: 64, color: '#ff0000' });
  const derived = sceneSettingInverse({ message: setGrid({ cell: 100 }), scene });
  assert.equal(derived.undo.length, 1);
  const [undo] = derived.undo;
  assert.equal(undo.type, 'scene/set-grid');
  assert.equal(undo.id, SCENE);
  assert.deepEqual(undo.grid, scene.grid, 'the entire pre-edit Grid, not just the patched key');
});

test('the Grid redo side is the whole post-edit Grid, so a folded drag cannot drift', () => {
  const scene = gridScene({ cell: 64 });
  const derived = sceneSettingInverse({ message: setGrid({ cell: 100 }), scene });
  assert.deepEqual(derived.redo[0].grid, normalizeGrid({ ...scene.grid, cell: 100 }));
});

test('changing the cell size takes the offsets with it, and undo brings them back', () => {
  // normalizeGrid canonicalizes the offset into [0, cell), so shrinking the cell
  // silently rewrites offsetX. An inverse naming only `cell` would leave the
  // offset where the shrink dropped it — the reason both sides carry the lot.
  const scene = gridScene({ cell: 100, offsetX: 80, offsetY: 90 });
  const derived = sceneSettingInverse({ message: setGrid({ cell: 50 }), scene });
  assert.equal(normalizeGrid({ ...scene.grid, cell: 50 }).offsetX, 30, 'the patch really does move it');
  assert.equal(derived.undo[0].grid.offsetX, 80, 'undo restores the offset the patch moved');
  assert.equal(derived.undo[0].grid.offsetY, 90);
});

test('a Grid patch that changes nothing is not an edit', () => {
  const scene = gridScene({ cell: 64 });
  assert.equal(sceneSettingInverse({ message: setGrid({ cell: 64 }), scene }), null);
  // Nor is one the normalizer would flatten to the same value.
  assert.equal(sceneSettingInverse({ message: setGrid({ type: 'square' }), scene }), null);
  assert.equal(sceneSettingInverse({ message: setGrid({}), scene }), null);
  assert.equal(sceneSettingInverse({ message: setGrid(null), scene }), null);
});

test('the Grid label names what the DM actually touched', () => {
  const scene = gridScene({ cell: 64, offsetX: 4, color: '#334455' });
  const label = (patch) => sceneSettingInverse({ message: setGrid(patch), scene })?.label;
  assert.equal(label({ cell: 100 }), 'Resize Grid');
  assert.equal(label({ offsetX: 12 }), 'Align Grid');
  assert.equal(label({ offsetY: 12 }), 'Align Grid');
  assert.equal(label({ type: 'hex' }), 'Reshape Grid');
  assert.equal(label({ orientation: 'flat' }), 'Reshape Grid');
  assert.equal(label({ feetPerCell: 10 }), 'Rescale Grid');
  assert.equal(label({ unit: 'm' }), 'Rescale Grid');
  assert.equal(label({ color: '#ff0000' }), 'Restyle Grid');
  assert.equal(label({ lineWidth: 3 }), 'Restyle Grid');
  assert.equal(label({ opacity: 0.25 }), 'Restyle Grid');
});

test('the Grid visibility toggle reads as Show / Hide', () => {
  const on = gridScene({ showOnViewer: true });
  const off = gridScene({ showOnViewer: false });
  assert.equal(sceneSettingInverse({ message: setGrid({ showOnViewer: false }), scene: on }).label, 'Hide Grid');
  assert.equal(sceneSettingInverse({ message: setGrid({ showOnViewer: true }), scene: off }).label, 'Show Grid');
});

// --- the Ambient Light --------------------------------------------------------

test('an Ambient Light patch inverts to the whole previous lighting', () => {
  const scene = { id: SCENE, lighting: normalizeLighting({ level: 0.8, color: '#ffffff' }) };
  const derived = sceneSettingInverse({ message: setLighting({ level: 0.2 }), scene });
  assert.deepEqual(derived.undo[0], { type: 'scene/set-lighting', id: SCENE, lighting: scene.lighting });
  assert.deepEqual(derived.redo[0].lighting, normalizeLighting({ ...scene.lighting, level: 0.2 }));
  assert.equal(derived.label, 'Adjust Light Level', 'the menu names the control the DM reached for');
});

test('a colour-only Ambient Light pick reads as a recolour', () => {
  const scene = { id: SCENE, lighting: normalizeLighting({ level: 0.5, color: '#ffffff' }) };
  const derived = sceneSettingInverse({ message: setLighting({ color: '#6688aa' }), scene });
  assert.equal(derived.label, 'Recolour Ambient Light');
  assert.equal(derived.undo[0].lighting.color, '#ffffff');
});

test('an ineffective Ambient Light patch is not an edit', () => {
  const scene = { id: SCENE, lighting: normalizeLighting({ level: 0.5, color: '#ffffff' }) };
  assert.equal(sceneSettingInverse({ message: setLighting({ level: 0.5 }), scene }), null);
  assert.equal(sceneSettingInverse({ message: setLighting({}), scene }), null);
  assert.equal(sceneSettingInverse({ message: setLighting(undefined), scene }), null);
});

// --- Player Vision ------------------------------------------------------------

test('the Player Vision toggle inverts to the flag it had', () => {
  const off = { id: SCENE };
  const derived = sceneSettingInverse({ message: setVision(true), scene: off });
  assert.deepEqual(derived.undo[0], { type: 'scene/set-player-vision', id: SCENE, playerVision: false });
  assert.deepEqual(derived.redo[0], { type: 'scene/set-player-vision', id: SCENE, playerVision: true });
  assert.equal(derived.label, 'Enable Player Vision');

  const on = { id: SCENE, playerVision: true };
  assert.equal(sceneSettingInverse({ message: setVision(false), scene: on }).label, 'Disable Player Vision');
});

test('a Player Vision toggle to the flag it already has is not an edit', () => {
  assert.equal(sceneSettingInverse({ message: setVision(false), scene: { id: SCENE } }), null);
  assert.equal(sceneSettingInverse({ message: setVision(true), scene: { id: SCENE, playerVision: true } }), null);
  assert.equal(sceneSettingInverse({ message: setVision('yes'), scene: { id: SCENE } }), null);
});

// --- the guards ---------------------------------------------------------------

test('nothing is derived without a Scene, an id, or a message this core owns', () => {
  const scene = gridScene();
  assert.equal(sceneSettingInverse({ message: setGrid({ cell: 100 }), scene: null }), null);
  assert.equal(sceneSettingInverse({ message: { type: 'scene/set-grid', grid: { cell: 100 } }, scene }), null);
  assert.equal(sceneSettingInverse({ message: { type: 'scene/set-camera', id: SCENE }, scene }), null);
  assert.equal(sceneSettingInverse({ message: null, scene }), null);
});

test('an entry holds messages of its own, not the caller’s', () => {
  // An entry can sit on the stack for the rest of the session, so it must not
  // hold a reference the sender later mutates under it.
  const scene = gridScene({ cell: 64 });
  const message = setGrid({ cell: 100 });
  const derived = sceneSettingInverse({ message, scene });
  assert.notEqual(derived.redo[0], message);
  message.grid.cell = 9999;
  assert.equal(derived.redo[0].grid.cell, 100);
  scene.grid.cell = 8888;
  assert.equal(derived.undo[0].grid.cell, 64);
});

// --- coalescing ---------------------------------------------------------------

test('a stream of same-shaped patches shares one coalesce key', () => {
  assert.equal(sceneCoalesceKey(setGrid({ cell: 100 })), sceneCoalesceKey(setGrid({ cell: 101 })));
  assert.equal(sceneCoalesceKey(setLighting({ level: 0.4 })), sceneCoalesceKey(setLighting({ level: 0.41 })));
  // Key order inside the patch is irrelevant — a frame that happens to
  // serialize the other way round must not split the gesture in two.
  assert.equal(
    sceneCoalesceKey(setGrid({ offsetX: 1, offsetY: 2 })),
    sceneCoalesceKey(setGrid({ offsetY: 3, offsetX: 4 })),
  );
});

test('different settings, and different fields of one setting, never fold together', () => {
  assert.notEqual(sceneCoalesceKey(setGrid({ cell: 100 })), sceneCoalesceKey(setGrid({ offsetX: 1 })));
  assert.notEqual(sceneCoalesceKey(setGrid({ cell: 100 })), sceneCoalesceKey(setLighting({ level: 1 })));
});

test('a discrete toggle never folds into a stream', () => {
  assert.equal(sceneCoalesceKey(setVision(true)), null, 'Player Vision is one press, one step');
  assert.equal(sceneCoalesceKey({ type: 'scene/set-camera', id: SCENE }), null);
  assert.equal(sceneCoalesceKey(setGrid(null)), null);
  assert.equal(sceneCoalesceKey(null), null);
});
