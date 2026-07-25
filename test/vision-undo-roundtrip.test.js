// Undo retracting the Explored it caused, driven through the real reducer and
// the real vision solve (issue #107, ADR-0021 amending ADR-0013).
//
// vision-undo.test.js pins which edits count and what the wrapper does with the
// snapshot; app-undo-wiring pins that app.js takes it before the edit and seals
// it after. Neither proves the thing that actually matters: that undoing a Token
// drag actually re-hides the corridor its sight swept. These do — each test
// edits a live store, runs the vision pass over a real Fog mask, then replays
// the step and asserts the Scene *and* the mask are byte-for-byte what they were.
//
// That round trip is the acceptance criteria of #107, so the cases follow them:
// a Token move, a Door open, a Light on, an ambient-light change, the Player
// Vision toggle, a Token vision change, a Token light change and a Wall edit —
// each retracting on Undo and re-stamping on Redo — plus Player Vision off
// taking no snapshot at all, and a hide-brush stroke staying its own step.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.js';
import { inverseFor } from '../public/object-undo.js';
import { sceneSettingInverse } from '../public/scene-undo.js';
import { maskDiff, applyMaskDiff } from '../public/fog-undo.js';
import { withMaskRestore, needsVisionSnapshot } from '../public/vision-undo.js';
import { createFogMask, stampFog, sceneStampToMask, FOGGED, REVEALED } from '../public/fog.js';
import { normalizeGrid } from '../public/grid.js';
import { visionContext, visionRegions, pointVisibleFrom } from '../public/vision.js';

const name = (o) => o.name ?? o.type;

// A small Scene, so the Fog mask is a few hundred cells rather than a hundred
// thousand: 200×100 Scene Space at FOG_SCALE gives a 50×25 mask. Everything else
// is the shape the other round-trip suites use.
const SCENE = { file: 'bg.png', w: 200, h: 100, mime: 'image/png' };

function editor() {
  let n = 0;
  const store = new Store(undefined, { newId: () => `id${++n}` });
  store.apply({ type: 'campaign/create', name: 'C' });
  store.apply({ type: 'scene/create', campaignId: 'id1', name: 'S' });
  const sceneId = store.getState().campaigns[0].scenes[0].id;
  store.apply({ type: 'scene/set-background', id: sceneId, background: SCENE });
  const scene = () => store.getState().campaigns[0].scenes[0];
  const send = (m) => store.apply({ ...m, id: sceneId });
  const ed = { store, sceneId, scene, send };
  ed.mask = createFogMask(scene().fog.w, scene().fog.h);
  ed.mask.data.fill(FOGGED);
  return ed;
}

// The vision pass, DOM-free. paintDmFogCanvas rasterizes the party's sight
// through a canvas (vision-canvas.js) and stamps whatever it filled; node has no
// canvas, so this walks the mask cell by cell through the point predicate
// vision.js documents as that raster's source of truth — the same geometry, and
// the reason the two are exposed as a pair. Returns the cells it revealed.
//
// Player Vision off stamps nothing, exactly as the real pass bails before the
// solve (ADR-0013): off, the Viewer is classic Fog and Explored does not exist.
function stampVision(ed) {
  const scene = ed.scene();
  if (scene.playerVision !== true) return 0;
  const objects = scene.objects ?? [];
  const grid = normalizeGrid(scene.grid);
  const context = visionContext(objects, scene.lighting, grid, scene.background);
  const regions = visionRegions(objects, scene.lighting, grid, scene.background);
  const { mask } = ed;
  const sx = scene.background.w / mask.w;
  const sy = scene.background.h / mask.h;
  let stamped = 0;
  for (let y = 0; y < mask.h; y++) {
    for (let x = 0; x < mask.w; x++) {
      const i = y * mask.w + x;
      if (mask.data[i] === REVEALED) continue;
      const p = { x: (x + 0.5) * sx, y: (y + 0.5) * sy };
      const seen = context.sources.some((source, n) => pointVisibleFrom(p, source, regions[n].sight, context));
      if (seen) {
        mask.data[i] = REVEALED;
        stamped++;
      }
    }
  }
  return stamped;
}

const copy = (m) => ({ w: m.w, h: m.h, data: m.data.slice() });
const revealed = (m) => m.data.reduce((n, v) => n + (v === REVEALED ? 1 : 0), 0);

// One vision-affecting edit, recorded exactly the way app.js records it: the
// inverse derived against the pre-edit Scene, the mask snapshotted before the
// edit, the edit applied and settled (the vision pass re-runs and stamps), and
// the step sealed against what the mask holds now.
function visionStep(ed, message) {
  const full = { ...message, id: ed.sceneId };
  const scene = ed.scene();
  const needed = needsVisionSnapshot(full, scene.objects ?? [], scene.playerVision);

  const derived = full.type.startsWith('object/')
    ? inverseFor({ message: full, objects: scene.objects, displayName: name })
    : sceneSettingInverse({ message: full, scene });
  assert.ok(derived, 'the edit was recordable');

  const before = copy(ed.mask); // taken before the edit, as the press does
  ed.store.apply(full);
  stampVision(ed); // the echo lands, the vision pass re-runs

  const snapshot = {};
  const play = (side) => () => derived[side].forEach((m) => ed.store.apply(m));
  const entry = withMaskRestore(
    { label: derived.label, undo: play('undo'), redo: play('redo') },
    snapshot,
    (diff, direction) => applyMaskDiff(ed.mask, diff, direction),
  );
  snapshot.diff = maskDiff(before, ed.mask); // sealed: the next thing wants the mask
  return { entry, snapshot, needed };
}

// The round trip every case runs: the edit explored something, Undo puts the
// Scene *and* the mask back exactly, Redo puts both forward exactly, and a
// second lap does not drift.
function roundTrip(ed, message) {
  const sceneBefore = structuredClone(ed.scene());
  const maskBefore = copy(ed.mask);

  const { entry, snapshot, needed } = visionStep(ed, message);
  assert.equal(needed, true, `${message.type} must read as needing a snapshot`);
  assert.ok(snapshot.diff, 'the edit stamped Explored, so the step carries a mask');
  assert.ok(revealed(ed.mask) > revealed(maskBefore), 'the edit revealed ground');

  const sceneAfter = structuredClone(ed.scene());
  const maskAfter = copy(ed.mask);

  entry.undo();
  assert.deepEqual(ed.scene(), sceneBefore, 'undo restores the Scene exactly');
  assert.deepEqual(copy(ed.mask), maskBefore, 'and retracts the Explored it caused');

  entry.redo();
  assert.deepEqual(ed.scene(), sceneAfter, 'redo reapplies the edit exactly');
  assert.deepEqual(copy(ed.mask), maskAfter, 'and re-stamps what it explored');

  entry.undo();
  assert.deepEqual(copy(ed.mask), maskBefore, 'a second lap does not drift');
  entry.redo();
  assert.deepEqual(copy(ed.mask), maskAfter);
  return { sceneBefore, maskBefore, maskAfter };
}

// --- fixtures -----------------------------------------------------------------

const TID = 'dddddddd-4444-4444-8444-dddddddddddd';
const LID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const WID = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee';

const paste = (object) => ({ type: 'object/paste', object });

// A Scene split down the middle by a full-height Wall, with a Token on the left.
// Ambient is fully lit by default, so Vision here is pure line of sight: the
// Token sees its own half and nothing through the Wall.
function splitRoom({ door = false } = {}) {
  const ed = editor();
  ed.send(paste({ id: TID, type: 'token', x: 50, y: 50 }));
  ed.send(
    paste({
      id: WID,
      type: door ? 'door' : 'wall',
      points: [{ x: 100, y: -10 }, { x: 100, y: 110 }],
      ...(door ? { open: false } : {}),
    }),
  );
  ed.send({ type: 'scene/set-player-vision', playerVision: true });
  stampVision(ed); // the party's starting sight is already Explored
  return ed;
}

// A dark Scene: ambient below the lit threshold, so nothing is visible until
// something lights it (or a Token's darkvision reaches it).
function darkRoom() {
  const ed = editor();
  ed.send({ type: 'scene/set-lighting', lighting: { level: 0 } });
  ed.send(paste({ id: TID, type: 'token', x: 50, y: 50 }));
  ed.send({ type: 'scene/set-player-vision', playerVision: true });
  stampVision(ed);
  return ed;
}

// --- the acceptance criteria --------------------------------------------------

test('undoing a Token move that revealed a room returns the Token and re-hides it', () => {
  const ed = splitRoom();
  const { maskBefore, maskAfter } = roundTrip(ed, { type: 'object/update', objectId: TID, patch: { x: 150 } });
  // Not a vacuous pass: the drag really did sweep the far half into Explored.
  assert.ok(revealed(maskAfter) - revealed(maskBefore) > 100, 'the far half was explored');
});

test('undoing a Door opening re-hides what the party saw through it', () => {
  const ed = splitRoom({ door: true });
  roundTrip(ed, { type: 'object/update', objectId: WID, patch: { open: true } });
});

test('undoing a Light coming on re-hides the ground it lit', () => {
  const ed = darkRoom();
  // Shared, because a DM-only Light is a prep aid the players can't see and so
  // never counts as lit for Vision (vision.js litRegions).
  ed.send(paste({ id: LID, type: 'light', x: 150, y: 50, lit: false, shared: true }));
  stampVision(ed);
  roundTrip(ed, { type: 'object/update', objectId: LID, patch: { lit: true } });
});

test('undoing an ambient-light change re-hides the Scene it lit up', () => {
  const ed = darkRoom();
  roundTrip(ed, { type: 'scene/set-lighting', lighting: { level: 1 } });
});

test('undoing the Player Vision toggle re-hides everything it stamped', () => {
  const ed = editor();
  ed.send(paste({ id: TID, type: 'token', x: 100, y: 50 }));
  // Off, nothing has ever been stamped: the whole mask is unexplored.
  assert.equal(revealed(ed.mask), 0);
  const { snapshot } = visionStep(ed, { type: 'scene/set-player-vision', playerVision: true });
  assert.ok(snapshot.diff, 'the toggle that reveals a whole Scene at once carries its mask');
  assert.ok(revealed(ed.mask) > 0, 'turning it on stamped');
  applyMaskDiff(ed.mask, snapshot.diff, 'undo');
  assert.equal(revealed(ed.mask), 0, 'undoing it takes the whole reveal back');
});

test('undoing a Token’s darkvision re-hides what it let the party see in the dark', () => {
  const ed = darkRoom();
  roundTrip(ed, { type: 'object/update', objectId: TID, patch: { vision: { darkvision: 60 } } });
});

test('undoing a Token’s own light re-hides the pool it cast', () => {
  const ed = darkRoom();
  roundTrip(ed, { type: 'object/update', objectId: TID, patch: { light: { lit: true } } });
});

test('undoing a Wall edit re-hides what moving it exposed', () => {
  const ed = splitRoom();
  // Drag the Wall's far corner across, opening a gap the Token can see through.
  roundTrip(ed, {
    type: 'object/update',
    objectId: WID,
    patch: { points: [{ x: 100, y: -10 }, { x: 100, y: 40 }] },
  });
});

test('undoing a Wall delete re-hides what removing it exposed', () => {
  const ed = splitRoom();
  roundTrip(ed, { type: 'object/remove', objectId: WID });
});

// --- Player Vision off --------------------------------------------------------

test('with Player Vision off the same edits carry no mask at all', () => {
  const ed = editor();
  ed.send(paste({ id: TID, type: 'token', x: 50, y: 50 }));
  ed.send(paste({ id: WID, type: 'wall', points: [{ x: 100, y: -10 }, { x: 100, y: 110 }] }));
  // No toggle: playerVision stays false.
  const { snapshot, needed } = visionStep(ed, { type: 'object/update', objectId: TID, patch: { x: 150 } });
  assert.equal(needed, false, 'the edit is not even offered a snapshot');
  assert.equal(snapshot.diff, null, 'nothing was stamped, so there is nothing to retract');
  assert.equal(revealed(ed.mask), 0, 'and no Explored exists to begin with');
});

test('an edit that changes nothing the party can see records no mask either', () => {
  const ed = splitRoom();
  // A Text is paint: it neither sees, lights, nor blocks.
  const paint = { type: 'object/paste', object: { type: 'text', text: 'Ware' } };
  assert.equal(needsVisionSnapshot(paint, ed.scene().objects, true), false);
});

// --- the hide brush stays its own step ----------------------------------------

test('a hide-brush stroke over Explored is a separate step, not part of the reveal', () => {
  const ed = splitRoom();
  // The reveal: the Token walks into the far half and its step is sealed, which
  // is what the press that starts the next stroke does in app.js.
  const { entry, snapshot } = visionStep(ed, { type: 'object/update', objectId: TID, patch: { x: 150 } });
  const explored = copy(ed.mask);

  // Now the DM paints hide over part of it — its own snapshot, its own diff.
  const strokeBefore = copy(ed.mask);
  stampFog(ed.mask, sceneStampToMask({ x: 150, y: 50, radius: 30, mode: 'hide', hardness: 1 }, SCENE, ed.mask));
  const stroke = maskDiff(strokeBefore, ed.mask);
  assert.ok(stroke, 'the stroke changed cells');

  // The reveal's step was sealed before the brush touched the map, so it records
  // the mask as the brush *found* it — manual paint is never folded into an
  // earlier step, however far the two overlap.
  for (let n = 0; n < snapshot.diff.at.length; n++) {
    assert.equal(snapshot.diff.to[n], strokeBefore.data[snapshot.diff.at[n]], 'the step holds nothing the brush wrote');
  }

  // Undoing the stroke leaves the reveal alone; undoing the reveal then walks
  // the Token back and retracts exactly what it explored.
  applyMaskDiff(ed.mask, stroke, 'undo');
  assert.deepEqual(copy(ed.mask), explored, 'the stroke undoes on its own');
  entry.undo();
  assert.equal(ed.scene().objects.find((o) => o.id === TID).x, 50);
});

// --- the guards ---------------------------------------------------------------

test('a step whose mask has been reshaped is refused, not half-written', () => {
  // A background swap is outside Undo (ADR-0021) and re-sizes the Fog mask; a
  // diff naming cells of the old one must not be written into the new.
  const ed = splitRoom();
  const { snapshot } = visionStep(ed, { type: 'object/update', objectId: TID, patch: { x: 150 } });
  const reshaped = createFogMask(ed.mask.w + 1, ed.mask.h);
  reshaped.data.fill(FOGGED);
  assert.equal(applyMaskDiff(reshaped, snapshot.diff, 'undo'), false);
  assert.ok(reshaped.data.every((v) => v === FOGGED), 'nothing was written');
});

test('an edit that explored nothing seals to no mask and leaves the entry plain', () => {
  // An open, fully-lit room with no walls: the Token already sees all of it, so
  // moving reveals nothing new and the step is an ordinary message replay.
  const ed = editor();
  ed.send(paste({ id: TID, type: 'token', x: 50, y: 50 }));
  ed.send({ type: 'scene/set-player-vision', playerVision: true });
  stampVision(ed);
  assert.equal(revealed(ed.mask), ed.mask.data.length, 'the whole room is already Explored');

  const { snapshot } = visionStep(ed, { type: 'object/update', objectId: TID, patch: { x: 150 } });
  assert.equal(snapshot.diff, null);
});
