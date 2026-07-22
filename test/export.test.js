// Seam — the campaign export endpoint (GET /api/campaigns/:id/export).
//
// Drives the real server on an ephemeral port against a temp-dir asset store,
// with a campaign seeded through the store and its asset bytes written to disk,
// then asserts the downloaded zip: a campaign.json envelope wrapping the subtree
// verbatim, and one scenes/<id>/<file> entry per referenced asset. Read-only —
// nothing on disk changes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';

import { createServer } from '../server/index.js';
import { Store } from '../server/store.js';
import { createAssetStore } from '../server/persistence.js';
import { collectAssetRefs } from '../server/transfer.js';

// A tiny 1x1 PNG — real bytes so the copy-through is honest, though the server
// only moves bytes here, it never decodes them.
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

// A store with stable ids (campaign 'c', then s1/s2/… for scenes and objects),
// seeded with one campaign, one scene, a background, an overlay, and fog — the
// full spread of asset kinds a subtree can reference.
function seededStore() {
  const ids = ['c', 's1', 'ov1'];
  let i = 0;
  const store = new Store(undefined, { newId: () => ids[i++] });
  store.apply({ type: 'campaign/create', name: 'Ashfall Reach' });
  store.apply({ type: 'scene/create', campaignId: 'c', name: 'Emberforge' });
  store.apply({
    type: 'scene/set-background',
    id: 's1',
    background: { file: 'bg.png', w: 100, h: 100, mime: 'image/png' },
  });
  store.apply({
    type: 'object/add',
    id: 's1',
    object: { type: 'overlay', file: 'ov.png', mime: 'image/png', w: 10, h: 10, shared: true },
  });
  store.apply({ type: 'fog/touch', id: 's1', file: 'fog.png' });
  return store;
}

async function startTestServer(store, assets) {
  const server = createServer({ store, assets });
  const port = await server.listen(0);
  return { server, base: `http://127.0.0.1:${port}` };
}

test('GET export returns a zip with the envelope and one entry per asset', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-export-'));
  const assets = createAssetStore(dir);
  const store = seededStore();

  // The three referenced assets have to be on disk for the export to carry them.
  await assets.save('c', 's1', 'bg.png', PNG_1x1);
  await assets.save('c', 's1', 'ov.png', PNG_1x1);
  await assets.save('c', 's1', 'fog.png', PNG_1x1);

  const { server, base } = await startTestServer(store, assets);
  try {
    const res = await fetch(`${base}/api/campaigns/c/export`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.match(
      res.headers.get('content-disposition'),
      /attachment; filename="Ashfall Reach\.emberforge\.zip"/,
    );

    const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));

    // campaign.json — the envelope, wrapping the campaign subtree verbatim.
    const manifest = JSON.parse(zip.getEntry('campaign.json').getData().toString('utf8'));
    assert.equal(manifest.format, 'emberforge-campaign');
    assert.equal(manifest.version, 1);
    assert.equal(manifest.appName, 'EmberForge Lite');
    assert.equal(typeof manifest.exportedAt, 'string');
    assert.equal(manifest.campaign.id, 'c');
    assert.equal(manifest.campaign.name, 'Ashfall Reach');
    assert.equal(manifest.campaign.scenes[0].id, 's1');
    // Library-level fields never ride along in a campaign subtree.
    assert.equal(manifest.presentedSceneId, undefined);

    // One scenes/<id>/<file> entry per asset the subtree references.
    const refs = collectAssetRefs(manifest.campaign);
    assert.equal(refs.length, 3);
    for (const ref of refs) {
      const entry = zip.getEntry(`scenes/${ref.sceneId}/${ref.file}`);
      assert.ok(entry, `zip has scenes/${ref.sceneId}/${ref.file}`);
      assert.deepEqual(entry.getData(), PNG_1x1);
    }
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('GET export skips a referenced file missing from disk (no 500)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-export-'));
  const assets = createAssetStore(dir);
  const store = seededStore();

  // Only the background lands on disk; the overlay and fog files are absent, so
  // the export reflects what's there and simply omits them.
  await assets.save('c', 's1', 'bg.png', PNG_1x1);

  const { server, base } = await startTestServer(store, assets);
  try {
    const res = await fetch(`${base}/api/campaigns/c/export`);
    assert.equal(res.status, 200);
    const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));
    assert.ok(zip.getEntry('scenes/s1/bg.png'), 'present file is carried');
    assert.equal(zip.getEntry('scenes/s1/ov.png'), null, 'missing file is skipped');
    assert.equal(zip.getEntry('scenes/s1/fog.png'), null, 'missing fog is skipped');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('GET export 404s for an unknown campaign id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-export-'));
  const assets = createAssetStore(dir);
  const { server, base } = await startTestServer(seededStore(), assets);
  try {
    const res = await fetch(`${base}/api/campaigns/nope/export`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'unknown campaign' });
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
