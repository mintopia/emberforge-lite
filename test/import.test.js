// Seam — campaign import: the pure transfer helpers (remapCampaignIds /
// parseImport), the store's campaign/import reducer, and the two HTTP endpoints
// end to end (peek + commit, Keep Both + Replace, with the all-or-nothing
// rollback verified). Together they pin the import direction against the same
// archive format the export direction writes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';

import { createServer } from '../server/index.js';
import { Store } from '../server/store.js';
import { createAssetStore } from '../server/persistence.js';
import {
  remapCampaignIds,
  parseImport,
  buildEnvelope,
  IMPORT_ERROR_MESSAGES,
} from '../server/transfer.js';

// A tiny 1x1 PNG — real bytes so the copy-through is honest.
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

// A Store whose ids are stable (id1, id2, …) so tests can name what they mint.
function seededStore(state) {
  let n = 0;
  return new Store(state, { newId: () => `id${++n}` });
}

// A campaign subtree carrying one scene with a background, an overlay (grouped),
// and fog — the full spread of asset kinds a subtree references.
function sampleCampaign(id = 'c', name = 'Ashfall Reach') {
  return {
    id,
    name,
    scenes: [
      {
        id: 's1',
        name: 'Emberforge',
        background: { file: 'bg.png', w: 100, h: 100, mime: 'image/png' },
        fog: { file: 'fog.png', w: 25, h: 25, rev: 1 },
        objects: [
          { id: 'g1', type: 'group', children: [{ id: 'ov1', type: 'overlay', file: 'ov.png', x: 0, y: 0, w: 10, h: 10, shared: true }] },
          { id: 'fog', type: 'fog' },
        ],
      },
    ],
  };
}

// Build a valid export zip in-test (envelope + one entry per referenced asset).
function buildZip(campaign, { version = 1, dropEntry = null } = {}) {
  const zip = new AdmZip();
  const envelope = buildEnvelope(campaign, '2026-07-22T00:00:00.000Z');
  envelope.version = version;
  zip.addFile('campaign.json', Buffer.from(JSON.stringify(envelope, null, 2), 'utf8'));
  const refs = [
    ['s1', 'bg.png'],
    ['s1', 'fog.png'],
    ['s1', 'ov.png'],
  ];
  for (const [sceneId, file] of refs) {
    if (dropEntry && dropEntry[0] === sceneId && dropEntry[1] === file) continue;
    zip.addFile(`scenes/${sceneId}/${file}`, PNG_1x1);
  }
  return zip.toBuffer();
}

async function startTestServer(store, assets) {
  const server = createServer({ store, assets });
  const port = await server.listen(0);
  return { server, base: `http://127.0.0.1:${port}` };
}

// --- store campaign/import -------------------------------------------------

test('campaign/import (new) appends and dedupes a colliding name to "(2)"', () => {
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'Ashfall Reach' }); // id1
  const fresh = { id: 'imp', name: 'ashfall reach', scenes: [] }; // case-insensitive collision
  const state = store.apply({ type: 'campaign/import', campaign: fresh });
  assert.equal(state.campaigns.length, 2);
  assert.equal(state.campaigns[1].id, 'imp');
  assert.equal(state.campaigns[1].name, 'ashfall reach (2)');
});

test('campaign/import (new) keeps a non-colliding name as-is', () => {
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'Ashfall Reach' });
  const state = store.apply({ type: 'campaign/import', campaign: { id: 'imp', name: 'Gilded Coast', scenes: [] } });
  assert.equal(state.campaigns[1].name, 'Gilded Coast');
});

test('campaign/import (replace) takes the target slot and clears a presented scene it held', () => {
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'A' }); // id1
  store.apply({ type: 'campaign/create', name: 'B' }); // id2
  store.apply({ type: 'scene/create', campaignId: 'id2', name: 'Cave' }); // id3
  store.apply({ type: 'present', sceneId: 'id3' });
  assert.equal(store.getState().presentedSceneId, 'id3');

  const fresh = { id: 'imp', name: 'Replacement', scenes: [{ id: 'ns1', name: 'New' }] };
  const state = store.apply({ type: 'campaign/import', campaign: fresh, replaceId: 'id2' });
  // The replacement sits in the old campaign's slot (index 1), keeping order.
  assert.deepEqual(state.campaigns.map((c) => c.id), ['id1', 'imp']);
  assert.equal(state.campaigns[1].name, 'Replacement');
  // The presented scene lived in the replaced campaign → the Viewer goes blank.
  assert.equal(state.presentedSceneId, null);
});

test('campaign/import (replace) leaves a presented scene that lived elsewhere', () => {
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'A' }); // id1
  store.apply({ type: 'campaign/create', name: 'B' }); // id2
  store.apply({ type: 'scene/create', campaignId: 'id1', name: 'Keep' }); // id3
  store.apply({ type: 'present', sceneId: 'id3' });

  const fresh = { id: 'imp', name: 'Replacement', scenes: [] };
  const state = store.apply({ type: 'campaign/import', campaign: fresh, replaceId: 'id2' });
  assert.equal(state.presentedSceneId, 'id3', 'a presented scene outside the replaced campaign survives');
});

test('campaign/import (replace) into a missing target changes nothing', () => {
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'A' });
  const before = store.getState();
  const out = store.apply({ type: 'campaign/import', campaign: { id: 'imp', name: 'X', scenes: [] }, replaceId: 'nope' });
  assert.equal(out, null);
  assert.deepEqual(store.getState(), before);
});

test('campaign/import rejects garbage subtrees with null', () => {
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'A' });
  assert.equal(store.apply({ type: 'campaign/import', campaign: null }), null);
  assert.equal(store.apply({ type: 'campaign/import', campaign: { id: 'x', name: 'N', scenes: 'nope' } }), null);
  assert.equal(store.apply({ type: 'campaign/import', campaign: { id: 'x', name: '', scenes: [] } }), null);
  assert.equal(store.apply({ type: 'campaign/import', campaign: { id: 'x', name: 'N', scenes: [{ name: 'no id' }] } }), null);
});

// --- remapCampaignIds ------------------------------------------------------

test('remapCampaignIds mints fresh ids everywhere, remaps group children, and leaves the original untouched', () => {
  const campaign = sampleCampaign();
  const snapshot = structuredClone(campaign);
  let n = 0;
  const { campaign: fresh, assetOps } = remapCampaignIds(campaign, () => `new${++n}`);

  // Every own id is fresh; the campaign and scene ids differ from the originals.
  assert.notEqual(fresh.id, 'c');
  assert.notEqual(fresh.scenes[0].id, 's1');
  const group = fresh.scenes[0].objects.find((o) => o.type === 'group');
  assert.notEqual(group.id, 'g1');
  assert.notEqual(group.children[0].id, 'ov1'); // a group child is remapped too
  // The Fog marker keeps its sentinel id (isFogLayer keys on it).
  assert.ok(fresh.scenes[0].objects.some((o) => o.type === 'fog' && o.id === 'fog'));
  // Asset filenames are kept; only the scene folder changes.
  assert.equal(group.children[0].file, 'ov.png');

  // assetOps pairs each referenced file's old scene id with the fresh one.
  assert.equal(assetOps.length, 3);
  for (const op of assetOps) {
    assert.equal(op.oldSceneId, 's1');
    assert.equal(op.newSceneId, fresh.scenes[0].id);
    assert.ok(['bg.png', 'fog.png', 'ov.png'].includes(op.file));
  }

  // The original object is a pure input — nothing about it moved.
  assert.deepEqual(campaign, snapshot);
});

// --- parseImport error codes -----------------------------------------------

test('parseImport: not a zip → not-emberforge', () => {
  const { error } = parseImport(Buffer.from('this is not a zip'));
  assert.equal(error, 'not-emberforge');
});

test('parseImport: wrong format tag → not-emberforge', () => {
  const zip = new AdmZip();
  zip.addFile('campaign.json', Buffer.from(JSON.stringify({ format: 'something-else', version: 1, campaign: { name: 'N', scenes: [] } })));
  assert.equal(parseImport(zip.toBuffer()).error, 'not-emberforge');
});

test('parseImport: no campaign.json → not-emberforge', () => {
  const zip = new AdmZip();
  zip.addFile('scenes/s1/bg.png', PNG_1x1);
  assert.equal(parseImport(zip.toBuffer()).error, 'not-emberforge');
});

test('parseImport: a newer numeric version → newer-version', () => {
  assert.equal(parseImport(buildZip(sampleCampaign(), { version: 2 })).error, 'newer-version');
});

test('parseImport: a bad (non-1) version → not-emberforge', () => {
  const zip = new AdmZip();
  zip.addFile('campaign.json', Buffer.from(JSON.stringify({ format: 'emberforge-campaign', version: 'x', campaign: { name: 'N', scenes: [] } })));
  assert.equal(parseImport(zip.toBuffer()).error, 'not-emberforge');
});

test('parseImport: campaign shape invalid → invalid', () => {
  const zip = new AdmZip();
  zip.addFile('campaign.json', Buffer.from(JSON.stringify({ format: 'emberforge-campaign', version: 1, campaign: { name: '', scenes: [] } })));
  assert.equal(parseImport(zip.toBuffer()).error, 'invalid');
});

test('parseImport: a referenced asset missing from the zip → invalid', () => {
  const buf = buildZip(sampleCampaign(), { dropEntry: ['s1', 'ov.png'] });
  assert.equal(parseImport(buf).error, 'invalid');
});

test('parseImport: an unsafe referenced filename → invalid', () => {
  const campaign = sampleCampaign();
  campaign.scenes[0].background.file = '../escape.png'; // not a plain safe segment
  const zip = new AdmZip();
  zip.addFile('campaign.json', Buffer.from(JSON.stringify(buildEnvelope(campaign, 'now'))));
  assert.equal(parseImport(zip.toBuffer()).error, 'invalid');
});

test('parseImport: a well-formed archive returns the original-id subtree', () => {
  const { campaign, error } = parseImport(buildZip(sampleCampaign()));
  assert.equal(error, undefined);
  assert.equal(campaign.id, 'c');
  assert.equal(campaign.scenes[0].id, 's1');
});

test('IMPORT_ERROR_MESSAGES carries the exact contract wording', () => {
  assert.equal(IMPORT_ERROR_MESSAGES['not-emberforge'], "This file isn't a valid EmberForge export.");
  assert.equal(IMPORT_ERROR_MESSAGES['newer-version'], 'This file was made by a newer version of EmberForge.');
  assert.equal(IMPORT_ERROR_MESSAGES['invalid'], 'This EmberForge export is damaged or incomplete.');
});

// --- endpoints: peek -------------------------------------------------------

test('POST /api/import/peek reports a name collision and writes nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'Ashfall Reach' }); // id1
  const { server, base } = await startTestServer(store, assets);
  try {
    const res = await fetch(`${base}/api/import/peek`, { method: 'POST', body: buildZip(sampleCampaign()) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, name: 'Ashfall Reach', collisionId: 'id1' });
    // Nothing was written — the campaign is untouched, no folder was created.
    assert.equal(store.getState().campaigns.length, 1);
    await assert.rejects(stat(join(dir, 'campaigns')));
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('POST /api/import/peek surfaces the mapped error for a bad archive', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const { server, base } = await startTestServer(seededStore(), createAssetStore(dir));
  try {
    const res = await fetch(`${base}/api/import/peek`, { method: 'POST', body: Buffer.from('nope') });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: IMPORT_ERROR_MESSAGES['not-emberforge'] });
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// --- endpoints: commit round-trip -----------------------------------------

test('export → import(new) lands a new campaign with fresh ids and assets on disk', async () => {
  // Source server: seed a campaign with assets, export it.
  const srcDir = await mkdtemp(join(tmpdir(), 'ef-src-'));
  const srcAssets = createAssetStore(srcDir);
  const srcStore = new Store(undefined, { newId: (() => { const ids = ['c', 's1', 'ov1']; let i = 0; return () => ids[i++]; })() });
  srcStore.apply({ type: 'campaign/create', name: 'Ashfall Reach' });
  srcStore.apply({ type: 'scene/create', campaignId: 'c', name: 'Emberforge' });
  srcStore.apply({ type: 'scene/set-background', id: 's1', background: { file: 'bg.png', w: 100, h: 100, mime: 'image/png' } });
  srcStore.apply({ type: 'object/add', id: 's1', object: { type: 'overlay', file: 'ov.png', mime: 'image/png', w: 10, h: 10, shared: true } });
  srcStore.apply({ type: 'fog/touch', id: 's1', file: 'fog.png' });
  await srcAssets.save('c', 's1', 'bg.png', PNG_1x1);
  await srcAssets.save('c', 's1', 'ov.png', PNG_1x1);
  await srcAssets.save('c', 's1', 'fog.png', PNG_1x1);
  const src = await startTestServer(srcStore, srcAssets);

  let zipBuf;
  try {
    const res = await fetch(`${src.base}/api/campaigns/c/export`);
    zipBuf = Buffer.from(await res.arrayBuffer());
  } finally {
    await src.server.close();
    await rm(srcDir, { recursive: true, force: true });
  }

  // Destination server: import(new) into an empty library + temp asset dir.
  const dstDir = await mkdtemp(join(tmpdir(), 'ef-dst-'));
  const dstAssets = createAssetStore(dstDir);
  const dstStore = new Store();
  const dst = await startTestServer(dstStore, dstAssets);
  try {
    const res = await fetch(`${dst.base}/api/import?mode=new`, { method: 'POST', body: zipBuf });
    assert.equal(res.status, 200);
    const { ok, campaignId } = await res.json();
    assert.equal(ok, true);

    const state = dstStore.getState();
    assert.equal(state.campaigns.length, 1);
    const imported = state.campaigns[0];
    assert.equal(imported.id, campaignId);
    assert.notEqual(imported.id, 'c', 'the campaign id is fresh');
    const scene = imported.scenes[0];
    assert.notEqual(scene.id, 's1', 'the scene id is fresh');

    // Every referenced asset is on disk under the NEW campaign/scene folders.
    for (const file of ['bg.png', 'ov.png', 'fog.png']) {
      const bytes = await readFile(join(dstDir, 'campaigns', imported.id, 'scenes', scene.id, file));
      assert.deepEqual(bytes, PNG_1x1);
    }
  } finally {
    await dst.server.close();
    await rm(dstDir, { recursive: true, force: true });
  }
});

test('import(replace) frees the old folder and preserves its slot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  // Two campaigns; the second is the replace target with an asset on disk.
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'A' }); // id1
  store.apply({ type: 'campaign/create', name: 'Old Target' }); // id2
  await assets.save('id2', 'ss', 'legacy.png', PNG_1x1); // an old asset folder
  const { server, base } = await startTestServer(store, assets);
  try {
    const res = await fetch(`${base}/api/import?mode=replace&target=id2`, { method: 'POST', body: buildZip(sampleCampaign('c', 'Fresh')) });
    assert.equal(res.status, 200);
    const { campaignId } = await res.json();

    const state = store.getState();
    // The replacement holds the target's slot (index 1), order preserved.
    assert.deepEqual(state.campaigns.map((c) => c.name), ['A', 'Fresh']);
    assert.equal(state.campaigns[1].id, campaignId);

    // The old campaign's asset folder is gone; the new one's assets landed.
    await assert.rejects(stat(join(dir, 'campaigns', 'id2')), 'old folder removed');
    const scene = state.campaigns[1].scenes[0];
    const bytes = await readFile(join(dir, 'campaigns', campaignId, 'scenes', scene.id, 'bg.png'));
    assert.deepEqual(bytes, PNG_1x1);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('import(replace) into a vanished target returns 409 and writes nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'A' }); // id1
  const { server, base } = await startTestServer(store, assets);
  try {
    const res = await fetch(`${base}/api/import?mode=replace&target=gone`, { method: 'POST', body: buildZip(sampleCampaign()) });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: 'The campaign to replace no longer exists.' });
    assert.equal(store.getState().campaigns.length, 1, 'library untouched');
    await assert.rejects(stat(join(dir, 'campaigns')), 'no assets written');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a write failure rolls back: library.json and disk are exactly as before', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'Existing' }); // id1
  const before = store.getState();

  // Make the second asset write blow up. The first save() lands (creating the
  // fresh campaign folder); the failure must remove that whole folder and leave
  // the library untouched — all-or-nothing.
  let calls = 0;
  const realSave = assets.save.bind(assets);
  assets.save = async (...args) => {
    calls++;
    if (calls === 2) throw new Error('disk full');
    return realSave(...args);
  };

  const { server, base } = await startTestServer(store, assets);
  try {
    const res = await fetch(`${base}/api/import?mode=new`, { method: 'POST', body: buildZip(sampleCampaign()) });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'Import failed while writing files; nothing was changed.' });
    // State is byte-for-byte what it was, and the half-written campaign folder is
    // gone: the fresh import minted no existing-campaign id, so after rollback the
    // campaigns root holds nothing (the import wrote under its own fresh id only).
    assert.deepEqual(store.getState(), before);
    const left = await readdir(join(dir, 'campaigns')).catch(() => []);
    assert.deepEqual(left, [], 'the partial campaign folder was rolled back');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
