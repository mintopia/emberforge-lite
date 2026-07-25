// Seam — campaign import: the pure transfer helpers (remapCampaignIds /
// parseImport), the store's campaign/import reducer, and the two HTTP endpoints
// end to end (peek + commit, Keep Both + Replace, with the all-or-nothing
// rollback verified). Together they pin the import direction against the same
// archive format the export direction writes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, stat, access, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import sharp from 'sharp';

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

// A minimal 2-frame animated GIF (spelled out; synthesised animated output is
// unreliable across libvips builds). readBackgroundMeta reports pages > 1, so
// generation must reject it — and the whole import with it.
const ANIMATED_GIF = Buffer.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
  0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
  0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
  0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
  0x3b,
]);

// A real, decodable PNG of an exact pixel size — a genuine background original
// the server can measure and tile (ADR-0017: the server owns Scene Space).
function imageOf(w, h) {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 20, g: 30, b: 40 } } })
    .png()
    .toBuffer();
}

async function pathExists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

// Build an import zip from a campaign subtree plus explicit entry bytes
// (`[sceneId, file, bytes]`). Lets a test drive any background the generation
// path must handle — a real image, an animated GIF, a stale tiles descriptor.
function zipOf(campaign, entries) {
  const zip = new AdmZip();
  zip.addFile('campaign.json', Buffer.from(JSON.stringify(buildEnvelope(campaign, 'now'), null, 2), 'utf8'));
  for (const [sceneId, file, bytes] of entries) zip.addFile(`scenes/${sceneId}/${file}`, bytes);
  return zip.toBuffer();
}

// A one-scene campaign subtree referencing a single background (bg.png). An
// optional `tiles` descriptor lets a test seed a STALE Pyramid an import must
// discard.
function oneSceneCampaign({ name = 'Imported', tiles } = {}) {
  const background = { file: 'bg.png', w: 100, h: 100, mime: 'image/png' };
  if (tiles) background.tiles = tiles;
  return {
    id: 'c',
    name,
    scenes: [{ id: 's1', name: 'Scene', background, fog: null, objects: [{ id: 'fog', type: 'fog' }] }],
  };
}

// A two-scene campaign, each scene with its own small background — enough to
// drive the per-Scene / total-pixel caps and the multi-scene progress stream.
function twoSceneCampaign({ name = 'Imported' } = {}) {
  const bg = () => ({ file: 'bg.png', w: 2, h: 2, mime: 'image/png' });
  return {
    id: 'c',
    name,
    scenes: [
      { id: 's1', name: 'A', background: bg(), fog: null, objects: [{ id: 'fog', type: 'fog' }] },
      { id: 's2', name: 'B', background: bg(), fog: null, objects: [{ id: 'fog', type: 'fog' }] },
    ],
  };
}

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

// --- Effect Regions round-trip (ADR-0019) ----------------------------------

test('an Effect Region round-trips through campaign export→import (pure data, no asset)', () => {
  // Seed a real Effect through the store, then run its campaign subtree through
  // the shared archive path — export envelope → parse → id-remap → import —
  // exactly as a Campaign Export/Import does. An Effect carries no asset .file,
  // so it must survive on its normalized data alone.
  const src = seededStore();
  src.apply({ type: 'campaign/create', name: 'Ashfall Reach' }); // id1
  src.apply({ type: 'scene/create', campaignId: 'id1', name: 'Vault' }); // id2
  src.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg.png', w: 200, h: 200, mime: 'image/png' },
  });
  src.apply({
    type: 'object/add',
    id: 'id2',
    // A non-default kind (embers, #102) with a deliberately independent colour —
    // so the round-trip proves `kind` is actually carried (not just defaulted to
    // the flagship) and rides free of the colour.
    object: { type: 'effect', kind: 'embers', shape: { type: 'circle', x: 80, y: 90, r: 60 }, color: '#7c4dff', feather: 0.35 },
  });
  const campaign = src.getState().campaigns[0];

  // Export envelope → parse it back (the format the two directions share). The
  // Effect adds no scenes/<id>/<file> entry — it references no asset.
  const zip = new AdmZip();
  zip.addFile('campaign.json', Buffer.from(JSON.stringify(buildEnvelope(campaign, 'now')), 'utf8'));
  zip.addFile('scenes/id2/bg.png', PNG_1x1); // the background the scene references
  const parsed = parseImport(zip.toBuffer());
  assert.equal(parsed.error, undefined, 'the archive parses');

  // Fresh identity on import, then land it into a clean library.
  let n = 0;
  const { campaign: fresh } = remapCampaignIds(parsed.campaign, () => `new${++n}`);
  const dst = seededStore();
  const state = dst.apply({ type: 'campaign/import', campaign: fresh });
  const landed = state.campaigns.at(-1).scenes[0].objects.find((o) => o.type === 'effect');
  assert.ok(landed, 'the Effect survived the round-trip');
  assert.equal(landed.kind, 'embers', 'the chosen kind survives export→import');
  assert.deepEqual(landed.shape, { type: 'circle', x: 80, y: 90, r: 60 });
  assert.equal(landed.color, '#7c4dff');
  assert.equal(landed.feather, 0.35);
  assert.equal(landed.shared, true, 'born Shared, and Shared survives the round-trip');
});

test('a rect Effect Region round-trips through export→import (spin and all, #101)', () => {
  // A rect carries no asset either — its x/y/w/h/rotation is pure data, so it
  // must survive the archive path unchanged, the same gate the circle rides.
  const src = seededStore();
  src.apply({ type: 'campaign/create', name: 'Ashfall Reach' }); // id1
  src.apply({ type: 'scene/create', campaignId: 'id1', name: 'Vault' }); // id2
  src.apply({
    type: 'scene/set-background',
    id: 'id2',
    background: { file: 'bg.png', w: 200, h: 200, mime: 'image/png' },
  });
  src.apply({
    type: 'object/add',
    id: 'id2',
    object: { type: 'effect', shape: { type: 'rect', x: 40, y: 50, w: 120, h: 80, rotation: 35 } },
  });
  const campaign = src.getState().campaigns[0];

  const zip = new AdmZip();
  zip.addFile('campaign.json', Buffer.from(JSON.stringify(buildEnvelope(campaign, 'now')), 'utf8'));
  zip.addFile('scenes/id2/bg.png', PNG_1x1);
  const parsed = parseImport(zip.toBuffer());
  assert.equal(parsed.error, undefined, 'the archive parses');

  let n = 0;
  const { campaign: fresh } = remapCampaignIds(parsed.campaign, () => `new${++n}`);
  const dst = seededStore();
  const state = dst.apply({ type: 'campaign/import', campaign: fresh });
  const landed = state.campaigns.at(-1).scenes[0].objects.find((o) => o.type === 'effect');
  assert.ok(landed, 'the rect Effect survived the round-trip');
  assert.deepEqual(landed.shape, { type: 'rect', x: 40, y: 50, w: 120, h: 80, rotation: 35 });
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

// --- ADR-0017: import regenerates each Scene's Tile Pyramid ------------------

test('import regenerates every Scene Pyramid: a fresh descriptor and Tiles on disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = new Store();
  const { server, base } = await startTestServer(store, assets);
  try {
    // A real 1200×700 background → a multi-Level Pyramid the server must build.
    const buf = zipOf(oneSceneCampaign(), [['s1', 'bg.png', await imageOf(1200, 700)]]);
    const res = await fetch(`${base}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 200);
    const { campaignId } = await res.json();

    const scene = store.getState().campaigns[0].scenes[0];
    const tiles = scene.background.tiles;
    assert.ok(tiles, 'the imported Scene carries a rebuilt Pyramid descriptor');
    assert.equal(tiles.size, 512);
    assert.equal(tiles.format, 'webp');
    assert.ok(tiles.levels >= 1, 'the Pyramid has at least one Level');
    assert.ok(typeof tiles.baseId === 'string' && tiles.baseId.length > 0, 'a real baseId');
    // The server, not the archive, owns Scene Space: w/h are the real dimensions.
    assert.equal(scene.background.w, 1200);
    assert.equal(scene.background.h, 700);

    // The actual Tile bytes are on disk under the final campaign/scene folder.
    const tileDir = assets.tilesDir(campaignId, scene.id, tiles.baseId);
    assert.ok(await pathExists(join(tileDir, '0', '0_0.webp')), 'Level-0 Tile 0_0 exists');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('import discards an incoming (stale/tampered) tiles descriptor and rebuilds it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = new Store();
  const { server, base } = await startTestServer(store, assets);
  try {
    const stale = { size: 512, overlap: 1, format: 'webp', levels: 9, baseId: 'STALEBASEID0' };
    const campaign = oneSceneCampaign({ tiles: stale });
    const buf = zipOf(campaign, [['s1', 'bg.png', await imageOf(300, 200)]]);
    const res = await fetch(`${base}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 200);
    const { campaignId } = await res.json();

    const scene = store.getState().campaigns[0].scenes[0];
    assert.notEqual(scene.background.tiles.baseId, 'STALEBASEID0', 'the incoming baseId is discarded');
    // Nothing was written under the stale baseId; the fresh one holds the Tiles.
    assert.equal(
      await pathExists(assets.tilesDir(campaignId, scene.id, 'STALEBASEID0')),
      false,
      'no directory under the discarded baseId',
    );
    assert.ok(
      await pathExists(join(assets.tilesDir(campaignId, scene.id, scene.background.tiles.baseId), '0', '0_0.webp')),
      'the rebuilt Pyramid is on disk',
    );
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a generation failure changes nothing: library and disk untouched (all-or-nothing)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = seededStore();
  store.apply({ type: 'campaign/create', name: 'Existing' }); // id1
  const before = store.getState();
  const { server, base } = await startTestServer(store, assets);
  try {
    // The background is an animated GIF — the Pyramid generator rejects it, so the
    // whole import must roll back: no new campaign, no staged or promoted folder.
    const buf = zipOf(oneSceneCampaign(), [['s1', 'bg.png', ANIMATED_GIF]]);
    const res = await fetch(`${base}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 422, 'an animated background is the caller\'s fault');

    assert.deepEqual(store.getState(), before, 'the library is byte-for-byte unchanged');
    const left = await readdir(join(dir, 'campaigns')).catch(() => []);
    assert.deepEqual(left, [], 'no staging or promoted folder survives');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// --- ADR-0017: import caps --------------------------------------------------

test('import enforces the Scene-count cap before touching disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = new Store();
  const server = createServer({ store, assets, importLimits: { maxScenes: 1, maxScenePixels: 1e12, maxTotalPixels: 1e12 } });
  const port = await server.listen(0);
  try {
    const buf = zipOf(twoSceneCampaign(), [
      ['s1', 'bg.png', await imageOf(2, 2)],
      ['s2', 'bg.png', await imageOf(2, 2)],
    ]);
    const res = await fetch(`http://127.0.0.1:${port}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 413);
    assert.equal(store.getState().campaigns.length, 0, 'nothing landed in the library');
    await assert.rejects(stat(join(dir, 'campaigns')), 'no bytes were staged');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('import rejects an oversized decompressed background before generation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = new Store();
  // A 2×2 image is 4 decompressed pixels; the per-Scene cap is 3.
  const server = createServer({ store, assets, importLimits: { maxScenes: 100, maxScenePixels: 3, maxTotalPixels: 1e12 } });
  const port = await server.listen(0);
  try {
    const buf = zipOf(oneSceneCampaign(), [['s1', 'bg.png', await imageOf(2, 2)]]);
    const res = await fetch(`http://127.0.0.1:${port}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 413);
    assert.equal(store.getState().campaigns.length, 0);
    // Staged bytes are rolled back; no Pyramid was generated.
    const left = await readdir(join(dir, 'campaigns')).catch(() => []);
    assert.deepEqual(left, [], 'the staging tree was removed');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('import enforces the total-pixel cap across all Scenes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = new Store();
  // Two 2×2 backgrounds = 8 total pixels; the aggregate cap is 5.
  const server = createServer({ store, assets, importLimits: { maxScenes: 100, maxScenePixels: 100, maxTotalPixels: 5 } });
  const port = await server.listen(0);
  try {
    const buf = zipOf(twoSceneCampaign(), [
      ['s1', 'bg.png', await imageOf(2, 2)],
      ['s2', 'bg.png', await imageOf(2, 2)],
    ]);
    const res = await fetch(`http://127.0.0.1:${port}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 413);
    assert.equal(store.getState().campaigns.length, 0);
    const left = await readdir(join(dir, 'campaigns')).catch(() => []);
    assert.deepEqual(left, [], 'nothing promoted');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// --- ADR-0017: promote-before-apply ordering --------------------------------

test('an apply failure removes the promoted dir and leaves the library untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = new Store();
  const before = store.getState();
  // Generation + promote succeed; the library apply then returns null (as if the
  // subtree normalised to nothing / a Replace target vanished). The just-promoted
  // final dir must be removed so a committed library never references it.
  const realApply = store.apply.bind(store);
  store.apply = (m) => (m.type === 'campaign/import' ? null : realApply(m));

  const { server, base } = await startTestServer(store, assets);
  try {
    const buf = zipOf(oneSceneCampaign(), [['s1', 'bg.png', await imageOf(64, 64)]]);
    const res = await fetch(`${base}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 409);
    assert.deepEqual(store.getState(), before, 'library unchanged');
    const left = await readdir(join(dir, 'campaigns')).catch(() => []);
    assert.deepEqual(left, [], 'the promoted dir was removed');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a flush failure rolls the import back: promoted dir removed, in-memory library restored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-import-'));
  const assets = createAssetStore(dir);
  const store = new Store();
  const before = store.getState();
  // The library apply lands in memory, but the durable flush fails — so the whole
  // import must unwind: the promoted dir removed AND the in-memory library
  // restored to exactly what it was (clients were never told about the apply).
  const server = createServer({
    store,
    assets,
    flush: async () => {
      throw new Error('disk full');
    },
  });
  const port = await server.listen(0);
  try {
    const buf = zipOf(oneSceneCampaign(), [['s1', 'bg.png', await imageOf(64, 64)]]);
    const res = await fetch(`http://127.0.0.1:${port}/api/import?mode=new`, { method: 'POST', body: buf });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'Import failed while saving; nothing was changed.' });
    assert.deepEqual(store.getState(), before, 'the in-memory library is restored');
    const left = await readdir(join(dir, 'campaigns')).catch(() => []);
    assert.deepEqual(left, [], 'the promoted dir was removed');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
