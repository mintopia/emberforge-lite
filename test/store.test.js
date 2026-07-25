// Seam A — the library domain reducer (pure) and its on-disk round-trip.
//
// These assert external behaviour: given a message, what state comes back —
// never internal call sequences. The Store gets a deterministic id factory so
// assertions can name the ids it mints.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Store, emptyLibrary } from '../server/store.js';
import { createPersistence, createAssetStore } from '../server/persistence.js';
import { measurementFeet } from '../public/measure.js';

// A Store whose ids are stable (c1, c2, … / s1, s2, …) so tests can reference
// what they create without reaching into internals.
function seededStore(state) {
  let n = 0;
  return new Store(state, { newId: () => `id${++n}` });
}

// Convenience: apply a sequence of messages, returning the final state.
function drive(store, messages) {
  let state = store.getState();
  for (const m of messages) {
    const next = store.apply(m);
    if (next) state = next;
  }
  return state;
}

// --- Campaign CRUD + reorder -----------------------------------------------

test('creating campaigns appends them with generated ids', () => {
  const store = seededStore();
  const state = drive(store, [
    { type: 'campaign/create', name: 'Ashfall Reach' },
    { type: 'campaign/create', name: 'Gilded Coast' },
  ]);
  assert.deepEqual(
    state.campaigns.map((c) => [c.id, c.name, c.scenes.length]),
    [
      ['id1', 'Ashfall Reach', 0],
      ['id2', 'Gilded Coast', 0],
    ],
  );
});

test('a blank campaign name falls back to a default', () => {
  const store = seededStore();
  const state = store.apply({ type: 'campaign/create', name: '   ' });
  assert.equal(state.campaigns[0].name, 'Untitled campaign');
});

// --- Client-minted Campaign id: honour, or reject (ADR-0018 §3.9) -----------
// create/import activation keys on a real Campaign id, so New Campaign has the
// client mint the id and send it. The server HONOURS a well-formed, non-colliding
// id verbatim, and otherwise REJECTS the create (returns null) — it must never
// silently mint a different id, which would strand the client's pending activation.

const UUID_A = '11111111-2222-4333-8444-555555555555';
const UUID_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

test('a well-formed, non-colliding client-minted id is honoured verbatim', () => {
  const store = seededStore();
  const state = store.apply({ type: 'campaign/create', id: UUID_A, name: 'Ashfall' });
  assert.equal(state.campaigns[0].id, UUID_A);
  assert.equal(state.campaigns[0].name, 'Ashfall');
});

test('an omitted id still mints server-side (legacy create path)', () => {
  const store = seededStore();
  const state = store.apply({ type: 'campaign/create', name: 'Legacy' });
  assert.equal(state.campaigns[0].id, 'id1');
});

test('a malformed client-minted id is rejected, not silently re-minted', () => {
  const store = seededStore();
  // No-op (null), and crucially the library stays empty — a re-mint would append a
  // campaign under a server id and strand the client's pending activation.
  assert.equal(store.apply({ type: 'campaign/create', id: 'not-a-uuid', name: 'Bad' }), null);
  assert.equal(store.getState().campaigns.length, 0);
});

test('a non-string client-minted id is rejected', () => {
  const store = seededStore();
  assert.equal(store.apply({ type: 'campaign/create', id: 42, name: 'Bad' }), null);
  assert.equal(store.getState().campaigns.length, 0);
});

test('a colliding client-minted id is rejected, leaving the existing campaign intact', () => {
  const store = seededStore();
  store.apply({ type: 'campaign/create', id: UUID_A, name: 'First' });
  // Same id again → rejected; the first campaign is untouched, no duplicate lands.
  assert.equal(store.apply({ type: 'campaign/create', id: UUID_A, name: 'Second' }), null);
  const campaigns = store.getState().campaigns;
  assert.equal(campaigns.length, 1);
  assert.equal(campaigns[0].name, 'First');
});

test('createRejectionReason: null when honoured, a reason string when rejected', () => {
  const store = seededStore();
  // A well-formed id on an empty library is honoured → no reason.
  assert.equal(store.createRejectionReason({ type: 'campaign/create', id: UUID_A, name: 'Ok' }), null);
  // An omitted id is honoured (server mints) → no reason.
  assert.equal(store.createRejectionReason({ type: 'campaign/create', name: 'Ok' }), null);
  // Malformed → a reason.
  assert.equal(typeof store.createRejectionReason({ type: 'campaign/create', id: 'nope' }), 'string');
  // Colliding → a reason.
  store.apply({ type: 'campaign/create', id: UUID_B, name: 'Taken' });
  assert.equal(typeof store.createRejectionReason({ type: 'campaign/create', id: UUID_B }), 'string');
  // A non-create message is never a create-rejection.
  assert.equal(store.createRejectionReason({ type: 'campaign/rename', id: UUID_B, name: 'X' }), null);
});

test('renaming a campaign changes only its name', () => {
  const store = seededStore();
  drive(store, [{ type: 'campaign/create', name: 'Old' }]);
  const state = store.apply({ type: 'campaign/rename', id: 'id1', name: 'New' });
  assert.equal(state.campaigns[0].name, 'New');
});

test('renaming a missing campaign is ignored (no broadcast)', () => {
  const store = seededStore();
  drive(store, [{ type: 'campaign/create', name: 'Only' }]);
  assert.equal(store.apply({ type: 'campaign/rename', id: 'nope', name: 'X' }), null);
});

test('deleting a campaign removes it and clears the Presented Scene if it lived there', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
    { type: 'present', sceneId: 'id2' },
  ]);
  assert.equal(store.getState().presentedSceneId, 'id2');
  const state = store.apply({ type: 'campaign/delete', id: 'id1' });
  assert.equal(state.campaigns.length, 0);
  assert.equal(state.presentedSceneId, null, 'nothing is on air once its campaign is gone');
});

test('reordering campaigns moves one to a new index', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'campaign/create', name: 'B' }, // id2
    { type: 'campaign/create', name: 'C' }, // id3
  ]);
  const state = store.apply({ type: 'campaign/reorder', id: 'id3', toIndex: 0 });
  assert.deepEqual(state.campaigns.map((c) => c.name), ['C', 'A', 'B']);
});

test('reordering to the same index is a no-op', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' },
    { type: 'campaign/create', name: 'B' },
  ]);
  assert.equal(store.apply({ type: 'campaign/reorder', id: 'id1', toIndex: 0 }), null);
});

// --- Scene CRUD + duplicate + reorder --------------------------------------

test('scenes are created inside their campaign', () => {
  const store = seededStore();
  const state = drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
    { type: 'scene/create', campaignId: 'id1', name: 'Bridge' }, // id3
  ]);
  assert.deepEqual(state.campaigns[0].scenes.map((s) => s.name), ['Cave', 'Bridge']);
});

test('creating a scene in a missing campaign is ignored', () => {
  const store = seededStore();
  drive(store, [{ type: 'campaign/create', name: 'A' }]);
  assert.equal(store.apply({ type: 'scene/create', campaignId: 'ghost', name: 'X' }), null);
});

test('duplicating a scene inserts a copy right after the original', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
    { type: 'scene/create', campaignId: 'id1', name: 'Bridge' }, // id3
  ]);
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  const scenes = state.campaigns[0].scenes;
  assert.deepEqual(scenes.map((s) => s.name), ['Cave', 'Cave (copy)', 'Bridge']);
  // The copy is a distinct scene with its own id.
  assert.notEqual(scenes[1].id, scenes[0].id);
});

test('renaming a scene finds it across campaigns', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'campaign/create', name: 'B' }, // id2
    { type: 'scene/create', campaignId: 'id2', name: 'Cave' }, // id3
  ]);
  const state = store.apply({ type: 'scene/rename', id: 'id3', name: 'Deep Cave' });
  assert.equal(state.campaigns[1].scenes[0].name, 'Deep Cave');
});

test('deleting the Presented Scene clears what is on air', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
    { type: 'present', sceneId: 'id2' },
  ]);
  const state = store.apply({ type: 'scene/delete', id: 'id2' });
  assert.equal(state.campaigns[0].scenes.length, 0);
  assert.equal(state.presentedSceneId, null);
});

test('deleting a non-presented scene leaves the Presented Scene alone', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
    { type: 'scene/create', campaignId: 'id1', name: 'Bridge' }, // id3
    { type: 'present', sceneId: 'id2' },
  ]);
  const state = store.apply({ type: 'scene/delete', id: 'id3' });
  assert.equal(state.presentedSceneId, 'id2');
});

test('reordering scenes moves within the campaign', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'One' }, // id2
    { type: 'scene/create', campaignId: 'id1', name: 'Two' }, // id3
    { type: 'scene/create', campaignId: 'id1', name: 'Three' }, // id4
  ]);
  const state = store.apply({ type: 'scene/reorder', id: 'id4', toIndex: 0 });
  assert.deepEqual(state.campaigns[0].scenes.map((s) => s.name), ['Three', 'One', 'Two']);
});

test('reordering a scene downward to the last position works', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'One' }, // id2
    { type: 'scene/create', campaignId: 'id1', name: 'Two' }, // id3
    { type: 'scene/create', campaignId: 'id1', name: 'Three' }, // id4
  ]);
  // Move the first scene to the end — the index the DM View sends when a row is
  // dropped below the last one (toIndex === siblings-without-dragged length).
  const state = store.apply({ type: 'scene/reorder', id: 'id2', toIndex: 2 });
  assert.deepEqual(state.campaigns[0].scenes.map((s) => s.name), ['Two', 'Three', 'One']);
});

// --- Background + Scene Space -----------------------------------------------

// A campaign with one scene, ready to receive a background. Returns the store.
function storeWithOneScene() {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
  ]);
  return store;
}

test('a fresh scene starts with no background', () => {
  const store = storeWithOneScene();
  assert.equal(store.getState().campaigns[0].scenes[0].background, null);
});

test('setting a background records its file and pixel dimensions as Scene Space', () => {
  const store = storeWithOneScene();
  const state = store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg-abc123.png', w: 1920, h: 1080, mime: 'image/png' },
  });
  assert.deepEqual(state.campaigns[0].scenes[0].background, {
    file: 'bg-abc123.png',
    w: 1920,
    h: 1080,
    mime: 'image/png',
  });
});

test('replacing a background overwrites the previous descriptor', () => {
  const store = storeWithOneScene();
  drive(store, [
    { type: 'scene/set-background', id: 'id2', background: { file: 'old.png', w: 800, h: 600, mime: 'image/png' } },
  ]);
  const state = store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'new.jpg', w: 2560, h: 1440, mime: 'image/jpeg' },
  });
  assert.deepEqual(state.campaigns[0].scenes[0].background, {
    file: 'new.jpg',
    w: 2560,
    h: 1440,
    mime: 'image/jpeg',
  });
});

test('setting a background preserves its Tile Pyramid descriptor', () => {
  const store = storeWithOneScene();
  const tiles = { size: 512, overlap: 1, format: 'webp', levels: 4, baseId: 'abc12345' };
  const state = store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg-abc.png', w: 4096, h: 4096, mime: 'image/png', tiles },
  });
  assert.deepEqual(state.campaigns[0].scenes[0].background.tiles, tiles, 'the reducer keeps the descriptor');
});

test('a malformed Tile Pyramid descriptor is dropped, not stored', () => {
  const store = storeWithOneScene();
  const state = store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg.png', w: 100, h: 100, mime: 'image/png', tiles: { size: 512 } },
  });
  assert.ok(state.campaigns[0].scenes[0].background, 'the background still lands');
  assert.equal(state.campaigns[0].scenes[0].background.tiles, undefined, 'the junk descriptor is not stored');
});

test('a saved library keeps its Tile Pyramid descriptor through migration on load', () => {
  const tiles = { size: 512, overlap: 1, format: 'webp', levels: 7, baseId: 'deadbeef' };
  const saved = {
    campaigns: [
      {
        id: 'c1',
        name: 'Ashfall',
        scenes: [
          {
            id: 's1',
            name: 'Map',
            background: { file: 'bg-1.png', w: 8000, h: 6000, mime: 'image/png', tiles },
            camera: { x: 0, y: 0, w: 8000, h: 4500, rotation: 0 },
            grid: { type: 'square', cell: 64 },
            objects: [],
            fog: null,
          },
        ],
      },
    ],
    presentedSceneId: null,
    customColors: [],
    rev: 3,
  };
  // A pre-tiling save has no `tiles`; a post-tiling save carries one. Neither may
  // be dropped by the load-time migration (migrateSceneObjects preserves the
  // background verbatim), so a Scene reloaded after a restart still renders from
  // its Pyramid without re-uploading (ADR-0017).
  const store = new Store(saved, { newId: () => 'idX' });
  assert.deepEqual(store.getState().campaigns[0].scenes[0].background.tiles, tiles);
});

test('setting a background on a missing scene is ignored', () => {
  const store = storeWithOneScene();
  assert.equal(
    store.apply({ type: 'scene/set-background', id: 'ghost', background: { file: 'x.png', w: 10, h: 10 } }),
    null,
  );
});

test('a background with non-positive or missing dimensions is rejected', () => {
  const store = storeWithOneScene();
  assert.equal(store.apply({ type: 'scene/set-background', id: 'id2', background: { file: 'x.png', w: 0, h: 10 } }), null);
  assert.equal(store.apply({ type: 'scene/set-background', id: 'id2', background: { file: 'x.png', w: 10, h: -5 } }), null);
  assert.equal(store.apply({ type: 'scene/set-background', id: 'id2', background: { file: '  ', w: 10, h: 10 } }), null);
  assert.equal(store.apply({ type: 'scene/set-background', id: 'id2', background: null }), null);
  assert.equal(store.getState().campaigns[0].scenes[0].background, null, 'scene untouched');
});

test('duplicating a scene carries its background descriptor to the copy', () => {
  const store = storeWithOneScene();
  drive(store, [
    { type: 'scene/set-background', id: 'id2', background: { file: 'bg.png', w: 100, h: 50, mime: 'image/png' } },
  ]);
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  const copy = state.campaigns[0].scenes[1];
  assert.deepEqual(copy.background, { file: 'bg.png', w: 100, h: 50, mime: 'image/png' });
});

// --- Legacy tile migration: scene/set-tiles race guard (issue #84, ADR-0017) -
//
// A pre-tiling Scene gets its Tile Pyramid generated on edit-open. The endpoint
// generates from the original, then applies the descriptor through this reducer
// — but ONLY if the Scene's current background still matches what the client saw
// when it asked, so a racing background replace (or a concurrent generation) is
// never clobbered. This message attaches tiles to the existing background; it
// must NOT re-derive the Camera or reset the Fog the way scene/set-background does.

const TILES_84 = { size: 512, overlap: 1, format: 'webp', levels: 4, baseId: 'newbase12345' };

// A store whose one scene carries a LEGACY background — a real file and Scene
// Space but NO Tile Pyramid (the pre-tiling shape a saved library.json holds).
function storeWithLegacyBackground() {
  const store = storeWithOneScene();
  store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg-legacy.png', w: 1600, h: 1000, mime: 'image/png' },
  });
  return store;
}

test('set-tiles attaches a Pyramid to a legacy background when the file still matches', () => {
  const store = storeWithLegacyBackground();
  const before = store.getState().campaigns[0].scenes[0];
  assert.equal(before.background.tiles, undefined, 'legacy background starts tileless');

  const state = store.apply({
    type: 'scene/set-tiles',
    id: 'id2',
    expectedFile: 'bg-legacy.png',
    tiles: TILES_84,
  });
  assert.ok(state, 'the change applied');
  const after = state.campaigns[0].scenes[0];
  assert.deepEqual(after.background.tiles, TILES_84, 'the Pyramid is now attached');
  // Everything else about the background is untouched.
  assert.equal(after.background.file, before.background.file);
  assert.equal(after.background.w, before.background.w);
  assert.equal(after.background.h, before.background.h);
});

test('set-tiles preserves the Camera and Fog (it is not a background replace)', () => {
  const store = storeWithLegacyBackground();
  // Give the Scene a moved Camera and a painted Fog mask, so a naive reset would
  // be visible.
  store.apply({ type: 'scene/set-camera', id: 'id2', camera: { x: 100, y: 80, w: 800, h: 500 } });
  store.apply({ type: 'fog/touch', id: 'id2', file: 'fog.png' });
  const before = store.getState().campaigns[0].scenes[0];

  const state = store.apply({
    type: 'scene/set-tiles',
    id: 'id2',
    expectedFile: 'bg-legacy.png',
    tiles: TILES_84,
  });
  const after = state.campaigns[0].scenes[0];
  assert.deepEqual(after.camera, before.camera, 'the Camera framing is left exactly as it was');
  assert.deepEqual(after.fog, before.fog, 'the Fog mask (file + rev) is left exactly as it was');
});

test('set-tiles is refused when the background was replaced underneath (file no longer matches)', () => {
  const store = storeWithLegacyBackground();
  // A racing Replace mints a brand-new filename (and its own Pyramid).
  store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg-new.jpg', w: 900, h: 600, mime: 'image/jpeg', tiles: { ...TILES_84, baseId: 'replacement99' } },
  });
  const before = store.getState().campaigns[0].scenes[0].background;

  // The stale generation still points at the OLD file — it must not clobber.
  const result = store.apply({
    type: 'scene/set-tiles',
    id: 'id2',
    expectedFile: 'bg-legacy.png',
    tiles: TILES_84,
  });
  assert.equal(result, null, 'a stale set-tiles is a no-op');
  assert.deepEqual(
    store.getState().campaigns[0].scenes[0].background,
    before,
    'the replacement background is untouched — not clobbered',
  );
});

test('set-tiles from a legacy caller is refused if a Pyramid appeared underneath (concurrent generation)', () => {
  const store = storeWithLegacyBackground();
  // A concurrent generation already attached a Pyramid to the SAME file.
  store.apply({ type: 'scene/set-tiles', id: 'id2', expectedFile: 'bg-legacy.png', tiles: TILES_84 });
  const winner = store.getState().campaigns[0].scenes[0].background.tiles;

  // A second legacy caller (it saw no tiles, so sends no expectedBaseId) must not
  // overwrite the winner and orphan its Tiles on disk.
  const result = store.apply({
    type: 'scene/set-tiles',
    id: 'id2',
    expectedFile: 'bg-legacy.png',
    tiles: { ...TILES_84, baseId: 'loserbase999' },
  });
  assert.equal(result, null, 'the second legacy set-tiles is a no-op');
  assert.deepEqual(
    store.getState().campaigns[0].scenes[0].background.tiles,
    winner,
    'the first generation stays; the loser never lands',
  );
});

test('set-tiles matches on baseId when tiles already existed', () => {
  const store = storeWithLegacyBackground();
  store.apply({ type: 'scene/set-tiles', id: 'id2', expectedFile: 'bg-legacy.png', tiles: TILES_84 });

  // A caller that saw the existing Pyramid names its baseId; a matching one applies.
  const regenerated = { ...TILES_84, baseId: 'regenerated22' };
  const ok = store.apply({
    type: 'scene/set-tiles',
    id: 'id2',
    expectedFile: 'bg-legacy.png',
    expectedBaseId: TILES_84.baseId,
    tiles: regenerated,
  });
  assert.ok(ok, 'a matching-baseId caller may regenerate');
  assert.deepEqual(ok.campaigns[0].scenes[0].background.tiles, regenerated);

  // A caller naming a stale baseId is refused.
  const stale = store.apply({
    type: 'scene/set-tiles',
    id: 'id2',
    expectedFile: 'bg-legacy.png',
    expectedBaseId: TILES_84.baseId, // now out of date — current is 'regenerated22'
    tiles: { ...TILES_84, baseId: 'another33' },
  });
  assert.equal(stale, null, 'a stale-baseId caller is refused');
});

test('set-tiles is a no-op on a scene with no background', () => {
  const store = storeWithOneScene(); // scene id2 has no background
  assert.equal(
    store.apply({ type: 'scene/set-tiles', id: 'id2', expectedFile: 'bg-legacy.png', tiles: TILES_84 }),
    null,
  );
});

test('set-tiles is a no-op on a missing scene', () => {
  const store = storeWithLegacyBackground();
  assert.equal(
    store.apply({ type: 'scene/set-tiles', id: 'ghost', expectedFile: 'bg-legacy.png', tiles: TILES_84 }),
    null,
  );
});

test('set-tiles refuses a malformed Pyramid descriptor', () => {
  const store = storeWithLegacyBackground();
  assert.equal(
    store.apply({ type: 'scene/set-tiles', id: 'id2', expectedFile: 'bg-legacy.png', tiles: { size: 512 } }),
    null,
  );
  assert.equal(store.getState().campaigns[0].scenes[0].background.tiles, undefined, 'nothing was stored');
});

// --- Camera (per-Scene 16:9 framing) ----------------------------------------

// A store with one scene that already has a background, so it has Scene Space to
// bound a Camera. The 16:10 map is width-limited: its default Camera is 1600x900.
function storeWithBackground() {
  const store = storeWithOneScene();
  store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg.png', w: 1600, h: 1000, mime: 'image/png' },
  });
  return store;
}

test('setting a background frames the whole Scene as the default Camera', () => {
  const state = storeWithBackground().getState();
  assert.deepEqual(state.campaigns[0].scenes[0].camera, { x: 0, y: 50, w: 1600, h: 900, rotation: 0 });
});

test('a scene with no background has no Camera to frame', () => {
  const store = storeWithOneScene();
  assert.equal(store.getState().campaigns[0].scenes[0].camera, null);
});

test('panning the Camera stores a moved, clamped 16:9 rect', () => {
  const store = storeWithBackground();
  // Zoom in first, then push it past the right/bottom edges.
  drive(store, [{ type: 'scene/set-camera', id: 'id2', camera: { x: 200, y: 200, w: 800, h: 450 } }]);
  const state = store.apply({ type: 'scene/set-camera', id: 'id2', camera: { x: 5000, y: 5000, w: 800, h: 450 } });
  assert.deepEqual(state.campaigns[0].scenes[0].camera, { x: 800, y: 550, w: 800, h: 450, rotation: 0 });
});

test('a distorted Camera is snapped to 16:9 and capped at the overscan limit', () => {
  const store = storeWithBackground();
  const state = store.apply({ type: 'scene/set-camera', id: 'id2', camera: { x: -100, y: -100, w: 99999, h: 12 } });
  const cam = state.campaigns[0].scenes[0].camera;
  assert.ok(Math.abs(cam.w / cam.h - 16 / 9) < 1e-9, 'clamped to 16:9');
  // The frame may now zoom out past the Scene, capped at 3× the fitting width (1600).
  assert.equal(cam.w, 4800, 'capped at the overscan limit');
});

test('setting the Camera on a backgroundless (or missing) scene is ignored', () => {
  const store = storeWithOneScene(); // id2 has no background yet
  assert.equal(store.apply({ type: 'scene/set-camera', id: 'id2', camera: { x: 0, y: 0, w: 100, h: 56.25 } }), null);
  assert.equal(store.apply({ type: 'scene/set-camera', id: 'ghost', camera: { x: 0, y: 0, w: 100, h: 56.25 } }), null);
});

test('re-sending the same Camera is a no-op (no needless broadcast)', () => {
  const store = storeWithBackground();
  const cam = store.getState().campaigns[0].scenes[0].camera;
  assert.equal(store.apply({ type: 'scene/set-camera', id: 'id2', camera: cam }), null);
});

test('a rotated Camera is stored on its swapped 9:16 aspect, not corrected to 16:9', () => {
  // The DM rotates 90°: the client sends a 9:16 rect with rotation 90. The store's
  // defensive clamp must honour the swap, not "fix" it back to a 16:9 upright frame.
  const store = storeWithBackground(); // 1600x1000 Scene Space
  const state = store.apply({
    type: 'scene/set-camera',
    id: 'id2',
    camera: { x: 700, y: 100, w: 450, h: 800, rotation: 90 },
  });
  const cam = state.campaigns[0].scenes[0].camera;
  assert.equal(cam.rotation, 90, 'rotation is kept');
  assert.ok(Math.abs(cam.w / cam.h - 9 / 16) < 1e-9, 'clamped to 9:16, the turned aspect');
});

test('a stray non-step rotation is snapped to a legal 90° step', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'scene/set-camera',
    id: 'id2',
    camera: { x: 200, y: 200, w: 800, h: 450, rotation: 200 },
  });
  assert.equal(state.campaigns[0].scenes[0].camera.rotation, 180, 'snapped to the nearest step');
});

test('re-sending the same rect but a new rotation is not a no-op', () => {
  const store = storeWithBackground();
  drive(store, [{ type: 'scene/set-camera', id: 'id2', camera: { x: 400, y: 275, w: 800, h: 450 } }]);
  const state = store.apply({
    type: 'scene/set-camera',
    id: 'id2',
    camera: { x: 575, y: 100, w: 450, h: 800, rotation: 90 },
  });
  assert.ok(state, 'a rotation change broadcasts');
  assert.equal(state.campaigns[0].scenes[0].camera.rotation, 90);
});

test('replacing the background re-clamps the saved Camera to the new Scene', () => {
  const store = storeWithBackground();
  drive(store, [{ type: 'scene/set-camera', id: 'id2', camera: { x: 900, y: 500, w: 700, h: 393.75 } }]);
  // Swap in a much smaller Scene Space; the framing is re-clamped to it.
  const state = store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'small.png', w: 640, h: 480, mime: 'image/png' },
  });
  const cam = state.campaigns[0].scenes[0].camera;
  assert.ok(Math.abs(cam.w / cam.h - 16 / 9) < 1e-9, 'still 16:9');
  // Re-clamped against the new Scene: no wider than its overscan cap (3× the fit).
  assert.ok(cam.w <= 640 * 3 + 1e-9, 'capped at the new Scene overscan');
});

test('duplicating a scene carries its Camera to the copy', () => {
  const store = storeWithBackground();
  drive(store, [{ type: 'scene/set-camera', id: 'id2', camera: { x: 300, y: 200, w: 800, h: 450 } }]);
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  assert.deepEqual(state.campaigns[0].scenes[1].camera, { x: 300, y: 200, w: 800, h: 450, rotation: 0 });
});

// --- Grid (per-Scene cells + scale) -----------------------------------------

test('a fresh scene starts with a default Grid (a visible 5 ft square)', () => {
  const grid = storeWithOneScene().getState().campaigns[0].scenes[0].grid;
  assert.equal(grid.type, 'square');
  assert.equal(grid.feetPerCell, 5);
  assert.equal(grid.showOnViewer, true);
});

test('setting the Grid merges a patch and persists it on the scene', () => {
  const store = storeWithOneScene();
  const state = store.apply({
    type: 'scene/set-grid',
    id: 'id2',
    grid: { type: 'hex', orientation: 'flat', cell: 96, feetPerCell: 10 },
  });
  const grid = state.campaigns[0].scenes[0].grid;
  assert.equal(grid.type, 'hex');
  assert.equal(grid.orientation, 'flat');
  assert.equal(grid.cell, 96);
  assert.equal(grid.feetPerCell, 10);
  assert.equal(grid.showOnViewer, true, 'fields not in the patch are preserved');
});

test('a Grid patch is normalized, rejecting nonsensical values', () => {
  const store = storeWithOneScene();
  // A valid field (cell 200) alongside junk: the change lands while the junk is
  // scrubbed back to sane defaults.
  const state = store.apply({
    type: 'scene/set-grid',
    id: 'id2',
    grid: { cell: 200, type: 'triangle', feetPerCell: 0 },
  });
  const grid = state.campaigns[0].scenes[0].grid;
  assert.equal(grid.cell, 200); // the valid change applied
  assert.equal(grid.type, 'square'); // unknown type ignored
  assert.equal(grid.feetPerCell, 5); // bad scale falls back to default
});

test('toggling the Grid off the Viewer keeps everything else', () => {
  const store = storeWithOneScene();
  drive(store, [{ type: 'scene/set-grid', id: 'id2', grid: { cell: 120 } }]);
  const state = store.apply({ type: 'scene/set-grid', id: 'id2', grid: { showOnViewer: false } });
  const grid = state.campaigns[0].scenes[0].grid;
  assert.equal(grid.showOnViewer, false);
  assert.equal(grid.cell, 120);
});

test('re-sending an unchanged Grid is a no-op (no needless broadcast)', () => {
  const store = storeWithOneScene();
  drive(store, [{ type: 'scene/set-grid', id: 'id2', grid: { type: 'hex' } }]);
  assert.equal(store.apply({ type: 'scene/set-grid', id: 'id2', grid: { type: 'hex' } }), null);
});

test('setting the Grid on a missing scene, or with no patch, is ignored', () => {
  const store = storeWithOneScene();
  assert.equal(store.apply({ type: 'scene/set-grid', id: 'ghost', grid: { type: 'hex' } }), null);
  assert.equal(store.apply({ type: 'scene/set-grid', id: 'id2' }), null);
  assert.equal(store.apply({ type: 'scene/set-grid', id: 'id2', grid: null }), null);
});

test('the Grid is independent of the Camera and needs no background', () => {
  const store = storeWithOneScene(); // id2 has no background
  const state = store.apply({ type: 'scene/set-grid', id: 'id2', grid: { cell: 64 } });
  assert.equal(state.campaigns[0].scenes[0].grid.cell, 64);
  assert.equal(state.campaigns[0].scenes[0].camera, null, 'the Grid did not touch the Camera');
});

test('duplicating a scene carries its Grid to the copy', () => {
  const store = storeWithOneScene();
  drive(store, [{ type: 'scene/set-grid', id: 'id2', grid: { type: 'hex', cell: 80 } }]);
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  assert.equal(state.campaigns[0].scenes[1].grid.type, 'hex');
  assert.equal(state.campaigns[0].scenes[1].grid.cell, 80);
});

// --- Fog (per-Scene reduced-resolution mask descriptor) ---------------------

test('a fresh scene has no Fog until it has Scene Space to size the mask', () => {
  assert.equal(storeWithOneScene().getState().campaigns[0].scenes[0].fog, null);
});

test('setting a background initializes a fully-fogged mask descriptor', () => {
  const fog = storeWithBackground().getState().campaigns[0].scenes[0].fog;
  // 1600×1000 at the ¼ fog scale → a 400×250 mask, no painted file yet.
  assert.deepEqual(fog, { file: null, w: 400, h: 250, rev: 0 });
});

test('replacing the background re-fogs the scene (new Scene Space, fresh mask)', () => {
  const store = storeWithBackground();
  drive(store, [{ type: 'fog/touch', id: 'id2', file: 'fog.png' }]); // paint something
  assert.equal(store.getState().campaigns[0].scenes[0].fog.file, 'fog.png');
  const state = store.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'small.png', w: 800, h: 600, mime: 'image/png' },
  });
  assert.deepEqual(state.campaigns[0].scenes[0].fog, { file: null, w: 200, h: 150, rev: 0 });
});

test('fog/touch records the painted file and bumps the revision', () => {
  const store = storeWithBackground();
  const first = store.apply({ type: 'fog/touch', id: 'id2', file: 'fog.png' });
  assert.equal(first.campaigns[0].scenes[0].fog.file, 'fog.png');
  assert.equal(first.campaigns[0].scenes[0].fog.rev, 1, 'first paint bumps rev to 1');
  const second = store.apply({ type: 'fog/touch', id: 'id2', file: 'fog.png' });
  assert.equal(second.campaigns[0].scenes[0].fog.rev, 2, 'each save bumps rev for re-fetch');
});

test('fog/touch on a scene with no Scene Space (or missing) is ignored', () => {
  const store = storeWithOneScene(); // id2 has no background/fog yet
  assert.equal(store.apply({ type: 'fog/touch', id: 'id2', file: 'fog.png' }), null);
  assert.equal(store.apply({ type: 'fog/touch', id: 'ghost', file: 'fog.png' }), null);
});

test('duplicating a scene carries its Fog descriptor to the copy', () => {
  const store = storeWithBackground();
  drive(store, [{ type: 'fog/touch', id: 'id2', file: 'fog.png' }]);
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  assert.deepEqual(state.campaigns[0].scenes[1].fog, { file: 'fog.png', w: 400, h: 250, rev: 1 });
});

// --- Objects (the Scene's content stack, ADR-0007) ---------------------------

// storeWithBackground's scene id2 is 1600×1000; object ids continue from the
// seeded factory (id3, id4, …).
function addOverlay(store, sceneId, image = { w: 400, h: 200 }, file = 'ov.png') {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'overlay', file, mime: 'image/png', ...image },
  });
}

function addMeasurement(store, sceneId, m = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'measurement', shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 300, y: 0 }, ...m },
  });
}

// The Scene's Objects without the Fog marker (most assertions care about those).
function objectsOf(state) {
  return state.campaigns[0].scenes[0].objects.filter((o) => o.type !== 'fog');
}

test('a fresh scene starts with just the Fog marker in its stack', () => {
  const store = storeWithOneScene();
  assert.deepEqual(store.getState().campaigns[0].scenes[0].objects, [{ id: 'fog', type: 'fog' }]);
});

test('adding an overlay places it centred, native-sized, visible and below Fog', () => {
  const store = storeWithBackground();
  const state = addOverlay(store, 'id2', { w: 400, h: 200 });
  const objects = state.campaigns[0].scenes[0].objects;
  assert.deepEqual(
    objects.map((o) => o.type),
    ['overlay', 'fog'],
    'the overlay slides in below the Fog marker (the old overlay band)',
  );
  const ov = objects[0];
  assert.deepEqual(
    [ov.file, ov.x, ov.y, ov.w, ov.h, ov.visible],
    ['ov.png', 600, 400, 400, 200, true],
  );
  assert.equal(ov.shared, false, 'a new Object defaults not-shared (compose, then reveal)');
  assert.ok(ov.id, 'gets a server-minted id');
});

test('an overlay larger than the Scene is scaled to fit on add', () => {
  const store = storeWithBackground();
  const state = addOverlay(store, 'id2', { w: 3200, h: 1600 });
  const ov = objectsOf(state)[0];
  assert.equal(ov.w, 1600);
  assert.equal(ov.h, 800);
});

test('adding an Object to a scene with no background is rejected', () => {
  const store = storeWithOneScene(); // id2 has no background
  assert.equal(addOverlay(store, 'id2'), null);
  assert.equal(addMeasurement(store, 'id2'), null);
});

test('a malformed Object descriptor is ignored', () => {
  const store = storeWithBackground();
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'overlay', file: 'x.png' } }), null); // no dims
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'overlay', w: 10, h: 10 } }), null); // no file
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'wormhole' } }), null); // unknown type
  assert.equal(
    store.apply({ type: 'object/add', id: 'ghost', object: { type: 'overlay', file: 'x.png', w: 1, h: 1 } }),
    null,
  );
});

test('a drawn measurement persists as an Object on top of the stack', () => {
  const store = storeWithBackground();
  const state = addMeasurement(store, 'id2', { shape: 'cone', shared: true, highlight: true });
  const objects = state.campaigns[0].scenes[0].objects;
  assert.deepEqual(
    objects.map((o) => o.type),
    ['fog', 'measurement'],
    'a measurement lands above Fog (the old ephemeral band)',
  );
  const m = objects[1];
  assert.equal(m.shape, 'cone');
  assert.equal(m.shared, true, 'the DM chose to share this one');
  assert.equal(m.highlight, true, 'the grid effect rides along');
  assert.equal(m.visible, true);
  assert.ok(m.id, 'gets a server-minted id');
});

test('a measurement defaults not-shared and rejects junk or zero-size geometry', () => {
  const store = storeWithBackground();
  const state = addMeasurement(store, 'id2');
  assert.equal(objectsOf(state)[0].shared, false);
  assert.equal(
    addMeasurement(store, 'id2', { origin: { x: 5, y: 5 }, end: { x: 5, y: 5 } }),
    null,
    'a click that never moved is nothing',
  );
  assert.equal(addMeasurement(store, 'id2', { origin: { x: NaN, y: 0 } }), null);
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'measurement' } }), null);
});

function addText(store, sceneId, t = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'text', text: 'Bree', x: 100, y: 50, w: 300, size: 48, ...t },
  });
}

test('a committed Text persists as an Object on top of the stack (ticket 04)', () => {
  const store = storeWithBackground();
  const state = addText(store, 'id2', { font: 'blackletter', align: 'center' });
  const objects = state.campaigns[0].scenes[0].objects;
  assert.deepEqual(
    objects.map((o) => o.type),
    ['fog', 'text'],
    'a Text lands above Fog, like the other annotations',
  );
  const t = objects[1];
  assert.equal(t.text, 'Bree');
  assert.deepEqual([t.x, t.y, t.w, t.size], [100, 50, 300, 48]);
  assert.equal(t.font, 'blackletter');
  assert.equal(t.align, 'center');
  assert.equal(t.shared, false, 'a new Text defaults not-shared (compose, then reveal)');
  assert.equal(t.visible, true);
  assert.ok(t.id, 'gets a server-minted id');
});

test('a Text with no words (or junk placement) is rejected on add', () => {
  const store = storeWithBackground();
  assert.equal(addText(store, 'id2', { text: '' }), null);
  assert.equal(addText(store, 'id2', { text: '   ' }), null);
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'text' } }), null);
  assert.equal(addText(store, 'id2', { x: NaN }), null);
});

test('updating a Text edits its words, box and formatting through the gate', () => {
  const store = storeWithBackground();
  const id = objectsOf(addText(store, 'id2'))[0].id;

  const next = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { text: 'The Prancing Pony', w: 400, size: 64, font: 'fell', fill: '#aabb00', align: 'right', bold: true, outlineColor: '#112233', outlineWidth: 3 },
  });
  const t = objectsOf(next)[0];
  assert.equal(t.text, 'The Prancing Pony');
  assert.deepEqual([t.w, t.size], [400, 64]);
  assert.deepEqual([t.font, t.fill, t.align, t.bold], ['fell', '#aabb00', 'right', true]);
  assert.deepEqual([t.outlineColor, t.outlineWidth], ['#112233', 3]);

  // A patch may not erase the words entirely — an empty Text is an invisible,
  // unpickable Object (the client deletes it instead), like a zero-size shape.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { text: '  ' } }), null);
  // Junk falls back through the gate; when that lands on the current value the
  // patch is a no-op.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { size: 'big' } }), null);

  const spun = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { rotation: -90 } });
  assert.equal(objectsOf(spun)[0].rotation, 270, 'rotation wraps like every Object');
});

function addDrawing(store, sceneId, d = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: {
      type: 'drawing',
      strokes: [[{ x: 10, y: 10 }, { x: 60, y: 40 }]],
      color: '#aabbcc',
      thickness: 8,
      ...d,
    },
  });
}

// A pass id in the one shape the store accepts from a client (crypto.randomUUID).
const PASS_ID = '6f1b0c3a-4b2d-4e5f-8a9b-0c1d2e3f4a5b';

test('a committed Drawing persists on top of the stack with the client id (ticket 05)', () => {
  const store = storeWithBackground();
  const state = addDrawing(store, 'id2', { id: PASS_ID });
  const objects = state.campaigns[0].scenes[0].objects;
  assert.deepEqual(
    objects.map((o) => o.type),
    ['fog', 'drawing'],
    'a Drawing lands above Fog, like the other annotations',
  );
  const d = objects[1];
  assert.equal(d.id, PASS_ID, 'the client-minted pass id is kept, so later strokes can join it');
  assert.deepEqual(d.strokes, [[{ x: 10, y: 10 }, { x: 60, y: 40 }]]);
  assert.deepEqual([d.color, d.thickness], ['#aabbcc', 8]);
  assert.equal(d.shared, false, 'a new Drawing defaults not-shared (compose, then reveal)');
  assert.equal(d.visible, true);
});

test('a Drawing add refuses a taken or junk id, and refuses no strokes at all', () => {
  const store = storeWithBackground();
  addDrawing(store, 'id2', { id: PASS_ID });
  const again = addDrawing(store, 'id2', { id: PASS_ID });
  const ids = objectsOf(again).map((o) => o.id);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[1], PASS_ID, 'a colliding id gets a fresh server id instead');
  // Only the UUID shape the client mints is accepted — a free-form string
  // would ride unescaped into both windows' markup.
  const freeform = addDrawing(store, 'id2', { id: '"><img onerror=x>' });
  assert.notEqual(objectsOf(freeform).at(-1).id, '"><img onerror=x>', 'a non-UUID id gets a server id');
  const unnamed = addDrawing(store, 'id2', { id: 42 });
  assert.ok(objectsOf(unnamed).at(-1).id, 'a non-string id gets a server id');

  assert.equal(addDrawing(store, 'id2', { strokes: [] }), null, 'a strokeless Drawing is nothing');
  assert.equal(addDrawing(store, 'id2', { strokes: [[{ x: 1, y: 1 }]] }), null, 'one point is not a stroke');
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'drawing' } }), null);
});

test('updating a Drawing replaces strokes and restyles through the gate', () => {
  const store = storeWithBackground();
  const id = objectsOf(addDrawing(store, 'id2'))[0].id;

  // A second stroke of the pass arrives as the whole run.
  const strokes = [
    [{ x: 10, y: 10 }, { x: 60, y: 40 }],
    [{ x: 0, y: 0 }, { x: 5, y: 5 }],
  ];
  const next = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { strokes, color: '#112233', thickness: 12 },
  });
  const d = objectsOf(next)[0];
  assert.deepEqual(d.strokes, strokes);
  assert.deepEqual([d.color, d.thickness], ['#112233', 12]);

  // A patch may not erase every stroke — the client deletes the Object instead.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { strokes: [] } }), null);
  // A non-numeric thickness never merges, so the patch changes nothing.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { thickness: 'thick' } }), null);

  const spun = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { rotation: -90 } });
  assert.equal(objectsOf(spun)[0].rotation, 270, 'rotation wraps like every Object');
});

// --- Token (ADR-0013, ticket 01) ---------------------------------------------

function addToken(store, sceneId, t = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'token', x: 100, y: 200, ...t },
  });
}

test('object/add lands a Token on top, born with the default chip and no light', () => {
  const store = storeWithBackground();
  const state = addToken(store, 'id2', { label: 'A1', color: '#4aa3ff' });
  const objects = state.campaigns[0].scenes[0].objects;
  assert.deepEqual(objects.map((o) => o.type), ['fog', 'token'], 'a Token lands above Fog like a Light');
  const tk = objects[1];
  assert.deepEqual([tk.x, tk.y], [100, 200]);
  assert.deepEqual([tk.label, tk.color], ['A1', '#4aa3ff']);
  assert.equal(tk.light, null, 'a new Token emits nothing — None');
  assert.deepEqual(tk.vision, { darkvision: 0 });
  assert.equal('shared' in tk, false, 'a Token has no Shared axis');
  assert.equal(tk.visible, true);
});

test('a Token add needs a placement (x/y finite) like a Light', () => {
  const store = storeWithBackground();
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'token' } }), null);
  assert.equal(store.apply({ type: 'object/add', id: 'id2', object: { type: 'token', x: 'a', y: 1 } }), null);
});

test('object/update moves a Token, relabels, recolours and sets darkvision through the gate', () => {
  const store = storeWithBackground();
  const id = objectsOf(addToken(store, 'id2'))[0].id;
  const next = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { x: 300, y: 400, label: 'PARTY', color: '#00ff88', vision: { darkvision: 60 } },
  });
  const tk = objectsOf(next)[0];
  assert.deepEqual([tk.x, tk.y], [300, 400]);
  assert.equal(tk.label, 'PA', 'the label clamps to two chars through the gate');
  assert.equal(tk.color, '#00ff88');
  assert.deepEqual(tk.vision, { darkvision: 60 });
  // A negative distance clamps to 0 (never merges junk).
  const clamped = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { vision: { darkvision: -5 } } });
  assert.deepEqual(objectsOf(clamped)[0].vision, { darkvision: 0 });
});

test("a Token's embedded light rides object/update: None → preset → knob → On/Off", () => {
  const store = storeWithBackground();
  const id = objectsOf(addToken(store, 'id2'))[0].id;
  // A preset sends the whole slice, turning the Token's light on from None.
  const torched = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { light: { color: '#ff9a3c', intensity: 1, radius: 20, falloff: 0.5, lit: true, flicker: true, animation: 'none', speed: 0.5 } },
  });
  let tk = objectsOf(torched)[0];
  assert.equal(tk.light.radius, 20);
  assert.equal(tk.light.lit, true);
  assert.equal('x' in tk.light, false, 'the embedded light owns no position');
  // A single knob merges onto the current light, leaving the rest.
  const dimmer = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { light: { intensity: 0.5 } } });
  tk = objectsOf(dimmer)[0];
  assert.equal(tk.light.intensity, 0.5);
  assert.equal(tk.light.radius, 20, 'the untouched fields survive the merge');
  // The chip's On/Off is a single-field light patch.
  const off = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { light: { lit: false } } });
  assert.equal(objectsOf(off)[0].light.lit, false);
  // None clears the light back to nothing.
  const cleared = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { light: null } });
  assert.equal(objectsOf(cleared)[0].light, null);
});

// --- object/paste (ticket 03) ----------------------------------------------

// A paste id in the one shape the store accepts from a client (crypto.randomUUID),
// distinct from the drawing PASS_ID so the two tests never collide.
const PASTE_ID = '7a2c1d4b-5c3e-4f6a-9b0c-1d2e3f4a5b6c';

test('object/paste lands a full descriptor on top with the client id, forced unlocked', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'object/paste',
    id: 'id2',
    object: {
      id: PASTE_ID,
      type: 'light',
      name: 'Torch',
      visible: false,
      shared: false,
      locked: true, // a copy may have held a lock; the paste must strip it
      x: 500,
      y: 600,
      color: '#ffcc88',
      intensity: 0.8,
      radius: 300,
    },
  });
  const objects = state.campaigns[0].scenes[0].objects;
  assert.deepEqual(
    objects.map((o) => o.type),
    ['fog', 'light'],
    'a paste lands on top of the stack, like a drawn annotation',
  );
  const o = objects[1];
  assert.equal(o.id, PASTE_ID, 'the client-minted id is kept, so the paste can pre-select it');
  assert.equal(o.locked, false, 'a paste always arrives unlocked, whatever the copy held');
  assert.equal(o.visible, false, 'every other state axis survives the paste');
  assert.equal(o.shared, false);
  assert.deepEqual([o.x, o.y], [500, 600], 'the pasted geometry is trusted, not re-placed');
});

test('a pasted overlay keeps its pasted placement, unlike a fresh add', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'object/paste',
    id: 'id2',
    object: {
      id: PASTE_ID,
      type: 'overlay',
      file: 'ov.png',
      mime: 'image/png',
      x: 700,
      y: 300,
      w: 120,
      h: 90,
      rotation: 90,
      opacity: 0.5,
    },
  });
  const o = objectsOf(state)[0];
  // A fresh object/add would re-centre via defaultOverlay; a paste trusts the copy.
  assert.deepEqual([o.x, o.y, o.w, o.h], [700, 300, 120, 90]);
  assert.deepEqual([o.rotation, o.opacity], [90, 0.5]);
});

test('object/paste refuses a taken or junk id, and refuses junk targets', () => {
  const store = storeWithBackground();
  const desc = { id: PASTE_ID, type: 'light', x: 10, y: 10 };
  store.apply({ type: 'object/paste', id: 'id2', object: desc });

  // A colliding id gets a fresh server id rather than clobbering the first paste.
  const again = store.apply({ type: 'object/paste', id: 'id2', object: { ...desc, x: 20, y: 20 } });
  const ids = objectsOf(again).map((o) => o.id);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[1], PASTE_ID, 'a colliding id gets a fresh server id');

  // A non-UUID id would ride unescaped into both windows' markup — refused.
  const freeform = store.apply({ type: 'object/paste', id: 'id2', object: { ...desc, id: '"><img onerror=x>' } });
  assert.notEqual(objectsOf(freeform).at(-1).id, '"><img onerror=x>');

  // A scene with no background can't hold Objects; an unknown type is nothing.
  assert.equal(store.apply({ type: 'object/paste', id: 'ghost', object: desc }), null);
  assert.equal(store.apply({ type: 'object/paste', id: 'id2', object: { type: 'wormhole' } }), null);
  assert.equal(store.apply({ type: 'object/paste', id: 'id2', object: null }), null);
});

test('a pasted Wall keeps its chain and carries no Shared axis', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'object/paste',
    id: 'id2',
    object: { id: PASTE_ID, type: 'wall', points: [{ x: 0, y: 0 }, { x: 60, y: 0 }], shared: true },
  });
  const o = objectsOf(state)[0];
  assert.equal(o.type, 'wall');
  assert.deepEqual(o.points, [{ x: 0, y: 0 }, { x: 60, y: 0 }]);
  assert.equal('shared' in o, false, 'a Wall never gains a Shared axis, even from a stray paste');
});

// --- Group core (ADR-0011, ticket 05) --------------------------------------

test('object/add lands a Group with its normalized children in the stack', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'object/add',
    id: 'id2',
    object: {
      type: 'group',
      name: 'Trap room',
      children: [
        { id: 'c1', type: 'light', x: 10, y: 20 },
        { id: 'c2', type: 'wall', points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] },
      ],
    },
  });
  const objects = objectsOf(state);
  assert.equal(objects.length, 1);
  const g = objects[0];
  assert.equal(g.type, 'group');
  assert.equal(g.name, 'Trap room');
  assert.ok(g.id, 'the Group gets a server-minted id');
  assert.equal(g.children.length, 2);
  assert.equal(g.children[0].type, 'light');
});

test('object/add rejects a nested Group, Fog, or Camera inside a Group (one level)', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'object/add',
    id: 'id2',
    object: {
      type: 'group',
      children: [
        { id: 'inner', type: 'group', children: [{ id: 'deep', type: 'light', x: 1, y: 1 }] },
        { id: 'fog', type: 'fog' },
        { id: 'cam', type: 'camera' },
        { id: 'ok', type: 'text', text: 'hi', x: 5, y: 5 },
      ],
    },
  });
  const g = objectsOf(state)[0];
  assert.deepEqual(g.children.map((c) => c.type), ['text'], 'only the plain Object survives the gate');
});

test('object/paste mints fresh ids into a Group’s children, not just the Group', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'object/paste',
    id: 'id2',
    object: {
      id: PASTE_ID,
      type: 'group',
      name: 'Camp',
      children: [
        { id: 'child-a', type: 'light', x: 10, y: 10 },
        { id: 'child-b', type: 'overlay', file: 'o.png', mime: 'image/png', x: 0, y: 0, w: 20, h: 20 },
      ],
    },
  });
  const g = objectsOf(state)[0];
  assert.equal(g.id, PASTE_ID, 'the client-minted Group id is kept for pre-select');
  assert.equal(g.children.length, 2);
  assert.notEqual(g.children[0].id, 'child-a', 'a child gets a fresh id so two pastes never collide');
  assert.notEqual(g.children[1].id, 'child-b');
  assert.notEqual(g.children[0].id, g.children[1].id, 'the fresh child ids are distinct');
});

test('object/paste forces a pasted Group and its members unlocked', () => {
  const store = storeWithBackground();
  const state = store.apply({
    type: 'object/paste',
    id: 'id2',
    object: {
      id: PASTE_ID,
      type: 'group',
      locked: true,
      children: [{ id: 'c1', type: 'light', x: 1, y: 1, locked: true }],
    },
  });
  const g = objectsOf(state)[0];
  assert.equal(g.locked, false, 'the pasted Group arrives unlocked');
  assert.equal(g.children[0].locked, false, 'its members arrive unlocked too');
});

test('object/group gathers the named members into one Group at the top member’s slot', () => {
  const store = storeWithBackground();
  // Three top-level objects, stacked a (back) … c (front).
  drive(store, [
    { type: 'object/paste', id: 'id2', object: { id: '11111111-1111-4111-8111-111111111111', type: 'light', x: 1, y: 1 } },
    { type: 'object/paste', id: 'id2', object: { id: '22222222-2222-4222-8222-222222222222', type: 'light', x: 2, y: 2 } },
    { type: 'object/paste', id: 'id2', object: { id: '33333333-3333-4333-8333-333333333333', type: 'light', x: 3, y: 3 } },
  ]);
  const before = objectsOf(store.getState());
  const [a, b, c] = before.map((o) => o.id);
  // Group the back and front, leaving the middle alone.
  const state = store.apply({ type: 'object/group', id: 'id2', objectIds: [a, c] });
  const objects = objectsOf(state);
  // Two top-level entries now: the untouched middle and the new Group.
  assert.equal(objects.length, 2);
  const g = objects.find((o) => o.type === 'group');
  assert.ok(g, 'a Group is created');
  assert.ok(g.id, 'the Group gets a server-minted id');
  assert.deepEqual(g.children.map((m) => m.id), [a, c], 'members keep their stack order inside');
  assert.equal(objects.some((o) => o.id === b), true, 'the ungrouped object stays top-level');
});

test('object/group refuses fewer than two members, or a Group/Fog member', () => {
  const store = storeWithBackground();
  const s = store.apply({
    type: 'object/paste',
    id: 'id2',
    object: { id: '44444444-4444-4444-8444-444444444444', type: 'light', x: 1, y: 1 },
  });
  const lone = objectsOf(s)[0].id;
  assert.equal(store.apply({ type: 'object/group', id: 'id2', objectIds: [lone] }), null, 'one member is nothing');
  assert.equal(store.apply({ type: 'object/group', id: 'id2', objectIds: [lone, 'fog'] }), null, 'Fog can’t be grouped');
  assert.equal(store.apply({ type: 'object/group', id: 'id2', objectIds: [] }), null);
});

test('object/ungroup dissolves a Group in place, its members back in stack order', () => {
  const store = storeWithBackground();
  drive(store, [
    { type: 'object/paste', id: 'id2', object: { id: '55555555-5555-4555-8555-555555555555', type: 'light', x: 1, y: 1 } },
    { type: 'object/paste', id: 'id2', object: { id: '66666666-6666-4666-8666-666666666666', type: 'light', x: 2, y: 2 } },
  ]);
  const [a, b] = objectsOf(store.getState()).map((o) => o.id);
  const grouped = store.apply({ type: 'object/group', id: 'id2', objectIds: [a, b] });
  const gid = objectsOf(grouped)[0].id;
  const state = store.apply({ type: 'object/ungroup', id: 'id2', objectId: gid });
  const objects = objectsOf(state);
  assert.equal(objects.some((o) => o.type === 'group'), false, 'the Group is gone');
  assert.deepEqual(objects.map((o) => o.id), [a, b], 'members splice back in their order at the Group’s slot');
});

test('object/ungroup is a no-op on a non-Group id', () => {
  const store = storeWithBackground();
  const s = store.apply({
    type: 'object/paste',
    id: 'id2',
    object: { id: '77777777-7777-4777-8777-777777777777', type: 'light', x: 1, y: 1 },
  });
  const lid = objectsOf(s)[0].id;
  assert.equal(store.apply({ type: 'object/ungroup', id: 'id2', objectId: lid }), null);
});

// --- object/move (ticket 06: list drag in / out / child reorder) -----------

// A scene with two top-level Lights (a, b) and a Group holding two members
// (m1, m2), so a move can cross between the main stack and the Group's children.
// Returns { store, a, b, gid, m1, m2 } with the current ids.
function sceneWithGroupAndLoose() {
  const store = storeWithBackground();
  store.apply({ type: 'object/add', id: 'id2', object: { type: 'light', x: 1, y: 1 } });
  store.apply({ type: 'object/add', id: 'id2', object: { type: 'light', x: 2, y: 2 } });
  store.apply({
    type: 'object/add',
    id: 'id2',
    object: {
      type: 'group',
      name: 'Camp',
      children: [
        { id: 'seed-m1', type: 'light', x: 3, y: 3 },
        { id: 'seed-m2', type: 'light', x: 4, y: 4 },
      ],
    },
  });
  const objects = objectsOf(store.getState());
  const [a, b] = objects.filter((o) => o.type === 'light').map((o) => o.id);
  const g = objects.find((o) => o.type === 'group');
  const [m1, m2] = g.children.map((c) => c.id);
  return { store, a, b, gid: g.id, m1, m2 };
}

test('object/move drags a top-level Object into a Group at a child index', () => {
  const { store, a, gid } = sceneWithGroupAndLoose();
  const state = store.apply({ type: 'object/move', id: 'id2', objectId: a, toGroupId: gid, toIndex: 1 });
  const objects = objectsOf(state);
  assert.equal(objects.some((o) => o.id === a), false, 'the Object left the main stack');
  const g = objects.find((o) => o.id === gid);
  assert.equal(g.children.length, 3, 'it landed among the Group’s children');
  assert.equal(g.children[1].id, a, 'at the drop index inside the Group');
});

test('object/move drags a member out to a top-level slot', () => {
  const { store, gid, m1 } = sceneWithGroupAndLoose();
  const state = store.apply({ type: 'object/move', id: 'id2', objectId: m1, toGroupId: null, toIndex: 0 });
  const objects = objectsOf(state);
  assert.equal(objects[0].id, m1, 'the member spliced back into the main stack at the drop index');
  const g = objects.find((o) => o.id === gid);
  assert.equal(g.children.length, 1, 'and left the Group');
  assert.equal(g.children.some((c) => c.id === m1), false);
});

test('object/move reorders a member within its own Group', () => {
  const { store, gid, m1, m2 } = sceneWithGroupAndLoose();
  // Children start [m1, m2]; move m1 after m2.
  const state = store.apply({ type: 'object/move', id: 'id2', objectId: m1, toGroupId: gid, toIndex: 1 });
  const g = objectsOf(state).find((o) => o.id === gid);
  assert.deepEqual(g.children.map((c) => c.id), [m2, m1], 'the child order changed');
});

test('object/move refuses to nest a Group, and refuses moving Fog into a Group', () => {
  const { store, gid, a, b } = sceneWithGroupAndLoose();
  // A second Group made from the two loose Lights can't move inside the first
  // (one level only, ADR-0011).
  store.apply({ type: 'object/group', id: 'id2', objectIds: [a, b] });
  const g2 = objectsOf(store.getState()).find((o) => o.type === 'group' && o.id !== gid);
  assert.ok(g2, 'a second Group exists');
  assert.equal(store.apply({ type: 'object/move', id: 'id2', objectId: g2.id, toGroupId: gid, toIndex: 0 }), null, 'a Group never nests');
  assert.equal(store.apply({ type: 'object/move', id: 'id2', objectId: 'fog', toGroupId: gid, toIndex: 0 }), null, 'Fog never joins a Group');
});

test('object/move is a no-op on a missing object, a non-Group target, or an unchanged position', () => {
  const { store, gid, m1, m2, a } = sceneWithGroupAndLoose();
  assert.equal(store.apply({ type: 'object/move', id: 'id2', objectId: 'ghost', toGroupId: gid, toIndex: 0 }), null);
  assert.equal(store.apply({ type: 'object/move', id: 'id2', objectId: a, toGroupId: 'not-a-group', toIndex: 0 }), null);
  // m1 is already child 0 of its Group; moving it there changes nothing.
  assert.equal(store.apply({ type: 'object/move', id: 'id2', objectId: m1, toGroupId: gid, toIndex: 0 }), null);
});

// --- object/move with a set of ids (the multi-select list drag) --------------

test('object/move drags a whole selection into a Group as one contiguous block', () => {
  // Loose stack back→front: [a, b, G]. Drag {a, b} into G at child index 1.
  const { store, a, b, gid } = sceneWithGroupAndLoose();
  const state = store.apply({ type: 'object/move', id: 'id2', objectIds: [b, a], toGroupId: gid, toIndex: 1 });
  const objects = objectsOf(state);
  assert.equal(objects.some((o) => o.id === a || o.id === b), false, 'both left the main stack');
  const g = objects.find((o) => o.id === gid);
  // The block lands at the drop index in the given order: [m1, b, a, m2].
  assert.deepEqual(g.children.map((c) => c.id), ['seed-m1', b, a, 'seed-m2']);
});

test('object/move drags a whole selection out to the main stack, preserving its order', () => {
  // Move both Group members out to the front of the main stack, in list order.
  const { store, m1, m2, gid } = sceneWithGroupAndLoose();
  const state = store.apply({ type: 'object/move', id: 'id2', objectIds: [m1, m2], toGroupId: null, toIndex: 0 });
  const objects = objectsOf(state);
  assert.deepEqual([objects[0].id, objects[1].id], [m1, m2], 'the block spliced in at the drop index in order');
  const g = objects.find((o) => o.id === gid);
  assert.equal(g.children.length, 0, 'the Group emptied');
});

test('object/move with a set refuses the whole batch when any member cannot land', () => {
  const { store, gid, a, b } = sceneWithGroupAndLoose();
  // A second Group can't nest — a batch naming it into another Group is refused whole.
  store.apply({ type: 'object/group', id: 'id2', objectIds: [a, b] });
  const g2 = objectsOf(store.getState()).find((o) => o.type === 'group' && o.id !== gid);
  const before = objectsOf(store.getState());
  assert.equal(
    store.apply({ type: 'object/move', id: 'id2', objectIds: [g2.id], toGroupId: gid, toIndex: 0 }),
    null,
    'a Group in the batch refuses the move into a Group',
  );
  // Fog can never enter a Group, even alongside movable ids.
  const m1 = objectsOf(store.getState()).find((o) => o.id === gid).children[0].id;
  assert.equal(
    store.apply({ type: 'object/move', id: 'id2', objectIds: [m1, 'fog'], toGroupId: gid, toIndex: 0 }),
    null,
    'Fog in the batch refuses the move into a Group',
  );
  assert.deepEqual(objectsOf(store.getState()), before, 'nothing changed');
});

test('object/move with a set is a no-op when the block already sits at the drop', () => {
  const { store, gid, m1, m2 } = sceneWithGroupAndLoose();
  // m1, m2 are already the Group's children 0,1 in that order; moving them there changes nothing.
  assert.equal(store.apply({ type: 'object/move', id: 'id2', objectIds: [m1, m2], toGroupId: gid, toIndex: 0 }), null);
});

test('object/move with a set ignores unknown ids but still moves the rest', () => {
  const { store, a, gid } = sceneWithGroupAndLoose();
  const state = store.apply({ type: 'object/move', id: 'id2', objectIds: ['ghost', a], toGroupId: gid, toIndex: 0 });
  assert.ok(state, 'the move applied for the real id');
  const g = objectsOf(state).find((o) => o.id === gid);
  assert.equal(g.children[0].id, a, 'the known id landed; the ghost was dropped');
});

test('object/move with a set keeps the block’s relative z-order when it lands', () => {
  // Loose stack back→front: [a, b, G]. a sits below b (b nearer the front).
  // Move {a, b} — passed in stack order [a, b] — to the very back (toIndex 0).
  // Their relative order must survive: a still below b.
  const { store, a, b } = sceneWithGroupAndLoose();
  const state = store.apply({ type: 'object/move', id: 'id2', objectIds: [a, b], toGroupId: null, toIndex: 0 });
  const ids = objectsOf(state).map((o) => o.id);
  assert.ok(ids.indexOf(a) < ids.indexOf(b), 'a stayed below b in the stack');
  assert.equal(ids.indexOf(a), 0, 'the block landed at the back');
  assert.equal(ids.indexOf(b), 1);
});

test('object/set-visible flips a grouped member’s own flag (child-row buttons)', () => {
  const store = storeWithBackground();
  const added = store.apply({
    type: 'object/add',
    id: 'id2',
    object: { type: 'group', children: [{ id: 'c1', type: 'light', x: 1, y: 1 }] },
  });
  const gid = objectsOf(added)[0].id;
  const cid = objectsOf(added)[0].children[0].id;
  const state = store.apply({ type: 'object/set-visible', id: 'id2', objectId: cid, visible: false });
  const g = objectsOf(state)[0];
  assert.equal(g.id, gid);
  assert.equal(g.children[0].visible, false, 'the member’s own visible flipped, the Group untouched');
  assert.equal(g.visible, true);
});

test('object/set-lock and object/set-shared reach a grouped member too', () => {
  const store = storeWithBackground();
  const added = store.apply({
    type: 'object/add',
    id: 'id2',
    object: { type: 'group', children: [{ id: 'c1', type: 'overlay', file: 'o.png', mime: 'image/png', x: 0, y: 0, w: 10, h: 10 }] },
  });
  const cid = objectsOf(added)[0].children[0].id;
  drive(store, [
    { type: 'object/set-lock', id: 'id2', objectId: cid, locked: true },
    { type: 'object/set-shared', id: 'id2', objectId: cid, shared: true },
  ]);
  const child = objectsOf(store.getState())[0].children[0];
  assert.equal(child.locked, true);
  assert.equal(child.shared, true);
});

test('object/rename relabels a grouped member', () => {
  const store = storeWithBackground();
  const added = store.apply({
    type: 'object/add',
    id: 'id2',
    object: { type: 'group', children: [{ id: 'c1', type: 'light', x: 1, y: 1 }] },
  });
  const cid = objectsOf(added)[0].children[0].id;
  const state = store.apply({ type: 'object/rename', id: 'id2', objectId: cid, name: 'Brazier' });
  assert.equal(objectsOf(state)[0].children[0].name, 'Brazier');
});

test('object/update edits a grouped member’s geometry', () => {
  const store = storeWithBackground();
  const added = store.apply({
    type: 'object/add',
    id: 'id2',
    object: { type: 'group', children: [{ id: 'c1', type: 'light', x: 1, y: 1 }] },
  });
  const cid = objectsOf(added)[0].children[0].id;
  const state = store.apply({ type: 'object/update', id: 'id2', objectId: cid, patch: { x: 40, y: 60 } });
  const child = objectsOf(state)[0].children[0];
  assert.deepEqual([child.x, child.y], [40, 60]);
});

test('object/remove drops a grouped member, leaving the Group and its siblings', () => {
  const store = storeWithBackground();
  const added = store.apply({
    type: 'object/add',
    id: 'id2',
    object: {
      type: 'group',
      children: [
        { id: 'c1', type: 'light', x: 1, y: 1 },
        { id: 'c2', type: 'light', x: 2, y: 2 },
      ],
    },
  });
  const cid = objectsOf(added)[0].children[0].id;
  const state = store.apply({ type: 'object/remove', id: 'id2', objectId: cid });
  const g = objectsOf(state)[0];
  assert.equal(g.type, 'group');
  assert.equal(g.children.length, 1, 'only the removed member is gone');
});

test('object/remove drops a Group and every member with it (one slot)', () => {
  const store = storeWithBackground();
  const added = store.apply({
    type: 'object/add',
    id: 'id2',
    object: { type: 'group', children: [{ id: 'c1', type: 'light', x: 1, y: 1 }] },
  });
  const gid = objectsOf(added)[0].id;
  const state = store.apply({ type: 'object/remove', id: 'id2', objectId: gid });
  assert.deepEqual(objectsOf(state), [], 'the Group and its children are gone');
});

test('object/rename sets the DM’s label; empty clears it; a no-op returns null', () => {
  const store = storeWithBackground();
  const id = objectsOf(addDrawing(store, 'id2'))[0].id;

  const named = store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: '  North wall  ' });
  assert.equal(objectsOf(named)[0].name, 'North wall', 'trimmed through the gate');

  // Re-sending the same name changes nothing.
  assert.equal(store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: 'North wall' }), null);
  // A non-string name never lands.
  assert.equal(store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: 42 }), null);
  // An unknown id (or the Fog marker) is ignored.
  assert.equal(store.apply({ type: 'object/rename', id: 'id2', objectId: 'nope', name: 'x' }), null);
  assert.equal(store.apply({ type: 'object/rename', id: 'id2', objectId: 'fog', name: 'x' }), null);

  const cleared = store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: '' });
  assert.equal(objectsOf(cleared)[0].name, '', 'an empty name restores the derived default');
});

test('updating opacity persists for Texts and overlays, clamped to 0..1', () => {
  const store = storeWithBackground();
  const tId = objectsOf(addText(store, 'id2'))[0].id;
  const faded = store.apply({ type: 'object/update', id: 'id2', objectId: tId, patch: { opacity: 0.4 } });
  assert.equal(objectsOf(faded)[0].opacity, 0.4);
  const clamped = store.apply({ type: 'object/update', id: 'id2', objectId: tId, patch: { opacity: 7 } });
  assert.equal(objectsOf(clamped)[0].opacity, 1);

  const ovId = objectsOf(addOverlay(store, 'id2')).find((o) => o.type === 'overlay').id;
  const ovFaded = store.apply({ type: 'object/update', id: 'id2', objectId: ovId, patch: { opacity: 0.25 } });
  assert.equal(ovFaded.campaigns[0].scenes[0].objects.find((o) => o.id === ovId).opacity, 0.25);
});

test('updating an overlay moves/scales it and normalizes; a no-op returns null', () => {
  const store = storeWithBackground();
  const added = addOverlay(store, 'id2');
  const id = objectsOf(added)[0].id;

  const moved = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { x: 10, y: 20, w: 800 } });
  const ov = objectsOf(moved)[0];
  assert.deepEqual([ov.x, ov.y, ov.w], [10, 20, 800]);
  assert.equal(ov.h, 200, 'a field left out of the patch is unchanged');

  // Re-sending the same geometry changes nothing.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { x: 10, y: 20 } }), null);
  // An unknown object id is ignored.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: 'nope', patch: { x: 1 } }), null);
});

test('updating a measurement moves its points and flips its highlight', () => {
  const store = storeWithBackground();
  const added = addMeasurement(store, 'id2');
  const id = objectsOf(added)[0].id;

  const moved = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { origin: { x: 100, y: 50 }, end: { x: 400, y: 50 }, highlight: true },
  });
  const m = objectsOf(moved)[0];
  assert.deepEqual([m.origin, m.end], [{ x: 100, y: 50 }, { x: 400, y: 50 }]);
  assert.equal(m.highlight, true);
  // A junk point is dropped from the patch rather than corrupting the shape.
  assert.equal(
    store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { origin: { x: NaN, y: 1 } } }),
    null,
  );
  // A patch may not collapse the shape to zero size (an invisible, unpickable
  // Object) — the same gate object/add applies to a zero-size draw.
  assert.equal(
    store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { end: { x: 100, y: 50 } } }),
    null,
    'end == origin is rejected',
  );
});

test('updating rotation persists for overlays and measurements, normalized (ticket 03)', () => {
  const store = storeWithBackground();
  const ovId = objectsOf(addOverlay(store, 'id2'))[0].id;
  const spun = store.apply({ type: 'object/update', id: 'id2', objectId: ovId, patch: { rotation: 450 } });
  assert.equal(objectsOf(spun).find((o) => o.id === ovId).rotation, 90, 'wrapped mod 360');

  const mId = objectsOf(addMeasurement(store, 'id2', { shape: 'square' })).at(-1).id;
  const mSpun = store.apply({ type: 'object/update', id: 'id2', objectId: mId, patch: { rotation: -45 } });
  assert.equal(objectsOf(mSpun).find((o) => o.id === mId).rotation, 315);

  // Junk rotation is dropped from the patch; alone it changes nothing.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: ovId, patch: { rotation: 'x' } }), null);
});

test('toggling Object visibility flips it; re-toggling to the same value is a no-op', () => {
  const store = storeWithBackground();
  const added = addOverlay(store, 'id2');
  const id = objectsOf(added)[0].id;

  const hidden = store.apply({ type: 'object/set-visible', id: 'id2', objectId: id, visible: false });
  assert.equal(objectsOf(hidden)[0].visible, false);
  assert.equal(store.apply({ type: 'object/set-visible', id: 'id2', objectId: id, visible: false }), null);
  assert.equal(store.apply({ type: 'object/set-visible', id: 'id2', objectId: id }), null); // non-boolean
});

test('sharing an Object flips the axis; the Fog marker has no axes to flip', () => {
  const store = storeWithBackground();
  const added = addMeasurement(store, 'id2');
  const id = objectsOf(added)[0].id;

  const shared = store.apply({ type: 'object/set-shared', id: 'id2', objectId: id, shared: true });
  assert.equal(objectsOf(shared)[0].shared, true);
  assert.equal(store.apply({ type: 'object/set-shared', id: 'id2', objectId: id, shared: true }), null); // no-op
  assert.equal(store.apply({ type: 'object/set-shared', id: 'id2', objectId: 'fog', shared: true }), null);
  assert.equal(store.apply({ type: 'object/set-visible', id: 'id2', objectId: 'fog', visible: false }), null);
  assert.equal(store.apply({ type: 'object/set-lock', id: 'id2', objectId: 'fog', locked: true }), null);
});

test('locking an Object persists the flag; re-locking to the same value is a no-op', () => {
  const store = storeWithBackground();
  const added = addOverlay(store, 'id2');
  const id = objectsOf(added)[0].id;
  assert.equal(objectsOf(added)[0].locked, false, 'defaults unlocked');

  const locked = store.apply({ type: 'object/set-lock', id: 'id2', objectId: id, locked: true });
  assert.equal(objectsOf(locked)[0].locked, true);
  // A move still applies while locked (the flag only gates the UI), and it keeps the lock.
  const moved = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { x: 5 } });
  assert.equal(objectsOf(moved)[0].locked, true, 'lock survives an update');

  assert.equal(store.apply({ type: 'object/set-lock', id: 'id2', objectId: id, locked: true }), null); // no-op
  assert.equal(store.apply({ type: 'object/set-lock', id: 'id2', objectId: id }), null); // non-boolean
  assert.equal(store.apply({ type: 'object/set-lock', id: 'id2', objectId: 'nope', locked: true }), null); // unknown
});

test('locking the Camera persists per Scene; re-locking to the same value is a no-op', () => {
  const store = storeWithBackground();
  assert.equal(store.getState().campaigns[0].scenes[0].cameraLocked, false, 'defaults unlocked');

  const locked = store.apply({ type: 'scene/set-camera-lock', id: 'id2', locked: true });
  assert.equal(locked.campaigns[0].scenes[0].cameraLocked, true);

  assert.equal(store.apply({ type: 'scene/set-camera-lock', id: 'id2', locked: true }), null); // no-op
  assert.equal(store.apply({ type: 'scene/set-camera-lock', id: 'id2' }), null); // non-boolean
  assert.equal(store.apply({ type: 'scene/set-camera-lock', id: 'ghost', locked: true }), null); // unknown scene
});

test('reordering Objects changes z-order (array order)', () => {
  const store = storeWithBackground();
  addOverlay(store, 'id2', { w: 100, h: 100 }, 'a.png');
  addOverlay(store, 'id2', { w: 100, h: 100 }, 'b.png');
  const before = store.getState().campaigns[0].scenes[0].objects;
  assert.deepEqual(before.map((o) => o.file ?? o.type), ['a.png', 'b.png', 'fog']);

  const state = store.apply({ type: 'object/reorder', id: 'id2', objectId: before[0].id, toIndex: 1 });
  assert.deepEqual(
    state.campaigns[0].scenes[0].objects.map((o) => o.file ?? o.type),
    ['b.png', 'a.png', 'fog'],
  );
  // A no-op move is ignored.
  const same = store.getState().campaigns[0].scenes[0].objects;
  assert.equal(store.apply({ type: 'object/reorder', id: 'id2', objectId: same[0].id, toIndex: 0 }), null);
});

test('the Fog marker re-orders like any row, so Objects can sit above fog (ADR-0008)', () => {
  const store = storeWithBackground();
  addOverlay(store, 'id2', { w: 100, h: 100 }, 'a.png');
  // Drag Fog below the overlay: the overlay now floats above fog on the Viewer.
  const state = store.apply({ type: 'object/reorder', id: 'id2', objectId: 'fog', toIndex: 0 });
  assert.deepEqual(
    state.campaigns[0].scenes[0].objects.map((o) => o.file ?? o.type),
    ['fog', 'a.png'],
  );
});

test('removing an Object drops it from the Scene; the Fog marker never leaves', () => {
  const store = storeWithBackground();
  addOverlay(store, 'id2', { w: 100, h: 100 }, 'a.png');
  const two = addOverlay(store, 'id2', { w: 100, h: 100 }, 'b.png');
  const [a, b] = objectsOf(two);

  const state = store.apply({ type: 'object/remove', id: 'id2', objectId: a.id });
  assert.deepEqual(objectsOf(state).map((o) => o.id), [b.id]);
  assert.equal(store.apply({ type: 'object/remove', id: 'id2', objectId: 'ghost' }), null);
  assert.equal(store.apply({ type: 'object/remove', id: 'id2', objectId: 'fog' }), null);
});

test('duplicating a scene carries its Object stack to the copy', () => {
  const store = storeWithBackground();
  addOverlay(store, 'id2', { w: 100, h: 100 }, 'a.png');
  addMeasurement(store, 'id2');
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  const copy = state.campaigns[0].scenes[1];
  assert.deepEqual(copy.objects.map((o) => o.file ?? o.type), ['a.png', 'fog', 'measurement']);
});

test('a legacy library with overlays[] migrates on load and keeps working', () => {
  // A pre-Objects save: overlays[], no objects[] — what an old library.json holds.
  const legacy = {
    campaigns: [
      {
        id: 'c1',
        name: 'Old',
        scenes: [
          {
            id: 's1',
            name: 'Cave',
            background: { file: 'bg.png', w: 1600, h: 1000, mime: 'image/png' },
            camera: null,
            cameraLocked: false,
            grid: undefined,
            overlays: [
              { id: 'a', file: 'a.png', mime: 'image/png', x: 0, y: 0, w: 100, h: 100, visible: true },
              { id: 'b', file: 'b.png', mime: 'image/png', x: 5, y: 5, w: 50, h: 50, visible: false, locked: true },
            ],
            fog: { file: null, w: 400, h: 250, rev: 0 },
          },
        ],
      },
    ],
    presentedSceneId: 's1',
    customColors: [],
    rev: 9,
  };
  const store = new Store(legacy, { newId: () => 'id-x' });
  const scene = store.getState().campaigns[0].scenes[0];
  assert.equal('overlays' in scene, false, 'the old array is gone');
  assert.deepEqual(scene.objects.map((o) => o.id), ['a', 'b', 'fog']);
  assert.equal(scene.objects[0].shared, true, 'existing overlays stay on the players’ screen');
  assert.equal(scene.objects[1].visible, false, 'play state survives');
  assert.equal(scene.objects[1].locked, true);
  // And the generalised messages act on the migrated stack.
  const state = store.apply({ type: 'object/set-visible', id: 's1', objectId: 'b', visible: true });
  assert.equal(state.campaigns[0].scenes[0].objects[1].visible, true);
});

test('a stored measurement reads its size through the Grid scale (size-in-feet)', () => {
  const store = storeWithBackground();
  // The default Grid is 70 px per 5 ft cell; a 350 px ruler is 25 ft.
  const state = addMeasurement(store, 'id2', { origin: { x: 0, y: 0 }, end: { x: 350, y: 0 } });
  const scene = state.campaigns[0].scenes[0];
  const m = scene.objects.find((o) => o.type === 'measurement');
  assert.equal(measurementFeet(scene.grid, m), 25);
});

// --- Presenting -------------------------------------------------------------

test('presenting an existing scene sets it as the Presented Scene', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
  ]);
  const state = store.apply({ type: 'present', sceneId: 'id2' });
  assert.equal(state.presentedSceneId, 'id2');
});

test('presenting a scene that does not exist is ignored', () => {
  const store = seededStore();
  drive(store, [{ type: 'campaign/create', name: 'A' }]);
  assert.equal(store.apply({ type: 'present', sceneId: 'ghost' }), null);
});

test('presenting null clears the Viewer', () => {
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
    { type: 'present', sceneId: 'id2' },
  ]);
  const state = store.apply({ type: 'present', sceneId: null });
  assert.equal(state.presentedSceneId, null);
});

test('the present reducer is synchronous and pure — it never generates tiles', () => {
  // The present/startup gate (ADR-0017, issue #88) lives in the request/socket
  // HANDLER, never here: Tile generation is async, so the reducer must stay
  // synchronous and side-effect-free. Presenting a legacy (tileless) background
  // only flips presentedSceneId — it must not turn async and must not attach a
  // Pyramid. The handler ensures the Pyramid BEFORE this reducer applies.
  const store = seededStore();
  drive(store, [
    { type: 'campaign/create', name: 'A' }, // id1
    { type: 'scene/create', campaignId: 'id1', name: 'Cave' }, // id2
    {
      type: 'scene/set-background',
      id: 'id2',
      background: { file: 'bg-legacy.png', w: 1600, h: 1000, mime: 'image/png' },
    },
  ]);
  const legacyBefore = store.getState().campaigns[0].scenes[0].background;
  assert.equal(legacyBefore.tiles, undefined, 'seeded background is legacy (tileless)');

  const result = store.apply({ type: 'present', sceneId: 'id2' });
  // Synchronous: apply returns the next state object directly, not a thenable.
  assert.equal(typeof result?.then, 'undefined', 'apply returns a plain state, not a Promise');
  assert.equal(result.presentedSceneId, 'id2', 'the reducer flipped the Presented Scene');
  const legacyAfter = store.getState().campaigns[0].scenes[0].background;
  assert.equal(legacyAfter.tiles, undefined, 'the reducer attached no Pyramid — generation is the handler\'s job');
  assert.equal(legacyAfter.file, 'bg-legacy.png', 'the background is otherwise untouched');
});

test('every applied change bumps rev; ignored ones do not', () => {
  const store = seededStore();
  const created = store.apply({ type: 'campaign/create', name: 'A' });
  assert.equal(created.rev, 1);
  assert.equal(store.apply({ type: 'campaign/rename', id: 'ghost', name: 'X' }), null);
  const renamed = store.apply({ type: 'campaign/rename', id: 'id1', name: 'B' });
  assert.equal(renamed.rev, 2, 'rev only advances on effective changes');
});

test('unknown and malformed messages are ignored', () => {
  const store = seededStore();
  assert.equal(store.apply({ type: 'nonsense' }), null);
  assert.equal(store.apply(null), null);
  assert.equal(store.apply('not an object'), null);
});

// --- Persistence: JSON round-trip + restart restore -------------------------

test('the library round-trips through disk unchanged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-lib-'));
  try {
    const store = seededStore();
    const state = drive(store, [
      { type: 'campaign/create', name: 'Ashfall Reach' }, // id1
      { type: 'scene/create', campaignId: 'id1', name: 'Emberforge' }, // id2
      { type: 'scene/create', campaignId: 'id1', name: 'Cinder Bridge' }, // id3
      { type: 'scene/set-background', id: 'id2', background: { file: 'bg-1.png', w: 1600, h: 1000, mime: 'image/png' } },
      { type: 'present', sceneId: 'id2' },
    ]);

    const persistence = createPersistence(dir);
    await persistence.save(state);

    const restored = await persistence.load();
    assert.deepEqual(restored, state, 'what we saved is exactly what we load back');
    // The background descriptor (and its Scene Space) survives the round-trip.
    assert.deepEqual(restored.campaigns[0].scenes[0].background, {
      file: 'bg-1.png',
      w: 1600,
      h: 1000,
      mime: 'image/png',
    });
    // And the file is real, human-readable JSON on disk (ADR-0001).
    const onDisk = JSON.parse(await readFile(persistence.file, 'utf8'));
    assert.equal(onDisk.presentedSceneId, 'id2');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- Asset store (Scene image files on disk) --------------------------------

test('an asset saved for a scene lands in that scene\'s folder and reads back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-asset-'));
  try {
    const assets = createAssetStore(dir);
    await assets.save('c1', 's1', 'bg-abc.png', Buffer.from('PNGDATA'));
    const path = await assets.resolve('c1', 's1', 'bg-abc.png');
    assert.equal(await readFile(path, 'utf8'), 'PNGDATA');
    assert.ok(path.includes(join('campaigns', 'c1', 'scenes', 's1')), 'nested under campaign/scene');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolve refuses paths that escape the scene folder but allows a nested one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-asset-'));
  try {
    const assets = createAssetStore(dir);
    // Escapes are refused: absolute, `..` traversal, and empty segments.
    assert.equal(await assets.resolve('c1', 's1', '/etc/passwd'), null, 'absolute');
    assert.equal(await assets.resolve('c1', 's1', '../../secret.json'), null, 'traversal');
    assert.equal(await assets.resolve('c1', 's1', 'tiles//0_0.webp'), null, 'empty segment');
    assert.equal(await assets.resolve('c1', 's1', ''), null, 'empty path');
    // A nested Tile path (ADR-0017) that exists on disk resolves, since the
    // resolver now serves multi-segment sub-paths — not just single filenames.
    const folder = assets.sceneDir('c1', 's1');
    await mkdir(join(folder, 'tiles', 'b', '0'), { recursive: true });
    await writeFile(join(folder, 'tiles', 'b', '0', '0_0.webp'), Buffer.from('T'));
    const nested = await assets.resolve('c1', 's1', 'tiles/b/0/0_0.webp');
    assert.ok(nested?.endsWith(join('tiles', 'b', '0', '0_0.webp')), 'nested path resolves');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('copyScene duplicates a scene\'s asset folder for the new scene id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-asset-'));
  try {
    const assets = createAssetStore(dir);
    await assets.save('c1', 's1', 'bg.png', Buffer.from('MAP'));
    await assets.copyScene('c1', 's1', 's2');
    assert.equal(await readFile(await assets.resolve('c1', 's2', 'bg.png'), 'utf8'), 'MAP');
    // Copying a scene with no assets is a no-op, not an error.
    await assets.copyScene('c1', 'has-nothing', 's3');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('remove deletes one asset and is idempotent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-asset-'));
  try {
    const assets = createAssetStore(dir);
    await assets.save('c1', 's1', 'old.png', Buffer.from('OLD'));
    await assets.remove('c1', 's1', 'old.png');
    // After removal the path no longer resolves (realpath of a missing file
    // returns null), which is the resolver's own not-found signal.
    assert.equal(await assets.resolve('c1', 's1', 'old.png'), null);
    await assets.remove('c1', 's1', 'old.png'); // removing again is fine
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a fresh data directory loads an empty library', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-lib-'));
  try {
    const restored = await createPersistence(dir).load();
    assert.deepEqual(restored, emptyLibrary());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('restarting from a saved file resumes exactly (survives a restart)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-lib-'));
  try {
    // Session one: build a library and autosave it.
    const persistence = createPersistence(dir);
    const state = drive(seededStore(), [
      { type: 'campaign/create', name: 'One-Shots' }, // id1
      { type: 'scene/create', campaignId: 'id1', name: 'Tavern Brawl' }, // id2
    ]);
    await persistence.save(state);

    // Session two: a brand-new server process reloads and keeps mutating.
    const reloaded = await createPersistence(dir).load();
    const store = new Store(reloaded, { newId: () => 'id3' });
    const next = store.apply({ type: 'scene/create', campaignId: 'id1', name: 'Back Alley' });

    assert.deepEqual(next.campaigns[0].scenes.map((s) => s.name), ['Tavern Brawl', 'Back Alley']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- Custom colour palette (app-wide, persisted) ---------------------------

test('a fresh library starts with an empty custom-colour palette', () => {
  assert.deepEqual(emptyLibrary().customColors, []);
});

test('palette/add appends a valid hex, deduped and lower-cased', () => {
  const store = seededStore();
  const state = drive(store, [
    { type: 'palette/add', color: '#FF8800' },
    { type: 'palette/add', color: '#ff8800' }, // dup (case-insensitive) — ignored
    { type: 'palette/add', color: '#00aaff' },
  ]);
  assert.deepEqual(state.customColors, ['#ff8800', '#00aaff']);
});

test('palette/add rejects junk that is not a 6-digit hex', () => {
  const store = seededStore();
  for (const color of ['red', '#fff', '#12345g', 42, null]) {
    assert.equal(store.apply({ type: 'palette/add', color }), null);
  }
});

test('palette/update replaces one colour in place; a no-op is ignored', () => {
  const store = seededStore();
  drive(store, [
    { type: 'palette/add', color: '#111111' },
    { type: 'palette/add', color: '#222222' },
  ]);
  const state = store.apply({ type: 'palette/update', index: 1, color: '#33AA33' });
  assert.deepEqual(state.customColors, ['#111111', '#33aa33']);
  assert.equal(store.apply({ type: 'palette/update', index: 1, color: '#33aa33' }), null);
  assert.equal(store.apply({ type: 'palette/update', index: 5, color: '#444444' }), null);
});

test('palette/remove drops the colour at an index; a bad index is ignored', () => {
  const store = seededStore();
  drive(store, [
    { type: 'palette/add', color: '#111111' },
    { type: 'palette/add', color: '#222222' },
    { type: 'palette/add', color: '#333333' },
  ]);
  const state = store.apply({ type: 'palette/remove', index: 0 });
  assert.deepEqual(state.customColors, ['#222222', '#333333']);
  assert.equal(store.apply({ type: 'palette/remove', index: 9 }), null);
});

// --- Lights & lighting (ADR-0009) --------------------------------------------

function addLight(store, sceneId, l = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'light', x: 400, y: 300, ...l },
  });
}

test('a fresh scene carries the fully-lit Ambient Light default', () => {
  const store = storeWithOneScene();
  assert.deepEqual(store.getState().campaigns[0].scenes[0].lighting, { level: 1, color: '#ffffff' });
});

test('a pre-lighting scene lazily migrates to the fully-lit default on load', () => {
  const store = seededStore({
    campaigns: [{ id: 'c1', name: 'A', scenes: [{ id: 's1', name: 'Old', overlays: [] }] }],
    presentedSceneId: null,
    rev: 0,
  });
  assert.deepEqual(store.getState().campaigns[0].scenes[0].lighting, { level: 1, color: '#ffffff' });
});

test('scene/set-lighting merges a patch through the gate; a no-op returns null', () => {
  const store = storeWithOneScene();
  const night = store.apply({ type: 'scene/set-lighting', id: 'id2', lighting: { level: 0.25, color: '#33445F' } });
  assert.deepEqual(night.campaigns[0].scenes[0].lighting, { level: 0.25, color: '#33445f' });

  // A partial patch keeps the other knob.
  const darker = store.apply({ type: 'scene/set-lighting', id: 'id2', lighting: { level: 0 } });
  assert.deepEqual(darker.campaigns[0].scenes[0].lighting, { level: 0, color: '#33445f' });

  // Junk values fall back through the gate — colour reverts to white, an
  // out-of-range level clamps; re-sending the current value changes nothing.
  const gated = store.apply({ type: 'scene/set-lighting', id: 'id2', lighting: { level: 9, color: 'night' } });
  assert.deepEqual(gated.campaigns[0].scenes[0].lighting, { level: 1, color: '#ffffff' });
  assert.equal(store.apply({ type: 'scene/set-lighting', id: 'id2', lighting: { level: 1 } }), null);
  assert.equal(store.apply({ type: 'scene/set-lighting', id: 'id2', lighting: 'dark' }), null);
  assert.equal(store.apply({ type: 'scene/set-lighting', id: 'nope', lighting: { level: 0 } }), null);
});

test('scene/set-lighting persists through duplicate', () => {
  const store = storeWithOneScene();
  store.apply({ type: 'scene/set-lighting', id: 'id2', lighting: { level: 0.5, color: '#202040' } });
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  assert.deepEqual(state.campaigns[0].scenes[1].lighting, { level: 0.5, color: '#202040' });
});

// --- Player Vision (ADR-0013) ------------------------------------------------

test('a fresh scene defaults Player Vision off', () => {
  const store = storeWithOneScene();
  assert.equal(store.getState().campaigns[0].scenes[0].playerVision, false);
});

test('a pre-Tokens scene lazily migrates Player Vision to off (unchanged behaviour)', () => {
  const store = seededStore({
    campaigns: [{ id: 'c1', name: 'A', scenes: [{ id: 's1', name: 'Old', overlays: [] }] }],
    presentedSceneId: null,
    rev: 0,
  });
  assert.equal(store.getState().campaigns[0].scenes[0].playerVision, false);
});

test('scene/set-player-vision flips the flag; a no-op or junk returns null', () => {
  const store = storeWithOneScene();
  const on = store.apply({ type: 'scene/set-player-vision', id: 'id2', playerVision: true });
  assert.equal(on.campaigns[0].scenes[0].playerVision, true);
  // Re-sending the current value changes nothing.
  assert.equal(store.apply({ type: 'scene/set-player-vision', id: 'id2', playerVision: true }), null);
  const off = store.apply({ type: 'scene/set-player-vision', id: 'id2', playerVision: false });
  assert.equal(off.campaigns[0].scenes[0].playerVision, false);
  // A non-boolean or an unknown scene is a no-op.
  assert.equal(store.apply({ type: 'scene/set-player-vision', id: 'id2', playerVision: 'yes' }), null);
  assert.equal(store.apply({ type: 'scene/set-player-vision', id: 'nope', playerVision: true }), null);
});

test('Player Vision persists through duplicate', () => {
  const store = storeWithOneScene();
  store.apply({ type: 'scene/set-player-vision', id: 'id2', playerVision: true });
  const state = store.apply({ type: 'scene/duplicate', id: 'id2' });
  assert.equal(state.campaigns[0].scenes[1].playerVision, true);
});

test('a placed Light persists as an Object, born Lit and Shared (ADR-0009)', () => {
  const store = storeWithBackground();
  const state = addLight(store, 'id2', { color: '#FFAA33', radius: 30 });
  const light = objectsOf(state)[0];
  assert.equal(light.type, 'light');
  assert.equal(light.lit, true);
  assert.equal(light.shared, true, 'the one type that reverses the compose-privately default');
  assert.equal(light.visible, true);
  assert.deepEqual([light.x, light.y], [400, 300]);
  assert.equal(light.color, '#ffaa33');
  assert.equal(light.radius, 30);
  assert.equal(light.falloff, 0.5);
  assert.equal(light.intensity, 1);
  assert.equal(light.animation, 'none');
  assert.equal(light.flicker, false);
  // The message can still opt a Light out of Shared.
  const dmOnly = objectsOf(addLight(store, 'id2', { shared: false }))[1];
  assert.equal(dmOnly.shared, false);
});

test('a Light needs Scene Space and a real point', () => {
  const noBackground = storeWithOneScene();
  assert.equal(addLight(noBackground, 'id2'), null);
  const store = storeWithBackground();
  assert.equal(addLight(store, 'id2', { x: 'here' }), null);
});

test('object/update retunes a Light through the gate; a no-op returns null', () => {
  const store = storeWithBackground();
  const id = objectsOf(addLight(store, 'id2'))[0].id;

  const tuned = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { x: 10, intensity: 0.6, radius: 40, falloff: 0.2, lit: false, flicker: true, animation: 'pulse', speed: 0.8, color: '#FF0000' },
  });
  const light = objectsOf(tuned)[0];
  assert.deepEqual(
    [light.x, light.y, light.intensity, light.radius, light.falloff, light.lit, light.flicker, light.animation, light.speed, light.color],
    [10, 300, 0.6, 40, 0.2, false, true, 'pulse', 0.8, '#ff0000'],
  );

  // Junk falls back through the gate rather than landing.
  const gated = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { animation: 'strobe', radius: 0 } });
  assert.equal(objectsOf(gated)[0].animation, 'none');
  assert.equal(objectsOf(gated)[0].radius, 1, 'radius clamps to the 1 ft minimum');
  // Re-sending the same values changes nothing.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { intensity: 0.6 } }), null);
});

test('the common axes and list plumbing treat a Light like any Object', () => {
  const store = storeWithBackground();
  const id = objectsOf(addLight(store, 'id2'))[0].id;
  const hidden = store.apply({ type: 'object/set-visible', id: 'id2', objectId: id, visible: false });
  assert.equal(objectsOf(hidden)[0].visible, false);
  const named = store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: 'Brazier' });
  assert.equal(objectsOf(named)[0].name, 'Brazier');
  const removed = store.apply({ type: 'object/remove', id: 'id2', objectId: id });
  assert.equal(objectsOf(removed).length, 0);
});

test('litBy opts a Text or Drawing into scene lighting; default is exempt', () => {
  const store = storeWithBackground();
  const tId = objectsOf(addText(store, 'id2'))[0].id;
  assert.equal(objectsOf(store.getState())[0].litBy, false, 'signage by default');
  const lit = store.apply({ type: 'object/update', id: 'id2', objectId: tId, patch: { litBy: true } });
  assert.equal(objectsOf(lit)[0].litBy, true);
  // A non-boolean never lands.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: tId, patch: { litBy: 'yes' } }), null);
});

// --- Effect Regions (ADR-0019) -----------------------------------------------

function addEffect(store, sceneId, e = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'effect', shape: { type: 'circle', x: 400, y: 300, r: 120 }, ...e },
  });
}

test('a placed Effect persists as an Object, born Shared and visible (ADR-0019)', () => {
  const store = storeWithBackground();
  const state = addEffect(store, 'id2', { color: '#7C4DFF', feather: 0.4 });
  const effect = objectsOf(state)[0];
  assert.equal(effect.type, 'effect');
  assert.equal(effect.shared, true, 'born Shared, like a Light — stagecraft aimed at the players');
  assert.equal(effect.visible, true);
  assert.equal(effect.locked, false);
  assert.equal(effect.kind, 'arcane', 'the flagship kind by default');
  assert.deepEqual(effect.shape, { type: 'circle', x: 400, y: 300, r: 120 });
  assert.equal(effect.color, '#7c4dff');
  assert.equal(effect.feather, 0.4);
  // A freshly placed Effect lands on top of the stack; the DM re-orders it.
  assert.deepEqual(objectsOf(state).length, 1);
  assert.deepEqual(state.campaigns[0].scenes[0].objects.map((o) => o.type), ['fog', 'effect']);
  // The message can still opt an Effect out of Shared.
  const dmOnly = objectsOf(addEffect(store, 'id2', { shared: false }))[1];
  assert.equal(dmOnly.shared, false);
});

test('an Effect needs Scene Space and a non-empty region', () => {
  const noBackground = storeWithOneScene();
  assert.equal(addEffect(noBackground, 'id2'), null, 'no background, no Scene Space');
  const store = storeWithBackground();
  // A zero-radius circle is nothing — refused like a shapeless Wall.
  assert.equal(addEffect(store, 'id2', { shape: { type: 'circle', x: 10, y: 10, r: 0 } }), null);
});

test('object/update moves, resizes and retunes an Effect through the gate; a no-op returns null', () => {
  const store = storeWithBackground();
  const id = objectsOf(addEffect(store, 'id2'))[0].id;

  // A move sends a partial shape patch — the untouched radius survives the merge.
  const moved = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { shape: { x: 500, y: 250 } } });
  assert.deepEqual(objectsOf(moved)[0].shape, { type: 'circle', x: 500, y: 250, r: 120 });

  // A resize sends {r}; the look knobs ride the same message shape.
  const tuned = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { shape: { r: 200 }, feather: 0.6, color: '#00FF88' },
  });
  const e = objectsOf(tuned)[0];
  assert.deepEqual([e.shape.r, e.feather, e.color], [200, 0.6, '#00ff88']);

  // Junk falls back through the gate; a radius of 0 is refused (an empty region).
  const gated = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { color: 'violet', feather: 9 } });
  assert.equal(objectsOf(gated)[0].color, '#7c4dff', 'a junk colour reverts to the default');
  assert.equal(objectsOf(gated)[0].feather, 1, 'feather clamps into 0..1');
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { shape: { r: 0 } } }), null);
  // Re-sending the same values changes nothing.
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { feather: 1 } }), null);
});

test('an Effect is placed with a chosen kind, and object/update switches it (#102)', () => {
  const store = storeWithBackground();
  // A region placed with the embers kind persists it (the tool picks the kind).
  const embers = objectsOf(addEffect(store, 'id2', { kind: 'embers' }))[0];
  assert.equal(embers.kind, 'embers');

  // Switching kind rides the same patch shape as colour/feather; a junk kind
  // falls back through the gate to the flagship, never a shape the renderer
  // can't paint.
  const toMist = store.apply({ type: 'object/update', id: 'id2', objectId: embers.id, patch: { kind: 'mist' } });
  assert.equal(objectsOf(toMist)[0].kind, 'mist', 'the kind switch persists');
  const toGlow = store.apply({ type: 'object/update', id: 'id2', objectId: embers.id, patch: { kind: 'glow' } });
  assert.equal(objectsOf(toGlow)[0].kind, 'glow', 'a static kind persists too');
  const junk = store.apply({ type: 'object/update', id: 'id2', objectId: embers.id, patch: { kind: 'wildfire' } });
  assert.equal(objectsOf(junk)[0].kind, 'arcane', 'an unknown kind reverts to the flagship');
});

test('a polygon Effect persists, gates emptiness, and moves through the update gate (#100)', () => {
  const store = storeWithBackground();
  // A traced polygon lands as its own Object, born Shared like a circle Effect.
  const tri = [{ x: 100, y: 100 }, { x: 300, y: 120 }, { x: 200, y: 320 }];
  const state = addEffect(store, 'id2', { shape: { type: 'polygon', points: tri } });
  const poly = objectsOf(state)[0];
  assert.equal(poly.type, 'effect');
  assert.equal(poly.shared, true);
  assert.equal(poly.shape.type, 'polygon');
  assert.deepEqual(poly.shape.points, tri);

  // A chain below the 3-point floor is nothing — refused like a shapeless Wall.
  assert.equal(addEffect(store, 'id2', { shape: { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }] } }), null);

  // A move replaces the whole point chain (the shape patch merges wholesale).
  const shifted = tri.map((p) => ({ x: p.x + 40, y: p.y - 10 }));
  const moved = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: poly.id,
    patch: { shape: { points: shifted } },
  });
  assert.deepEqual(objectsOf(moved)[0].shape.points, shifted);
});

test('a rect Effect persists, gates emptiness, and resizes/rotates through the update gate (#101)', () => {
  const store = storeWithBackground();
  // A dragged-out rect lands as its own Object, born Shared like a circle Effect.
  const state = addEffect(store, 'id2', { shape: { type: 'rect', x: 100, y: 80, w: 240, h: 160, rotation: 30 } });
  const rect = objectsOf(state)[0];
  assert.equal(rect.type, 'effect');
  assert.equal(rect.shared, true);
  assert.deepEqual(rect.shape, { type: 'rect', x: 100, y: 80, w: 240, h: 160, rotation: 30 });

  // A zero-thickness rect is nothing — refused like a lineless polygon.
  assert.equal(addEffect(store, 'id2', { shape: { type: 'rect', x: 0, y: 0, w: 200, h: 0, rotation: 0 } }), null);

  // A resize sends a partial {w,h} shape patch; the untouched x/y/rotation survive.
  const resized = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: rect.id,
    patch: { shape: { w: 300, h: 120 } },
  });
  assert.deepEqual(objectsOf(resized)[0].shape, { type: 'rect', x: 100, y: 80, w: 300, h: 120, rotation: 30 });

  // A rotate sends just {rotation}; it merges and wraps into [0, 360).
  const spun = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: rect.id,
    patch: { shape: { rotation: 400 } },
  });
  assert.equal(objectsOf(spun)[0].shape.rotation, 40, 'a 400° spin wraps to 40°');

  // A move sends {x,y}; w/h/rotation ride through untouched.
  const moved = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: rect.id,
    patch: { shape: { x: 150, y: 90 } },
  });
  assert.deepEqual(objectsOf(moved)[0].shape, { type: 'rect', x: 150, y: 90, w: 300, h: 120, rotation: 40 });

  // A patch that collapses the rect to a zero side is refused (an empty region).
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: rect.id, patch: { shape: { w: 0 } } }), null);
});

test('the common axes and list plumbing treat an Effect like any Object', () => {
  const store = storeWithBackground();
  const id = objectsOf(addEffect(store, 'id2'))[0].id;
  const dmOnly = store.apply({ type: 'object/set-shared', id: 'id2', objectId: id, shared: false });
  assert.equal(objectsOf(dmOnly)[0].shared, false, 'an Effect carries the Shared axis');
  const named = store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: 'Faerie mist' });
  assert.equal(objectsOf(named)[0].name, 'Faerie mist');
  const removed = store.apply({ type: 'object/remove', id: 'id2', objectId: id });
  assert.equal(objectsOf(removed).length, 0);
});

// --- Walls (ADR-0010) ---------------------------------------------------------

const WALL_POINTS = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 80 },
];

function addWall(store, sceneId, w = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'wall', points: WALL_POINTS, ...w },
  });
}

test('an added Wall persists as an Object with no shared axis at all', () => {
  const store = storeWithBackground();
  const state = addWall(store, 'id2', { shared: true }); // a stray shared rides in…
  const wall = objectsOf(state)[0];
  assert.equal(wall.type, 'wall');
  assert.deepEqual(wall.points, WALL_POINTS);
  assert.equal(wall.closed, false);
  assert.equal(wall.visible, true);
  assert.equal(wall.locked, false);
  assert.equal('shared' in wall, false, '…and the normalizer strips it (ADR-0010)');
});

test('a closed loop needs 3 points, an open chain 2; junk points drop first', () => {
  const store = storeWithBackground();
  assert.equal(addWall(store, 'id2', { points: [{ x: 1, y: 1 }] }), null);
  assert.equal(addWall(store, 'id2', { points: WALL_POINTS.slice(0, 2), closed: true }), null);
  assert.equal(addWall(store, 'id2', { points: 'zigzag' }), null);
  assert.equal(
    addWall(store, 'id2', { points: [{ x: 0, y: 0 }, { x: NaN, y: 2 }] }),
    null,
    'a junk point drops and the chain falls below the floor',
  );
  const loop = addWall(store, 'id2', { points: WALL_POINTS, closed: true });
  assert.equal(objectsOf(loop)[0].closed, true);
  // A junk point drops but the chain still stands.
  const trimmed = addWall(store, 'id2', { points: [...WALL_POINTS, { x: 'a', y: 1 }] });
  assert.deepEqual(objectsOf(trimmed)[1].points, WALL_POINTS);
});

test('a Wall needs Scene Space like every Object', () => {
  assert.equal(addWall(storeWithOneScene(), 'id2'), null);
});

test('object/set-shared on a Wall is a no-op — the axis does not exist', () => {
  const store = storeWithBackground();
  const id = objectsOf(addWall(store, 'id2'))[0].id;
  assert.equal(store.apply({ type: 'object/set-shared', id: 'id2', objectId: id, shared: true }), null);
  const wall = objectsOf(store.getState())[0];
  assert.equal('shared' in wall, false, 'nothing landed');
});

test('object/update reshapes a Wall through the gate; below-minimum patches are refused', () => {
  const store = storeWithBackground();
  const id = objectsOf(addWall(store, 'id2'))[0].id;

  const moved = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { points: [{ x: 10, y: 10 }, { x: 200, y: 10 }, { x: 200, y: 90 }], closed: true },
  });
  const wall = objectsOf(moved)[0];
  assert.deepEqual(wall.points[0], { x: 10, y: 10 });
  assert.equal(wall.closed, true);

  // A patch may not collapse the chain below its floor (no undo exists).
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { points: [{ x: 1, y: 1 }] } }), null);
  // Junk points drop; if the remainder is below the floor the patch is refused.
  assert.equal(
    store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { points: [{ x: 0, y: 0 }, { x: NaN, y: 5 }] } }),
    null,
  );
  // Re-opening the loop is fine; re-sending the same shape changes nothing.
  const opened = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { closed: false } });
  assert.equal(objectsOf(opened)[0].closed, false);
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { closed: false } }), null);
});

test('the common axes and list plumbing treat a Wall like any Object — minus shared', () => {
  const store = storeWithBackground();
  const id = objectsOf(addWall(store, 'id2'))[0].id;
  const hidden = store.apply({ type: 'object/set-visible', id: 'id2', objectId: id, visible: false });
  assert.equal(objectsOf(hidden)[0].visible, false);
  const locked = store.apply({ type: 'object/set-lock', id: 'id2', objectId: id, locked: true });
  assert.equal(objectsOf(locked)[0].locked, true, 'Locked survives normalization');
  const named = store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: 'North wall' });
  assert.equal(objectsOf(named)[0].name, 'North wall');
  const reordered = store.apply({ type: 'object/reorder', id: 'id2', objectId: id, toIndex: 0 });
  assert.equal(objectsOf(reordered)[0].id, id, 'walls ride the stack like anything else');
  const removed = store.apply({ type: 'object/remove', id: 'id2', objectId: id });
  assert.equal(objectsOf(removed).length, 0);
});

// --- Doors (ADR-0010, ticket 05) ---------------------------------------------

const DOOR_POINTS = [
  { x: 100, y: 0 },
  { x: 100, y: 80 },
];

function addDoor(store, sceneId, d = {}) {
  return store.apply({
    type: 'object/add',
    id: sceneId,
    object: { type: 'door', points: DOOR_POINTS, ...d },
  });
}

test('an added Door persists born Closed, with no shared axis at all', () => {
  const store = storeWithBackground();
  const state = addDoor(store, 'id2', { shared: true, open: 'yes' }); // stray fields ride in…
  const door = objectsOf(state)[0];
  assert.equal(door.type, 'door');
  assert.deepEqual(door.points, DOOR_POINTS);
  assert.equal(door.open, false, '…and a Door is born Closed whatever the junk says');
  assert.equal(door.visible, true);
  assert.equal(door.locked, false);
  assert.equal('shared' in door, false, '…and the normalizer strips shared (ADR-0010)');
});

test('a Door needs exactly two good points: fewer refuse, extras trim, junk drops', () => {
  const store = storeWithBackground();
  assert.equal(addDoor(store, 'id2', { points: [{ x: 1, y: 1 }] }), null);
  assert.equal(addDoor(store, 'id2', { points: 'gap' }), null);
  assert.equal(
    addDoor(store, 'id2', { points: [{ x: 0, y: 0 }, { x: NaN, y: 2 }] }),
    null,
    'a junk point drops and the segment falls below two',
  );
  const trimmed = addDoor(store, 'id2', { points: [...DOOR_POINTS, { x: 500, y: 500 }] });
  assert.deepEqual(objectsOf(trimmed)[0].points, DOOR_POINTS, 'a third point trims away');
});

test('object/update toggles a Door open and repositions it; shapeless patches refuse', () => {
  const store = storeWithBackground();
  const id = objectsOf(addDoor(store, 'id2'))[0].id;

  const opened = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { open: true } });
  assert.equal(objectsOf(opened)[0].open, true);
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { open: true } }), null, 're-opening changes nothing');
  const shut = store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { open: false } });
  assert.equal(objectsOf(shut)[0].open, false);
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { open: 'yes' } }), null, 'a non-boolean never lands');

  const moved = store.apply({
    type: 'object/update',
    id: 'id2',
    objectId: id,
    patch: { points: [{ x: 10, y: 10 }, { x: 10, y: 90 }] },
  });
  assert.deepEqual(objectsOf(moved)[0].points, [{ x: 10, y: 10 }, { x: 10, y: 90 }]);
  // A patch may not collapse the Door below its two points (no undo exists).
  assert.equal(store.apply({ type: 'object/update', id: 'id2', objectId: id, patch: { points: [{ x: 1, y: 1 }] } }), null);
});

test('object/set-shared on a Door is a no-op — the axis does not exist', () => {
  const store = storeWithBackground();
  const id = objectsOf(addDoor(store, 'id2'))[0].id;
  assert.equal(store.apply({ type: 'object/set-shared', id: 'id2', objectId: id, shared: true }), null);
  assert.equal('shared' in objectsOf(store.getState())[0], false, 'nothing landed');
});

test('the common axes and list plumbing treat a Door like any Object — minus shared', () => {
  const store = storeWithBackground();
  const id = objectsOf(addDoor(store, 'id2'))[0].id;
  const hidden = store.apply({ type: 'object/set-visible', id: 'id2', objectId: id, visible: false });
  assert.equal(objectsOf(hidden)[0].visible, false);
  const locked = store.apply({ type: 'object/set-lock', id: 'id2', objectId: id, locked: true });
  assert.equal(objectsOf(locked)[0].locked, true);
  const named = store.apply({ type: 'object/rename', id: 'id2', objectId: id, name: 'Keep gate' });
  assert.equal(objectsOf(named)[0].name, 'Keep gate');
  const removed = store.apply({ type: 'object/remove', id: 'id2', objectId: id });
  assert.equal(objectsOf(removed).length, 0);
});

test('a hand-edited save with shared on a Wall loses it on load (migration re-normalises)', () => {
  const store = seededStore({
    campaigns: [
      {
        id: 'c1',
        name: 'A',
        scenes: [
          {
            id: 's1',
            name: 'Keep',
            background: { file: 'bg.png', w: 1600, h: 1000, mime: 'image/png' },
            objects: [{ id: 'w1', type: 'wall', points: WALL_POINTS, shared: true }],
          },
        ],
      },
    ],
    presentedSceneId: null,
    rev: 0,
  });
  const wall = store.getState().campaigns[0].scenes[0].objects.find((o) => o.type === 'wall');
  assert.equal('shared' in wall, false);
  assert.deepEqual(wall.points, WALL_POINTS);
});

// --- object/restore (issue #104, ADR-0021) -----------------------------------
// Undo of a delete has to put an Object back *exactly*: same id, same slot, same
// axes, and — for a Group — the same child ids. object/add mints a fresh id and
// re-derives placement; object/paste forces unlocked, lands on top, and re-mints
// a Group's children. Neither is an inverse, and a restore that churns ids
// silently kills every older stack entry that names one. Hence a restore that
// trusts the descriptor whole.

// Restore ids, in the UUID shape the store accepts from a client.
const R1 = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const R2 = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const R3 = 'cccccccc-3333-4333-8333-cccccccccccc';
const RG = 'dddddddd-4444-4444-8444-dddddddddddd';

function threeLights(store) {
  return drive(store, [
    { type: 'object/paste', id: 'id2', object: { id: R1, type: 'light', x: 1, y: 1 } },
    { type: 'object/paste', id: 'id2', object: { id: R2, type: 'light', x: 2, y: 2 } },
    { type: 'object/paste', id: 'id2', object: { id: R3, type: 'light', x: 3, y: 3 } },
  ]);
}

test('object/restore puts an Object back at its exact slot, id and axes intact', () => {
  const store = storeWithBackground();
  threeLights(store);
  const before = objectsOf(store.getState());
  const victim = { ...before[1], locked: true, name: 'Brazier' };
  // The slot is the real one, Fog counted — that is the index the client's undo
  // entry snapshots off the live stack.
  const raw = store.getState().campaigns[0].scenes[0].objects;
  const slot = raw.findIndex((o) => o.id === R2);
  // Lock it, then delete it — the pair an Undo of a delete has to reverse.
  store.apply({ type: 'object/update', id: 'id2', objectId: R2, patch: { name: 'Brazier' } });
  store.apply({ type: 'object/set-lock', id: 'id2', objectId: R2, locked: true });
  store.apply({ type: 'object/remove', id: 'id2', objectId: R2 });
  assert.equal(objectsOf(store.getState()).length, 2, 'the delete landed');

  const state = store.apply({ type: 'object/restore', id: 'id2', object: victim, toIndex: slot });
  const objects = objectsOf(state);
  assert.deepEqual(objects.map((o) => o.id), [R1, R2, R3], 'it lands back in its old slot, not on top');
  const o = objects[1];
  assert.equal(o.id, R2, 'the id survives — older stack entries still name it');
  assert.equal(o.locked, true, 'a restore keeps the lock a paste would have stripped');
  assert.equal(o.name, 'Brazier', 'every other axis rides the descriptor');
});

test('a restored Group keeps its own id and every child id', () => {
  const store = storeWithBackground();
  drive(store, [
    { type: 'object/paste', id: 'id2', object: { id: R1, type: 'light', x: 1, y: 1 } },
    { type: 'object/paste', id: 'id2', object: { id: R2, type: 'light', x: 2, y: 2 } },
  ]);
  const group = {
    id: RG,
    type: 'group',
    name: 'Braziers',
    children: [
      { id: R1, type: 'light', x: 1, y: 1 },
      { id: R2, type: 'light', x: 2, y: 2 },
    ],
  };
  // Delete both members, as deleting the Group would.
  drive(store, [
    { type: 'object/remove', id: 'id2', objectId: R1 },
    { type: 'object/remove', id: 'id2', objectId: R2 },
  ]);
  const state = store.apply({ type: 'object/restore', id: 'id2', object: group, toIndex: 0 });
  const g = objectsOf(state)[0];
  assert.equal(g.id, RG, 'the Group id survives, so an entry that moved the Group still names it');
  assert.deepEqual(g.children.map((c) => c.id), [R1, R2], 'child ids survive — a paste would have re-minted them');
});

test('a restore sweeps the loose copies of what it restores — undo of an ungroup in one message', () => {
  const store = storeWithBackground();
  drive(store, [
    { type: 'object/paste', id: 'id2', object: { id: R1, type: 'light', x: 1, y: 1 } },
    { type: 'object/paste', id: 'id2', object: { id: R2, type: 'light', x: 2, y: 2 } },
    { type: 'object/paste', id: 'id2', object: { id: R3, type: 'light', x: 3, y: 3 } },
  ]);
  // R1 and R2 sit loose at the top level, exactly as an ungroup left them.
  const group = {
    id: RG,
    type: 'group',
    children: [
      { id: R1, type: 'light', x: 1, y: 1 },
      { id: R2, type: 'light', x: 2, y: 2 },
    ],
  };
  const state = store.apply({ type: 'object/restore', id: 'id2', object: group, toIndex: 0 });
  const objects = objectsOf(state);
  assert.deepEqual(
    objects.map((o) => o.type),
    ['group', 'light'],
    'the loose members are swept back into the Group, leaving the bystander',
  );
  assert.equal(objects[1].id, R3, 'the object that was never in the Group is untouched');
  assert.deepEqual(objects[0].children.map((c) => c.id), [R1, R2]);
});

test('a restore can put a member back inside its Group', () => {
  const store = storeWithBackground();
  drive(store, [
    { type: 'object/paste', id: 'id2', object: { id: R1, type: 'light', x: 1, y: 1 } },
    { type: 'object/paste', id: 'id2', object: { id: R2, type: 'light', x: 2, y: 2 } },
  ]);
  const grouped = store.apply({ type: 'object/group', id: 'id2', objectIds: [R1, R2] });
  const gid = objectsOf(grouped)[0].id;
  // Deleting a member leaves the Group in place (ADR-0011); undo must put it back.
  store.apply({ type: 'object/remove', id: 'id2', objectId: R1 });
  const state = store.apply({
    type: 'object/restore',
    id: 'id2',
    object: { id: R1, type: 'light', x: 1, y: 1 },
    toGroupId: gid,
    toIndex: 0,
  });
  const g = objectsOf(state)[0];
  assert.deepEqual(g.children.map((c) => c.id), [R1, R2], 'the member lands back at its own index inside');
});

test('object/restore refuses junk, Fog, a nested Group and a shape that normalizes to nothing', () => {
  const store = storeWithBackground();
  threeLights(store);
  const ok = { id: R1, type: 'light', x: 1, y: 1 };
  assert.equal(store.apply({ type: 'object/restore', id: 'nope', object: ok, toIndex: 0 }), null, 'unknown scene');
  assert.equal(store.apply({ type: 'object/restore', id: 'id2', toIndex: 0 }), null, 'no descriptor');
  assert.equal(store.apply({ type: 'object/restore', id: 'id2', object: {}, toIndex: 0 }), null, 'no type');
  assert.equal(
    store.apply({ type: 'object/restore', id: 'id2', object: { id: 'fog', type: 'fog' }, toIndex: 0 }),
    null,
    'Fog is a layer, never restored',
  );
  assert.equal(
    store.apply({ type: 'object/restore', id: 'id2', object: { id: R1, type: 'drawing', strokes: [] }, toIndex: 0 }),
    null,
    'a strokeless Drawing is nothing, the same gate add and paste enforce',
  );
  // One level only: a Group never lands inside a Group.
  const grouped = store.apply({ type: 'object/group', id: 'id2', objectIds: [R1, R2] });
  const gid = objectsOf(grouped)[0].id;
  assert.equal(
    store.apply({
      type: 'object/restore',
      id: 'id2',
      object: { id: RG, type: 'group', children: [] },
      toGroupId: gid,
      toIndex: 0,
    }),
    null,
    'a Group can never nest inside a Group',
  );
});

test('a restore clamps a stale index instead of refusing the undo', () => {
  const store = storeWithBackground();
  threeLights(store);
  const state = store.apply({
    type: 'object/restore',
    id: 'id2',
    object: { id: RG, type: 'light', x: 9, y: 9 },
    toIndex: 99,
  });
  const objects = objectsOf(state);
  assert.equal(objects.at(-1).id, RG, 'an index past the end lands on top rather than dropping the restore');
});
