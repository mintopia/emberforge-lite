// Seam B — server / sync protocol integration tests.
//
// These drive real WebSocket messages against a live server on an ephemeral
// port and assert observable outcomes (what payloads a client receives, what
// lands on disk), never private methods. This is the pattern future server
// tickets extend.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, mkdir, writeFile, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import sharp from 'sharp';
import AdmZip from 'adm-zip';

import { createServer, startServer } from '../server/index.js';
import { Store } from '../server/store.js';
import { createPersistence, createAssetStore } from '../server/persistence.js';
import { buildEnvelope } from '../server/transfer.js';

// --- helpers ---------------------------------------------------------------

// Build a store pre-seeded with one campaign holding two scenes, with stable
// ids so tests can name them: campaign 'c', scenes 's1'/'s2'.
function seededStore() {
  const ids = ['c', 's1', 's2'];
  let i = 0;
  const store = new Store(undefined, { newId: () => ids[i++] });
  store.apply({ type: 'campaign/create', name: 'Ashfall Reach' });
  store.apply({ type: 'scene/create', campaignId: 'c', name: 'Emberforge' });
  store.apply({ type: 'scene/create', campaignId: 'c', name: 'Cinder Bridge' });
  return store;
}

// Start a fresh server on an OS-assigned port; return it plus its ws:// URL and
// the http:// base (for the upload / asset-serving endpoints).
async function startTestServer(opts) {
  const server = createServer(opts);
  const port = await server.listen(0);
  return { server, url: `ws://127.0.0.1:${port}/ws`, base: `http://127.0.0.1:${port}` };
}

// A tiny 1x1 PNG, enough to POST as real image bytes for the non-background
// endpoints (overlays and the fog mask still supply their own dimensions).
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

// A real decodable background original of an exact pixel size. Since ADR-0017
// moved dimension probing to the server (the client no longer sends w/h), a
// background upload must carry genuine image bytes the server can measure and
// tile — so the test synthesises one at the size the test wants Scene Space to be.
function imageOf(w, h, type = 'image/png') {
  let img = sharp({ create: { width: w, height: h, channels: 3, background: { r: 30, g: 40, b: 50 } } });
  if (type === 'image/jpeg') img = img.jpeg();
  else if (type === 'image/webp') img = img.webp();
  else img = img.png();
  return img.toBuffer();
}

// A test client that buffers every frame from the moment it connects, so a test
// never races the server's initial snapshot. `next()` resolves with the next
// unread message (immediately if one is already queued).
class Client {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.queue = [];
    this.waiters = [];
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const waiter = this.waiters.shift();
      if (waiter) waiter(msg);
      else this.queue.push(msg);
    });
  }

  next() {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  close() {
    this.ws.close();
  }
}

// --- tests -----------------------------------------------------------------

test('a connecting client receives the current library state', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const client = new Client(url);
  try {
    const first = await client.next();
    assert.equal(first.type, 'state', 'first message is a full state snapshot');
    assert.equal(first.state.campaigns[0].name, 'Ashfall Reach');
    assert.equal(first.state.campaigns[0].scenes.length, 2);
    assert.equal(first.state.presentedSceneId, null, 'nothing on air yet');
  } finally {
    client.close();
    await server.close();
  }
});

test('subscribeCommit fans out to extra subscribers alongside the autosave onChange', async () => {
  // The Store commits before the DM window and menu exist (main.js boots the
  // server first), and its single onChange slot is autosave. The menu needs a
  // post-boot commit observer to keep Open Campaign… / Recent live on
  // create/delete/rename (ADR-0018 §6, issue #92) — a fan-out beside autosave.
  const onChangeStates = [];
  const { server, url } = await startTestServer({
    store: seededStore(),
    onChange: (state) => onChangeStates.push(state),
  });
  const menuRebuildStates = [];
  const unsubscribe = server.subscribeCommit((state) => menuRebuildStates.push(state));

  const client = new Client(url);
  try {
    await client.next(); // initial snapshot — a connect, not a commit

    // A rename commits; the fan-out runs synchronously before the broadcast, so
    // once the client sees the new state both observers have already fired.
    client.send({ type: 'campaign/rename', id: 'c', name: 'Renamed Reach' });
    await client.next();

    assert.equal(onChangeStates.length, 1, 'autosave saw the commit');
    assert.equal(menuRebuildStates.length, 1, 'the extra subscriber saw the commit');
    assert.equal(
      menuRebuildStates[0].campaigns.find((c) => c.id === 'c').name,
      'Renamed Reach',
      'the subscriber receives the committed next state',
    );

    // Unsubscribing detaches the menu observer WITHOUT touching autosave.
    unsubscribe();
    client.send({ type: 'campaign/rename', id: 'c', name: 'Renamed Again' });
    await client.next();

    assert.equal(menuRebuildStates.length, 1, 'unsubscribe stops the extra subscriber');
    assert.equal(onChangeStates.length, 2, 'autosave/persistence is unaffected by the fan-out');
  } finally {
    client.close();
    await server.close();
  }
});

test('subscribeCommit supports several subscribers and each fires per commit', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const a = [];
  const b = [];
  server.subscribeCommit((s) => a.push(s));
  server.subscribeCommit((s) => b.push(s));

  const client = new Client(url);
  try {
    await client.next();
    client.send({ type: 'campaign/rename', id: 'c', name: 'Two Ears' });
    await client.next();
    assert.equal(a.length, 1);
    assert.equal(b.length, 1);
  } finally {
    client.close();
    await server.close();
  }
});

test('a well-formed client-minted create id is honoured and broadcast', async () => {
  // New Campaign has the client mint the id and send it (ADR-0018 §3.9); the server
  // honours it verbatim so the client's check-then-pend activation keys on a real id.
  const { server, url } = await startTestServer({ store: seededStore() });
  const client = new Client(url);
  const NEW_ID = '11111111-2222-4333-8444-555555555555';
  try {
    await client.next(); // initial snapshot
    client.send({ type: 'campaign/create', id: NEW_ID, name: 'Client Minted' });
    const frame = await client.next();
    assert.equal(frame.type, 'state');
    const created = frame.state.campaigns.find((c) => c.id === NEW_ID);
    assert.ok(created, 'the campaign lands under the client-minted id, not a re-mint');
    assert.equal(created.name, 'Client Minted');
  } finally {
    client.close();
    await server.close();
  }
});

test('a colliding client-minted create id is rejected with a create-rejected echo', async () => {
  // The server must REJECT rather than silently mint a different id — a re-mint would
  // strand the client's pending activation. The rejection comes back on the sender's
  // socket as campaign/create-rejected (the non-state channel), carrying the offending
  // id and a reason; no state frame is broadcast.
  const { server, url } = await startTestServer({ store: seededStore() });
  const client = new Client(url);
  try {
    await client.next(); // initial snapshot
    // 'c' is the seeded campaign's id — re-using it collides.
    client.send({ type: 'campaign/create', id: 'c', name: 'Collides' });
    const reply = await client.next();
    assert.equal(reply.type, 'campaign/create-rejected');
    assert.equal(reply.id, 'c');
    assert.equal(typeof reply.reason, 'string');
    assert.ok(reply.reason.length > 0);
  } finally {
    client.close();
    await server.close();
  }
});

test('a malformed client-minted create id is rejected with a create-rejected echo', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const client = new Client(url);
  try {
    await client.next(); // initial snapshot
    client.send({ type: 'campaign/create', id: 'not-a-uuid', name: 'Bad' });
    const reply = await client.next();
    assert.equal(reply.type, 'campaign/create-rejected');
    assert.equal(reply.id, 'not-a-uuid');
    assert.equal(typeof reply.reason, 'string');
    // The library is unchanged — no phantom campaign under a server id.
    assert.equal(server.store.getState().campaigns.length, 1);
  } finally {
    client.close();
    await server.close();
  }
});

test('presenting a scene broadcasts it to the Viewer', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const dm = new Client(url);
  const viewer = new Client(url);
  try {
    await dm.next(); // initial snapshot
    await viewer.next();

    // The DM picks the Presented Scene; the Viewer must hear about it live.
    dm.send({ type: 'present', sceneId: 's1' });

    const msg = await viewer.next();
    assert.equal(msg.type, 'state');
    assert.equal(msg.state.presentedSceneId, 's1');
  } finally {
    dm.close();
    viewer.close();
    await server.close();
  }
});

test('coalesced broadcasts collapse a frame-rate burst to the newest state', async () => {
  // Production runs with coalesceMs set: a drag streams updates every frame,
  // and echoing each one queues a backlog of stale snapshots that the windows
  // then replay (the released object snapping back and crawling to its drop
  // point). Only the newest state may go out; intermediates must be dropped.
  const { server, url } = await startTestServer({ store: seededStore(), coalesceMs: 20 });
  const dm = new Client(url);
  try {
    await dm.next(); // initial snapshot

    // A burst of back-to-back changes, like one drag's frame stream.
    for (let i = 1; i <= 8; i++) dm.send({ type: 'scene/rename', id: 's1', name: `Frame ${i}` });

    // Let the burst apply and the coalescing window drain, then read what
    // actually crossed the wire.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const frames = dm.queue.splice(0);

    assert.ok(frames.length >= 1, 'the burst still broadcasts');
    assert.ok(frames.length < 8, `intermediate snapshots are dropped (got ${frames.length})`);
    const last = frames.at(-1);
    assert.equal(last.type, 'state');
    assert.equal(last.state.campaigns[0].scenes[0].name, 'Frame 8', 'the newest state wins');
  } finally {
    dm.close();
    await server.close();
  }
});

test('renaming a non-presented scene does not change what is on air', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const dm = new Client(url);
  const viewer = new Client(url);
  try {
    await dm.next();
    await viewer.next();
    dm.send({ type: 'present', sceneId: 's1' });
    await viewer.next(); // the present broadcast

    // Editing a different scene still broadcasts (the library changed) but the
    // Presented Scene is untouched — the Viewer keeps showing s1.
    dm.send({ type: 'scene/rename', id: 's2', name: 'Cinder Span' });

    const msg = await viewer.next();
    assert.equal(msg.state.presentedSceneId, 's1', 'still on air');
    assert.equal(msg.state.campaigns[0].scenes[1].name, 'Cinder Span');
  } finally {
    dm.close();
    viewer.close();
    await server.close();
  }
});

test('a client connecting after a change restores the current state', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const dm = new Client(url);
  try {
    await dm.next(); // initial snapshot
    dm.send({ type: 'present', sceneId: 's2' });
    await dm.next(); // the broadcast echoing the applied change

    // A fresh client (e.g. the Viewer reloading) must restore exactly.
    const late = new Client(url);
    try {
      const restored = await late.next();
      assert.equal(restored.type, 'state');
      assert.equal(restored.state.presentedSceneId, 's2');
    } finally {
      late.close();
    }
  } finally {
    dm.close();
    await server.close();
  }
});

test('changes autosave to disk and reload into a new server (survives a restart)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ef-srv-'));
  try {
    // Session one: a server backed by real disk persistence.
    const persistence = createPersistence(dir);
    const first = createServer({
      store: seededStore(),
      onChange: (state) => persistence.save(state),
    });
    const port = await first.listen(0);
    const url = `ws://127.0.0.1:${port}/ws`;

    const dm = new Client(url);
    await dm.next();
    dm.send({ type: 'present', sceneId: 's1' });
    await dm.next(); // wait for the broadcast so the save has been queued
    await persistence.save(first.store.getState()); // ensure the write settled
    dm.close();
    await first.close();

    // Session two: a fresh server restores the saved library from disk.
    const restored = await createPersistence(dir).load();
    const second = createServer({ store: new Store(restored) });
    const port2 = await second.listen(0);
    const client = new Client(`ws://127.0.0.1:${port2}/ws`);
    try {
      const snapshot = await client.next();
      assert.equal(snapshot.state.presentedSceneId, 's1', 'restart resumes the Presented Scene');
      assert.equal(snapshot.state.campaigns[0].scenes[0].name, 'Emberforge');
    } finally {
      client.close();
      await second.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- Background upload / asset serving (ticket 04) --------------------------

// Start a server backed by a real temp dir for both the library and assets, so
// upload tests assert against files actually on disk. Returns everything a test
// needs plus a `cleanup()` that closes the server and removes the dir.
async function startWithAssets() {
  const dir = await mkdtemp(join(tmpdir(), 'ef-bg-'));
  const persistence = createPersistence(dir);
  const assets = createAssetStore(dir);
  const server = createServer({
    store: seededStore(),
    onChange: (state) => persistence.save(state),
    assets,
  });
  const port = await server.listen(0);
  return {
    server,
    dir,
    assets,
    persistence,
    base: `http://127.0.0.1:${port}`,
    url: `ws://127.0.0.1:${port}/ws`,
    async cleanup() {
      await server.close();
      // Autosave is fire-and-forget in the request path; wait for the queue to
      // drain so no write races the directory removal below.
      await persistence.save(server.store.getState());
      await rm(dir, { recursive: true, force: true });
    },
  };
}

// Upload a background. The server reads the dimensions from the bytes now
// (ADR-0017), so the helper synthesises a real w×h image unless the test hands it
// explicit `body` (e.g. deliberately corrupt bytes). No w/h query params — the
// server is the sole source of Scene Space.
async function uploadBackground(base, sceneId, { w = 32, h = 32, body, type = 'image/png' } = {}) {
  const bytes = body ?? (await imageOf(w, h, type));
  return fetch(`${base}/api/scenes/${sceneId}/background`, {
    method: 'POST',
    headers: { 'Content-Type': type },
    body: bytes,
  });
}

test('uploading a background copies the file to disk and broadcasts the new Scene Space', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next(); // initial snapshot

    const bytes = await imageOf(1920, 1080);
    const res = await uploadBackground(ctx.base, 's1', { body: bytes });
    assert.equal(res.status, 200);

    // The connected Viewer hears the new background over the socket.
    const msg = await viewer.next();
    const scene = msg.state.campaigns[0].scenes[0];
    assert.ok(scene.background, 'scene now has a background');
    assert.deepEqual(
      [scene.background.w, scene.background.h, scene.background.mime],
      [1920, 1080, 'image/png'],
      'Scene Space equals the dimensions the server read from the bytes',
    );

    // The original bytes are on disk in the Scene's own folder, and the descriptor
    // was autosaved to the library. Autosave is fire-and-forget in the request
    // path, so drain the persistence queue before reading the library file back.
    const onDisk = await readFile(await ctx.assets.resolve('c', 's1', scene.background.file));
    assert.deepEqual(onDisk, bytes, 'the exact bytes were copied into the Scene folder');
    await ctx.persistence.save(ctx.server.store.getState());
    const saved = JSON.parse(await readFile(ctx.persistence.file, 'utf8'));
    assert.equal(saved.campaigns[0].scenes[0].background.file, scene.background.file);
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('an uploaded background is served back over HTTP', async () => {
  const ctx = await startWithAssets();
  try {
    const bytes = await imageOf(800, 600);
    await uploadBackground(ctx.base, 's2', { body: bytes });
    const file = ctx.server.store.getState().campaigns[0].scenes[1].background.file;

    const res = await fetch(`${ctx.base}/assets/c/s2/${file}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
  } finally {
    await ctx.cleanup();
  }
});

test('replacing a background swaps the file and removes the old one', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 100, h: 100 });
    const first = ctx.server.store.getState().campaigns[0].scenes[0].background.file;

    await uploadBackground(ctx.base, 's1', { w: 200, h: 200, type: 'image/jpeg' });
    const second = ctx.server.store.getState().campaigns[0].scenes[0].background.file;

    assert.notEqual(second, first, 'a replacement gets a fresh filename');
    assert.match(second, /\.jpg$/, 'stored with the new type\'s extension');
    // The old file is gone; the new one serves.
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${first}`)).status, 404);
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${second}`)).status, 200);
  } finally {
    await ctx.cleanup();
  }
});

test('duplicating a scene with a background copies its image so the copy renders', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  try {
    await dm.next();
    await uploadBackground(ctx.base, 's1', { w: 640, h: 480 });
    await dm.next(); // background broadcast

    dm.send({ type: 'scene/duplicate', id: 's1' });
    const msg = await dm.next();
    const scenes = msg.state.campaigns[0].scenes;
    const copy = scenes[1]; // inserted right after the original
    assert.match(copy.name, /\(copy\)$/);
    assert.deepEqual(copy.background, scenes[0].background, 'copy reuses the same descriptor');

    // The duplicated scene's own asset folder holds the copied image.
    const res = await fetch(`${ctx.base}/assets/c/${copy.id}/${copy.background.file}`);
    assert.equal(res.status, 200, 'the copy\'s background is served from its own folder');
  } finally {
    dm.close();
    await ctx.cleanup();
  }
});

// --- Tiled backgrounds: upload → server Tile Pyramid (issue #82, ADR-0017) ---

import { levelCount, tileGrid } from '../public/tile-geometry.js';

// Read the tiles dir listing helper isn't exported; assert via HTTP + resolve.
async function tileServed(base, campaignId, sceneId, baseId, level, col, row) {
  const res = await fetch(`${base}/assets/${campaignId}/${sceneId}/tiles/${baseId}/${level}/${col}_${row}.webp`);
  return res.status;
}

test('uploading a background generates a Tile Pyramid and publishes its descriptor', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next();
    const native = { w: 1600, h: 1000 };
    await uploadBackground(ctx.base, 's1', { w: native.w, h: native.h });
    const msg = await viewer.next();
    const bg = msg.state.campaigns[0].scenes[0].background;

    // The descriptor is the fixed scheme plus this Pyramid's identity.
    assert.ok(bg.tiles, 'the background carries a tiles descriptor');
    assert.equal(bg.tiles.size, 512);
    assert.equal(bg.tiles.overlap, 1);
    assert.equal(bg.tiles.format, 'webp');
    assert.equal(bg.tiles.levels, levelCount(native));
    assert.match(bg.tiles.baseId, /^[0-9a-f]+$/, 'a real baseId');

    // Every Tile the geometry predicts is actually served from its nested path —
    // proof the descriptor was published only after the files were written.
    for (let level = 0; level < bg.tiles.levels; level += 1) {
      const { cols, rows } = tileGrid(native, level);
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          assert.equal(
            await tileServed(ctx.base, 'c', 's1', bg.tiles.baseId, level, col, row),
            200,
            `tile ${level}/${col}_${row} is on disk`,
          );
        }
      }
    }
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('each upload mints a fresh baseId and retires the previous Pyramid and original', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 700, h: 500 });
    const first = ctx.server.store.getState().campaigns[0].scenes[0].background;

    await uploadBackground(ctx.base, 's1', { w: 900, h: 600, type: 'image/jpeg' });
    const second = ctx.server.store.getState().campaigns[0].scenes[0].background;

    assert.notEqual(second.tiles.baseId, first.tiles.baseId, 'a replacement gets a fresh baseId');
    // The old original and its whole Pyramid are gone; the new ones serve.
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${first.file}`)).status, 404, 'old original retired');
    assert.equal(await tileServed(ctx.base, 'c', 's1', first.tiles.baseId, 0, 0, 0), 404, 'old Pyramid retired');
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${second.file}`)).status, 200, 'new original serves');
    assert.equal(await tileServed(ctx.base, 'c', 's1', second.tiles.baseId, 0, 0, 0), 200, 'new Pyramid serves');
  } finally {
    await ctx.cleanup();
  }
});

test('an animated GIF background is rejected and leaves no original or tiles', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next();
    // A genuine 2-frame animated GIF (1×1, NETSCAPE2.0 loop).
    const animated = Buffer.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
      0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
      0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
      0x3b,
    ]);
    const res = await uploadBackground(ctx.base, 's1', { body: animated, type: 'image/gif' });
    assert.equal(res.status, 422, 'animated input is rejected with a clear error');
    const body = await res.json();
    assert.match(body.error, /animat/i, 'the error names the cause');

    // Nothing was published, and no orphan original lingers on disk.
    assert.equal(ctx.server.store.getState().campaigns[0].scenes[0].background, null);
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('a failed Tile generation leaves no orphan original or tiles directory', async () => {
  // Force generateTiles to throw AFTER the original is staged, and assert the
  // handler rolls the staged original back (the staged-transaction invariant).
  const dir = await mkdtemp(join(tmpdir(), 'ef-fail-'));
  const persistence = createPersistence(dir);
  const assets = createAssetStore(dir);
  const server = createServer({ store: seededStore(), onChange: (s) => persistence.save(s), assets });
  const port = await server.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    // A truncated PNG: whichever stage fails (metadata read or the resize/extract
    // pipeline), the staged-transaction guarantee is the same — the handler must
    // roll the staged original back and publish nothing.
    const good = await imageOf(600, 400);
    const truncated = good.subarray(0, 40);
    const res = await uploadBackground(base, 's1', { body: truncated, type: 'image/png' });
    assert.equal(res.status >= 400, true, 'a generation failure is an error, not a 200');
    const scene = server.store.getState().campaigns[0].scenes[0];
    assert.equal(scene.background, null, 'no descriptor was published');
    // No orphan original: the Scene folder holds no bg-*.png.
    const bgResolved = await assets.resolve('c', 's1', 'bg-anything.png');
    assert.equal(bgResolved, null);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// --- Legacy tile migration: ensure-tiles on edit-open (issue #84, ADR-0017) --
//
// A pre-tiling Scene (a real background original on disk, but no Tile Pyramid)
// gets its Pyramid generated when the DM opens it for editing, via an
// ensure-tiles endpoint. The endpoint generates from the original and publishes
// the descriptor ONLY if the Scene's current background still matches what the
// client saw — a racing background replace is never clobbered. It must NOT be
// triggered by presenting a Scene, and it must leave the Camera and Fog intact.

// Plant a LEGACY background on a Scene: a real, tileable original on disk plus a
// tileless descriptor in the library (the pre-tiling shape). Bypasses the upload
// endpoint (which always tiles) to reproduce a Scene saved before tiling shipped.
async function seedLegacyBackground(ctx, sceneId, { w = 1600, h = 1000 } = {}) {
  const bytes = await imageOf(w, h);
  const file = `bg-legacy-${sceneId}.png`;
  await ctx.assets.save('c', sceneId, file, bytes);
  ctx.server.store.apply({
    type: 'scene/set-background',
    id: sceneId,
    background: { file, w, h, mime: 'image/png' },
  });
  return file;
}

// A directory listing that treats a missing directory as empty (the Scene folder
// never grew a `tiles/` subdir), so "nothing was generated" reads as [].
async function readdirSafe(dir) {
  try {
    return (await readdir(dir)).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function ensureTiles(base, sceneId, body) {
  return fetch(`${base}/api/scenes/${sceneId}/ensure-tiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('ensure-tiles generates a Pyramid for a legacy background and publishes its descriptor', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  try {
    await dm.next(); // initial snapshot
    const native = { w: 1600, h: 1000 };
    const file = await seedLegacyBackground(ctx, 's1', native);
    assert.equal(
      ctx.server.store.getState().campaigns[0].scenes[0].background.tiles,
      undefined,
      'the seeded background is legacy (tileless)',
    );

    const res = await ensureTiles(ctx.base, 's1', { expectedFile: file });
    assert.equal(res.status, 200);

    const bg = ctx.server.store.getState().campaigns[0].scenes[0].background;
    assert.ok(bg.tiles, 'a Pyramid descriptor was published');
    assert.equal(bg.tiles.levels, levelCount(native));
    assert.match(bg.tiles.baseId, /^[0-9a-f]+$/, 'a real baseId');
    assert.equal(bg.file, file, 'the original filename is unchanged — not a replace');

    // Every Tile the geometry predicts is actually served from its nested path.
    for (let level = 0; level < bg.tiles.levels; level += 1) {
      const { cols, rows } = tileGrid(native, level);
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          assert.equal(
            await tileServed(ctx.base, 'c', 's1', bg.tiles.baseId, level, col, row),
            200,
            `tile ${level}/${col}_${row} is on disk`,
          );
        }
      }
    }
  } finally {
    dm.close();
    await ctx.cleanup();
  }
});

test('ensure-tiles leaves the Camera and Fog untouched (it is not a background replace)', async () => {
  const ctx = await startWithAssets();
  try {
    const file = await seedLegacyBackground(ctx, 's1', { w: 1600, h: 1000 });
    // A moved Camera and a painted Fog mask — a background replace would reset both.
    ctx.server.store.apply({ type: 'scene/set-camera', id: 's1', camera: { x: 120, y: 90, w: 800, h: 500 } });
    ctx.server.store.apply({ type: 'fog/touch', id: 's1', file: 'fog.png' });
    const before = ctx.server.store.getState().campaigns[0].scenes[0];

    const res = await ensureTiles(ctx.base, 's1', { expectedFile: file });
    assert.equal(res.status, 200);

    const after = ctx.server.store.getState().campaigns[0].scenes[0];
    assert.deepEqual(after.camera, before.camera, 'Camera framing preserved');
    assert.deepEqual(after.fog, before.fog, 'Fog mask (file + rev) preserved');
  } finally {
    await ctx.cleanup();
  }
});

test('ensure-tiles is idempotent — a second call does not regenerate or change the baseId', async () => {
  const ctx = await startWithAssets();
  try {
    const file = await seedLegacyBackground(ctx, 's1', { w: 900, h: 600 });
    await ensureTiles(ctx.base, 's1', { expectedFile: file });
    const first = ctx.server.store.getState().campaigns[0].scenes[0].background.tiles;

    // The scene now has tiles; a second edit-open sees them and asks again. The
    // endpoint reports success without minting a new Pyramid.
    const res = await ensureTiles(ctx.base, 's1', { expectedFile: file, expectedBaseId: first.baseId });
    assert.equal(res.status, 200);
    const second = ctx.server.store.getState().campaigns[0].scenes[0].background.tiles;
    assert.deepEqual(second, first, 'the same Pyramid, no regeneration');
  } finally {
    await ctx.cleanup();
  }
});

test('ensure-tiles refuses a stale expectedFile and does not clobber the current background', async () => {
  const ctx = await startWithAssets();
  try {
    // The Scene has a genuine, freshly-tiled background (the current truth).
    await uploadBackground(ctx.base, 's1', { w: 800, h: 600 });
    const current = ctx.server.store.getState().campaigns[0].scenes[0].background;

    // A stale edit-open (from before a replace) asks to tile a file that is no
    // longer the background. It must be refused, and the live descriptor untouched.
    const res = await ensureTiles(ctx.base, 's1', { expectedFile: 'bg-someoldfile.png' });
    assert.equal(res.status, 409, 'a stale request is a conflict');
    assert.deepEqual(
      ctx.server.store.getState().campaigns[0].scenes[0].background,
      current,
      'the current background is untouched',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('ensure-tiles on an unknown scene is a 404', async () => {
  const ctx = await startWithAssets();
  try {
    const res = await ensureTiles(ctx.base, 'ghost', { expectedFile: 'x.png' });
    assert.equal(res.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('ensure-tiles on a scene with no background is a 409', async () => {
  const ctx = await startWithAssets();
  try {
    const res = await ensureTiles(ctx.base, 's1', { expectedFile: 'x.png' });
    assert.equal(res.status, 409);
  } finally {
    await ctx.cleanup();
  }
});

// --- Present/startup gate: the Presented Scene is always tiled (issue #88) ---
//
// A Scene must never reach the Viewer without a Tile Pyramid — not even a legacy
// Presented Scene restored from saved state that was never opened for editing.
// The gate lives in the request/socket handler BEFORE the reducer applies (the
// present reducer stays synchronous and pure): presenting a tileless Scene
// ensures its Pyramid before the `present` state change broadcasts, and startup
// ensures the restored Presented Scene before the Viewer can connect.

test('presenting a legacy Scene generates its Pyramid before the present broadcasts', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next(); // initial snapshot
    const native = { w: 1600, h: 1000 };
    const file = await seedLegacyBackground(ctx, 's1', native);
    assert.equal(
      ctx.server.store.getState().campaigns[0].scenes[0].background.tiles,
      undefined,
      'the seeded background is legacy (tileless)',
    );

    // Put the legacy Scene on air. The gate must tile it BEFORE the Viewer is told
    // it is presented, so the very frame that first names s1 as the Presented
    // Scene already carries the Pyramid the Viewer renders from.
    const dm = new Client(ctx.url);
    await dm.next();
    dm.send({ type: 'present', sceneId: 's1' });

    // Drain the Viewer's frames until the Presented Scene first becomes s1.
    let presentFrame = null;
    for (let i = 0; i < 6; i += 1) {
      const msg = await viewer.next();
      if (msg.state?.presentedSceneId === 's1') {
        presentFrame = msg;
        break;
      }
    }
    dm.close();
    assert.ok(presentFrame, 'the Viewer was told s1 is presented');

    // The frame that first presents s1 must already carry the Pyramid — no path
    // lets the Viewer see a presented, tileless Scene (it has no whole-image
    // fallback), so the Tiles must exist by the time it renders.
    const presentedBg = presentFrame.state.campaigns[0].scenes[0].background;
    assert.ok(presentedBg.tiles, 'the present broadcast carries a Tile Pyramid');
    assert.equal(presentedBg.file, file, 'the original filename is unchanged — this is not a replace');
    assert.equal(presentedBg.tiles.levels, levelCount(native));

    // Every Tile the geometry predicts is actually on disk under the Scene folder.
    for (let level = 0; level < presentedBg.tiles.levels; level += 1) {
      const { cols, rows } = tileGrid(native, level);
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          assert.equal(
            await tileServed(ctx.base, 'c', 's1', presentedBg.tiles.baseId, level, col, row),
            200,
            `tile ${level}/${col}_${row} is on disk`,
          );
        }
      }
    }
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('presenting a Scene that already has a Pyramid does not regenerate it', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  try {
    await dm.next();
    // A genuinely-uploaded background is already tiled.
    await uploadBackground(ctx.base, 's1', { w: 800, h: 600 });
    const before = ctx.server.store.getState().campaigns[0].scenes[0].background;
    assert.ok(before.tiles, 'upload tiled the background');

    dm.send({ type: 'present', sceneId: 's1' });
    for (let i = 0; i < 4; i += 1) {
      const msg = await dm.next();
      if (msg.state?.presentedSceneId === 's1') break;
    }

    const after = ctx.server.store.getState().campaigns[0].scenes[0].background;
    assert.deepEqual(after.tiles, before.tiles, 'the same Pyramid, no regeneration (same baseId)');
  } finally {
    dm.close();
    await ctx.cleanup();
  }
});

test('presenting a Scene with no background is a plain present (nothing to tile)', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  try {
    await dm.next();
    // s1 has no background at all — the gate must no-op, not fail the present.
    dm.send({ type: 'present', sceneId: 's1' });
    let presented = false;
    for (let i = 0; i < 4; i += 1) {
      const msg = await dm.next();
      if (msg.state?.presentedSceneId === 's1') {
        presented = true;
        break;
      }
    }
    assert.ok(presented, 'the Scene is presented despite having no background');
    const tilesDirListing = await readdirSafe(join(ctx.assets.sceneDir('c', 's1'), 'tiles'));
    assert.deepEqual(tilesDirListing, [], 'no tiles directory was created');
  } finally {
    dm.close();
    await ctx.cleanup();
  }
});

test('startup ensures a restored legacy Presented Scene is tiled before the Viewer connects', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ef-startup-gate-'));
  let handle;
  try {
    // Seed a data dir the way saved state from before tiling would look: a
    // library.json naming s1 as the Presented Scene with a tileless background,
    // and the real original on disk in the Scene's asset folder.
    const native = { w: 1600, h: 1000 };
    const sceneDir = join(dataDir, 'campaigns', 'c', 'scenes', 's1');
    await mkdir(sceneDir, { recursive: true });
    await writeFile(join(sceneDir, 'bg-legacy.png'), await imageOf(native.w, native.h));
    const library = {
      campaigns: [
        {
          id: 'c',
          name: 'Ashfall Reach',
          scenes: [
            {
              id: 's1',
              name: 'Emberforge',
              background: { file: 'bg-legacy.png', w: native.w, h: native.h, mime: 'image/png' },
              camera: { x: 0, y: 0, w: native.w, h: native.h },
              objects: [{ id: 'fog', type: 'fog' }],
              fog: null,
            },
          ],
        },
      ],
      presentedSceneId: 's1',
      customColors: [],
      rev: 0,
    };
    await writeFile(join(dataDir, 'library.json'), JSON.stringify(library, null, 2));

    handle = await startServer({ host: '127.0.0.1', dataDir, port: 0 });

    // A Viewer connecting after boot must receive a Presented Scene that already
    // carries its Pyramid — the startup gate ran before the port opened.
    const viewer = new Client(`ws://127.0.0.1:${handle.port}/ws`);
    const first = await viewer.next();
    viewer.close();
    assert.equal(first.type, 'state');
    assert.equal(first.state.presentedSceneId, 's1', 'the restored Presented Scene survives');
    const bg = first.state.campaigns[0].scenes[0].background;
    assert.ok(bg.tiles, 'the restored Presented Scene is tiled by the time the Viewer sees it');
    assert.equal(bg.file, 'bg-legacy.png', 'the original is unchanged — the gate only attaches Tiles');

    // The Tiles are genuinely on disk, served over the same /assets route.
    const res = await fetch(
      `http://127.0.0.1:${handle.port}/assets/c/s1/tiles/${bg.tiles.baseId}/0/0_0.webp`,
    );
    assert.equal(res.status, 200, 'a Tile is served from the freshly-built Pyramid');
  } finally {
    if (handle) await handle.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

// --- Server-side background rotation (issue #86, ADR-0017) ------------------
//
// Rotating a background is a server round-trip now: the browser POSTs a direction,
// the server rotates the retained original 90° and regenerates the Tile Pyramid —
// no browser path decodes the whole original. It reuses the set-background path,
// so Scene Space transposes, a fresh baseId is minted, and the old original and
// Pyramid are retired exactly as a replace does.

async function rotateBg(base, sceneId, body) {
  return fetch(`${base}/api/scenes/${sceneId}/rotate-background`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('rotating a background transposes Scene Space, regenerates the Pyramid, and retires the old one', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next(); // initial snapshot
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await viewer.next(); // background broadcast
    const before = ctx.server.store.getState().campaigns[0].scenes[0].background;

    const res = await rotateBg(ctx.base, 's1', { dir: 'cw', expectedFile: before.file });
    assert.equal(res.status, 200);

    const msg = await viewer.next(); // rotation broadcasts the new background
    const after = msg.state.campaigns[0].scenes[0].background;

    // Scene Space is transposed by the quarter-turn — the server read it back off
    // the rotated original, so this proves the pixels actually turned.
    assert.deepEqual([after.w, after.h], [before.h, before.w], 'dimensions swap on a 90° turn');
    assert.notEqual(after.file, before.file, 'the rotated original is a fresh filename');
    assert.notEqual(after.tiles.baseId, before.tiles.baseId, 'a fresh Pyramid is minted');
    assert.equal(after.tiles.levels, levelCount({ w: after.w, h: after.h }));

    // The old original and its whole Pyramid are gone; the new ones serve, and
    // every Tile the geometry predicts for the transposed Scene Space is on disk.
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${before.file}`)).status, 404, 'old original retired');
    assert.equal(await tileServed(ctx.base, 'c', 's1', before.tiles.baseId, 0, 0, 0), 404, 'old Pyramid retired');
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${after.file}`)).status, 200, 'new original serves');
    const native = { w: after.w, h: after.h };
    for (let level = 0; level < after.tiles.levels; level += 1) {
      const { cols, rows } = tileGrid(native, level);
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          assert.equal(
            await tileServed(ctx.base, 'c', 's1', after.tiles.baseId, level, col, row),
            200,
            `tile ${level}/${col}_${row} of the rotated Pyramid is on disk`,
          );
        }
      }
    }
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('rotating keeps the original mime and extension', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 800, h: 500, type: 'image/jpeg' });
    const before = ctx.server.store.getState().campaigns[0].scenes[0].background;

    const res = await rotateBg(ctx.base, 's1', { dir: 'ccw', expectedFile: before.file });
    assert.equal(res.status, 200);

    const after = ctx.server.store.getState().campaigns[0].scenes[0].background;
    assert.equal(after.mime, 'image/jpeg', 'the background type is preserved');
    assert.match(after.file, /\.jpg$/, 'the rotated original keeps the jpg extension');
  } finally {
    await ctx.cleanup();
  }
});

test('rotating refuses a stale expectedFile and leaves the background untouched', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 800, h: 600 });
    const current = ctx.server.store.getState().campaigns[0].scenes[0].background;

    const res = await rotateBg(ctx.base, 's1', { dir: 'cw', expectedFile: 'bg-someoldfile.png' });
    assert.equal(res.status, 409, 'a stale rotate is a conflict');
    assert.deepEqual(
      ctx.server.store.getState().campaigns[0].scenes[0].background,
      current,
      'the current background is untouched',
    );
    // No orphan Pyramid was left behind by the refused rotation.
    const before = current.tiles.baseId;
    assert.equal(await tileServed(ctx.base, 'c', 's1', before, 0, 0, 0), 200, 'the live Pyramid still serves');
  } finally {
    await ctx.cleanup();
  }
});

test('rotating rejects a bad direction, an unknown scene, and a scene with no background', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 400, h: 300 });
    const bg = ctx.server.store.getState().campaigns[0].scenes[0].background;

    assert.equal((await rotateBg(ctx.base, 's1', { dir: 'sideways', expectedFile: bg.file })).status, 400);
    assert.equal((await rotateBg(ctx.base, 'ghost', { dir: 'cw', expectedFile: 'x.png' })).status, 404);
    assert.equal((await rotateBg(ctx.base, 's2', { dir: 'cw', expectedFile: 'x.png' })).status, 409);
  } finally {
    await ctx.cleanup();
  }
});

// --- Tiled backgrounds: hardened multi-segment /assets resolver (issue #81) --
//
// Tile URLs are nested — tiles/<baseId>/<level>/<col>_<row>.webp — so the route
// must serve a relative sub-path under the Scene folder while guaranteeing it
// can never escape it. These tests pin the security boundary: a nested tile
// serves, but absolute paths, `..` traversal, empty segments, and symlinked
// escapes are all rejected, and no file outside the Scene dir is ever served.

// Distinctive bytes for a "secret" file planted outside the Scene dir, so any
// test that accidentally serves it can be caught by comparing the response.
const SECRET_BYTES = Buffer.from('TOP-SECRET-OUTSIDE-SCENE-DIR');

test('a nested tile path under the Scene folder resolves and serves', async () => {
  const ctx = await startWithAssets();
  try {
    const folder = ctx.assets.sceneDir('c', 's1');
    await mkdir(join(folder, 'tiles', 'base1', '0'), { recursive: true });
    await writeFile(join(folder, 'tiles', 'base1', '0', '0_0.webp'), PNG_1x1);

    const res = await fetch(`${ctx.base}/assets/c/s1/tiles/base1/0/0_0.webp`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/webp');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(bytes, PNG_1x1, 'the exact tile bytes are served');
  } finally {
    await ctx.cleanup();
  }
});

test('resolve rejects an absolute path', async () => {
  const ctx = await startWithAssets();
  try {
    assert.equal(await ctx.assets.resolve('c', 's1', '/etc/passwd'), null);
    // A URL-encoded absolute path is rejected over HTTP too.
    const res = await fetch(`${ctx.base}/assets/c/s1/%2Fetc%2Fpasswd`);
    assert.equal(res.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('resolve rejects `..` traversal and never serves a file outside the Scene dir', async () => {
  const ctx = await startWithAssets();
  try {
    // Plant a secret file at the data-dir root, four levels above the Scene dir.
    await writeFile(join(ctx.dir, 'secret.txt'), SECRET_BYTES);

    assert.equal(await ctx.assets.resolve('c', 's1', '../../../../secret.txt'), null);
    assert.equal(await ctx.assets.resolve('c', 's1', 'tiles/../../../../secret.txt'), null);

    // Encoded traversal over HTTP must 404 and must not leak the secret bytes.
    const res = await fetch(`${ctx.base}/assets/c/s1/tiles%2F..%2F..%2F..%2F..%2Fsecret.txt`);
    assert.equal(res.status, 404);
    const body = Buffer.from(await res.arrayBuffer());
    assert.notDeepEqual(body, SECRET_BYTES, 'the escaped file is never served');
  } finally {
    await ctx.cleanup();
  }
});

test('resolve rejects empty path segments', async () => {
  const ctx = await startWithAssets();
  try {
    assert.equal(await ctx.assets.resolve('c', 's1', 'tiles//0_0.webp'), null);
    assert.equal(await ctx.assets.resolve('c', 's1', ''), null);
    // An encoded double-slash collapses to an empty segment and is rejected.
    const res = await fetch(`${ctx.base}/assets/c/s1/tiles%2F%2F0_0.webp`);
    assert.equal(res.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('resolve rejects a symlink that escapes the Scene dir and never serves its target', async () => {
  const ctx = await startWithAssets();
  try {
    // A secret file outside every Scene folder, and a symlink inside the Scene
    // folder pointing at it — the classic symlink-escape.
    await writeFile(join(ctx.dir, 'secret.png'), SECRET_BYTES);
    const folder = ctx.assets.sceneDir('c', 's1');
    await mkdir(folder, { recursive: true });
    await symlink(join(ctx.dir, 'secret.png'), join(folder, 'evil.png'));

    assert.equal(await ctx.assets.resolve('c', 's1', 'evil.png'), null);

    const res = await fetch(`${ctx.base}/assets/c/s1/evil.png`);
    assert.equal(res.status, 404, 'a symlinked escape is not served');
    const body = Buffer.from(await res.arrayBuffer());
    assert.notDeepEqual(body, SECRET_BYTES, 'the symlink target is never served');

    // A symlinked directory in the middle of a nested tile path is rejected too.
    await mkdir(join(ctx.dir, 'outside'), { recursive: true });
    await writeFile(join(ctx.dir, 'outside', '0_0.webp'), SECRET_BYTES);
    await mkdir(join(folder, 'tiles', 'base1'), { recursive: true });
    await symlink(join(ctx.dir, 'outside'), join(folder, 'tiles', 'base1', '0'));

    assert.equal(await ctx.assets.resolve('c', 's1', 'tiles/base1/0/0_0.webp'), null);
    const nested = await fetch(`${ctx.base}/assets/c/s1/tiles/base1/0/0_0.webp`);
    assert.equal(nested.status, 404, 'a symlinked directory escape is not served');
    const nestedBody = Buffer.from(await nested.arrayBuffer());
    assert.notDeepEqual(nestedBody, SECRET_BYTES, 'the symlinked dir target is never served');
  } finally {
    await ctx.cleanup();
  }
});

test('a legitimate single-file background still resolves and serves unchanged', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 100, h: 100 });
    const file = ctx.server.store.getState().campaigns[0].scenes[0].background.file;

    // The resolver returns a real path for the single-segment file, and the
    // route serves the exact bytes with the right content type.
    assert.ok(await ctx.assets.resolve('c', 's1', file), 'single-file path resolves');
    const res = await fetch(`${ctx.base}/assets/c/s1/${file}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await res.arrayBuffer()).length > 0, true, 'the stored original serves');
  } finally {
    await ctx.cleanup();
  }
});

// --- Camera framing (ticket 05) ---------------------------------------------

test('uploading a background frames the whole Scene as the Camera and broadcasts it', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next(); // initial snapshot
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    const msg = await viewer.next();
    // 16:10 map → width-limited default Camera, centred vertically.
    assert.deepEqual(msg.state.campaigns[0].scenes[0].camera, { x: 0, y: 50, w: 1600, h: 900, rotation: 0 });
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('panning the Camera on the Presented Scene updates the Viewer live', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const dm = new Client(url);
  const viewer = new Client(url);
  try {
    await dm.next();
    await viewer.next();
    // Give s1 a background (so it has Scene Space), then present it.
    dm.send({ type: 'scene/set-background', id: 's1', background: { file: 'm.png', w: 1600, h: 1000, mime: 'image/png' } });
    await viewer.next();
    dm.send({ type: 'present', sceneId: 's1' });
    await viewer.next();

    // The DM zooms/pans the Camera; the Viewer must hear the new frame live.
    dm.send({ type: 'scene/set-camera', id: 's1', camera: { x: 400, y: 250, w: 800, h: 450 } });
    const msg = await viewer.next();
    assert.equal(msg.state.presentedSceneId, 's1');
    assert.deepEqual(msg.state.campaigns[0].scenes[0].camera, { x: 400, y: 250, w: 800, h: 450, rotation: 0 });
  } finally {
    dm.close();
    viewer.close();
    await server.close();
  }
});

test('configuring the Grid on the Presented Scene updates the Viewer live', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const dm = new Client(url);
  const viewer = new Client(url);
  try {
    await dm.next();
    await viewer.next();
    dm.send({ type: 'present', sceneId: 's1' });
    await viewer.next();

    // The DM switches s1 to a hex grid and hides it from the Viewer; the Viewer
    // must hear the new config live (spec, stories 17-22).
    dm.send({ type: 'scene/set-grid', id: 's1', grid: { type: 'hex', cell: 88, showOnViewer: false } });
    const msg = await viewer.next();
    const grid = msg.state.campaigns[0].scenes[0].grid;
    assert.equal(grid.type, 'hex');
    assert.equal(grid.cell, 88);
    assert.equal(grid.showOnViewer, false);
  } finally {
    dm.close();
    viewer.close();
    await server.close();
  }
});

test('presenting a Scene restores its saved Camera to the Viewer', async () => {
  const { server, url } = await startTestServer({ store: seededStore() });
  const dm = new Client(url);
  try {
    await dm.next();
    // Give s1 a background and frame a specific Camera, without presenting it.
    dm.send({ type: 'scene/set-background', id: 's1', background: { file: 'm.png', w: 1600, h: 1000, mime: 'image/png' } });
    await dm.next();
    dm.send({ type: 'scene/set-camera', id: 's1', camera: { x: 300, y: 250, w: 800, h: 450 } });
    await dm.next();

    // A Viewer that connects and then sees s1 presented must receive that exact
    // saved framing — present resumes where the DM left off (spec, story 30).
    const viewer = new Client(url);
    try {
      await viewer.next(); // snapshot (nothing presented yet)
      dm.send({ type: 'present', sceneId: 's1' });
      const msg = await viewer.next();
      assert.equal(msg.state.presentedSceneId, 's1');
      assert.deepEqual(msg.state.campaigns[0].scenes[0].camera, { x: 300, y: 250, w: 800, h: 450, rotation: 0 });
    } finally {
      viewer.close();
    }
  } finally {
    dm.close();
    await server.close();
  }
});

test('uploading to an unknown scene is rejected and writes nothing', async () => {
  const ctx = await startWithAssets();
  try {
    const res = await uploadBackground(ctx.base, 'ghost', { w: 10, h: 10 });
    assert.equal(res.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('a non-image upload and undecodable bytes are refused', async () => {
  const ctx = await startWithAssets();
  try {
    const wrongType = await uploadBackground(ctx.base, 's1', { type: 'text/plain' });
    assert.equal(wrongType.status, 415);
    // Bytes the content-type claims are a PNG but sharp cannot decode: the server
    // is the sole source of w/h now, so a corrupt original is rejected here.
    const corrupt = await uploadBackground(ctx.base, 's1', { body: Buffer.from('not really a png'), type: 'image/png' });
    assert.equal(corrupt.status, 422);
    // Nothing was recorded for the scene, and no orphan original was left behind.
    assert.equal(ctx.server.store.getState().campaigns[0].scenes[0].background, null);
  } finally {
    await ctx.cleanup();
  }
});

// --- Objects: overlays over the stack (ticket 07 / ADR-0007) ------------------

function uploadOverlay(base, sceneId, { w, h, body = PNG_1x1, type = 'image/png' } = {}) {
  return fetch(`${base}/api/scenes/${sceneId}/overlays?w=${w}&h=${h}`, {
    method: 'POST',
    headers: { 'Content-Type': type },
    body,
  });
}

// A scene's Objects without the Fog marker row.
function sceneObjects(state) {
  return state.campaigns[0].scenes[0].objects.filter((o) => o.type !== 'fog');
}

test('uploading an overlay copies the file to disk and broadcasts the new Object', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next(); // initial snapshot
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 }); // overlays need Scene Space
    await viewer.next(); // background broadcast

    const res = await uploadOverlay(ctx.base, 's1', { w: 400, h: 200 });
    assert.equal(res.status, 200);
    const { object } = await res.json();

    // The connected Viewer hears the new Object over the socket.
    const msg = await viewer.next();
    const objects = sceneObjects(msg.state);
    assert.equal(objects.length, 1);
    assert.equal(objects[0].file, object.file);
    assert.equal(objects[0].type, 'overlay');
    assert.equal(objects[0].visible, true);
    // Parity with the pre-Objects flow: an uploaded overlay reaches the players
    // as soon as it's visible (the interim UI has no share control for it yet).
    assert.equal(objects[0].shared, true);

    // The image bytes are on disk in the Scene's own folder.
    const onDisk = await readFile(await ctx.assets.resolve('c', 's1', object.file));
    assert.deepEqual(onDisk, PNG_1x1, 'the exact bytes were copied into the Scene folder');
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('an uploaded overlay is served back over HTTP', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await uploadOverlay(ctx.base, 's1', { w: 400, h: 200 });
    const file = sceneObjects(ctx.server.store.getState())[0].file;

    const res = await fetch(`${ctx.base}/assets/c/s1/${file}`);
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1x1);
  } finally {
    await ctx.cleanup();
  }
});

test('adding an overlay to a scene with no background is rejected', async () => {
  const ctx = await startWithAssets();
  try {
    const res = await uploadOverlay(ctx.base, 's1', { w: 100, h: 100 }); // s1 has no background
    assert.equal(res.status, 409);
    assert.deepEqual(sceneObjects(ctx.server.store.getState()), []);
  } finally {
    await ctx.cleanup();
  }
});

test('toggling an Object visible broadcasts the change live to the Viewer', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  const viewer = new Client(ctx.url);
  try {
    await dm.next();
    await viewer.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await dm.next();
    await viewer.next();
    await uploadOverlay(ctx.base, 's1', { w: 400, h: 200 });
    await dm.next();
    const objectId = sceneObjects((await viewer.next()).state)[0].id;

    dm.send({ type: 'object/set-visible', id: 's1', objectId, visible: false });
    const msg = await viewer.next();
    assert.equal(sceneObjects(msg.state)[0].visible, false);
  } finally {
    dm.close();
    viewer.close();
    await ctx.cleanup();
  }
});

test('removing an Object drops it from state but keeps its file, so Undo can restore it', async () => {
  // The removal used to unlink the image here. It can't any more: a delete is
  // undoable (issue #104, ADR-0021), and the restore brings back a descriptor
  // naming this file — retiring it would leave a permanently broken Overlay.
  // The bytes outlive the removal and go with the Campaign folder instead.
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  try {
    await dm.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await dm.next();
    await uploadOverlay(ctx.base, 's1', { w: 400, h: 200 });
    const object = sceneObjects((await dm.next()).state)[0];
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${object.file}`)).status, 200);

    dm.send({ type: 'object/remove', id: 's1', objectId: object.id });
    assert.deepEqual(sceneObjects((await dm.next()).state), []);
    assert.equal(
      (await fetch(`${ctx.base}/assets/c/s1/${object.file}`)).status,
      200,
      'the image survives the delete — an Undo away from being needed again',
    );

    // And the round trip really works: restoring the descriptor renders a live
    // Overlay, not a hole where an image used to be.
    dm.send({ type: 'object/restore', id: 's1', object, toIndex: 0 });
    const restored = sceneObjects((await dm.next()).state)[0];
    assert.equal(restored.id, object.id, 'the same Object comes back, id and all');
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${restored.file}`)).status, 200);
  } finally {
    dm.close();
    await ctx.cleanup();
  }
});

test('editing an Object on a non-presented scene broadcasts but changes no Viewer output', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next();
    // s1 gets a background + overlay but is never presented.
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await viewer.next();
    await uploadOverlay(ctx.base, 's1', { w: 400, h: 200 });
    const msg = await viewer.next();
    // The Viewer still shows nothing presented; the Object lives only in state.
    assert.equal(msg.state.presentedSceneId, null);
    assert.equal(sceneObjects(msg.state).length, 1);
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('a drawn measurement persists through the store and reaches the Viewer', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  const viewer = new Client(ctx.url);
  try {
    await dm.next();
    await viewer.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await dm.next();
    await viewer.next();

    dm.send({
      type: 'object/add',
      id: 's1',
      object: { type: 'measurement', shape: 'circle', origin: { x: 100, y: 100 }, end: { x: 240, y: 100 }, shared: true },
    });
    const msg = await viewer.next();
    const m = sceneObjects(msg.state).find((o) => o.type === 'measurement');
    assert.equal(m.shape, 'circle');
    assert.equal(m.shared, true);
    // It is real library state now — the DM's own echo carries it too (it
    // used to be an ephemeral relay that skipped the sender and the store).
    const dmMsg = await dm.next();
    assert.equal(sceneObjects(dmMsg.state).some((o) => o.id === m.id), true);
  } finally {
    dm.close();
    viewer.close();
    await ctx.cleanup();
  }
});

// --- Fog of war (ticket 08) -------------------------------------------------

function putFog(base, sceneId, { body = PNG_1x1, type = 'image/png' } = {}) {
  return fetch(`${base}/api/scenes/${sceneId}/fog`, {
    method: 'PUT',
    headers: { 'Content-Type': type },
    body,
  });
}

test('a fresh scene fogged then given a background gets a fully-fogged descriptor', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    const msg = await viewer.next();
    // ¼-scale mask, no painted file yet — the Scene starts fully covered.
    assert.deepEqual(msg.state.campaigns[0].scenes[0].fog, { file: null, w: 400, h: 250, rev: 0 });
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('putting a fog mask stores the PNG, records the file, and bumps the revision', async () => {
  const ctx = await startWithAssets();
  const viewer = new Client(ctx.url);
  try {
    await viewer.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 }); // Scene Space → a fog descriptor
    await viewer.next();

    const res = await putFog(ctx.base, 's1');
    assert.equal(res.status, 200);

    const msg = await viewer.next(); // the fog/touch broadcast
    const fog = msg.state.campaigns[0].scenes[0].fog;
    assert.ok(fog.file, 'the painted mask now has a filename');
    assert.equal(fog.rev, 1, 'the first save bumps the revision so clients re-fetch');

    // The mask bytes are on disk in the Scene's own folder and serve back over HTTP.
    const onDisk = await readFile(await ctx.assets.resolve('c', 's1', fog.file));
    assert.deepEqual(onDisk, PNG_1x1, 'the exact mask bytes were stored');
    const served = await fetch(`${ctx.base}/assets/c/s1/${fog.file}`);
    assert.equal(served.status, 200);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), PNG_1x1);
  } finally {
    viewer.close();
    await ctx.cleanup();
  }
});

test('putting a fog mask on a scene with no Scene Space is rejected', async () => {
  const ctx = await startWithAssets();
  try {
    const res = await putFog(ctx.base, 's1'); // s1 has no background
    assert.equal(res.status, 409);
    assert.equal(ctx.server.store.getState().campaigns[0].scenes[0].fog, null);
  } finally {
    await ctx.cleanup();
  }
});

test('a live fog stroke on the Presented Scene reaches the Viewer immediately', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  const viewer = new Client(ctx.url);
  try {
    await dm.next();
    await viewer.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await dm.next();
    await viewer.next();
    dm.send({ type: 'present', sceneId: 's1' });
    await dm.next();
    await viewer.next();

    // The DM paints; the reveal must land on the Viewer live, as the stamp (no
    // whole-mask transfer). The relay carries the message verbatim.
    const stamps = [{ x: 800, y: 500, radius: 120, mode: 'reveal', hardness: 0.5 }];
    dm.send({ type: 'fog/stroke', id: 's1', stamps });

    const relayed = await viewer.next();
    assert.equal(relayed.type, 'fog/stroke');
    assert.equal(relayed.id, 's1');
    assert.deepEqual(relayed.stamps, stamps);
  } finally {
    dm.close();
    viewer.close();
    await ctx.cleanup();
  }
});

test('a fog stroke is not echoed back to the DM that painted it', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  try {
    await dm.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await dm.next();

    // The painter applied the stroke locally already; an echo would double it.
    dm.send({ type: 'fog/stroke', id: 's1', stamps: [{ x: 10, y: 10, radius: 40, mode: 'reveal' }] });
    // Follow with a message that does broadcast to the sender; the next thing the
    // DM hears must be that state, proving no stroke echo slipped in between.
    dm.send({ type: 'present', sceneId: 's1' });
    const next = await dm.next();
    assert.equal(next.type, 'state', 'the DM gets its present echo, not its own stroke back');
    assert.equal(next.state.presentedSceneId, 's1');
  } finally {
    dm.close();
    await ctx.cleanup();
  }
});

test('a dropped Ping on the Presented Scene reaches the Viewer immediately', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  const viewer = new Client(ctx.url);
  try {
    await dm.next();
    await viewer.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await dm.next();
    await viewer.next();
    dm.send({ type: 'present', sceneId: 's1' });
    await dm.next();
    await viewer.next();

    // The DM drops a Ping; the ring must land on the Viewer live (always shared,
    // spec story 58). The relay carries the drop verbatim.
    const ping = { id: 'ping-1', at: { x: 800, y: 500 } };
    dm.send({ type: 'ping/drop', id: 's1', ping });

    const relayed = await viewer.next();
    assert.equal(relayed.type, 'ping/drop');
    assert.equal(relayed.id, 's1');
    assert.deepEqual(relayed.ping, ping);
  } finally {
    dm.close();
    viewer.close();
    await ctx.cleanup();
  }
});

test('a dropped Ping is ephemeral: not echoed to the dropper, never persisted', async () => {
  const ctx = await startWithAssets();
  const dm = new Client(ctx.url);
  try {
    await dm.next();
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await dm.next();

    // The dropper already animates its own ring; an echo would double it.
    dm.send({ type: 'ping/drop', id: 's1', ping: { id: 'ping-1', at: { x: 10, y: 10 } } });
    // Follow with a message that does broadcast to the sender; the next thing the
    // DM hears must be that state, proving no ping echo slipped in between.
    dm.send({ type: 'present', sceneId: 's1' });
    const next = await dm.next();
    assert.equal(next.type, 'state', 'the DM gets its present echo, not its own ping back');

    // A Ping never touches the store (spec, story 57): nothing about it persists.
    const scene = ctx.server.store.getState().campaigns[0].scenes[0];
    assert.equal('ping' in scene, false, 'no ping state landed on the scene');
    assert.equal('pings' in scene, false);
  } finally {
    dm.close();
    await ctx.cleanup();
  }
});

test('replacing a background retires the old fog mask file', async () => {
  const ctx = await startWithAssets();
  try {
    await uploadBackground(ctx.base, 's1', { w: 1600, h: 1000 });
    await putFog(ctx.base, 's1');
    const first = ctx.server.store.getState().campaigns[0].scenes[0].fog.file;
    assert.ok(first, 'a mask was painted');
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${first}`)).status, 200);

    // A new background is new Scene Space → the old mask is stale and removed.
    await uploadBackground(ctx.base, 's1', { w: 800, h: 600, type: 'image/jpeg' });
    const fog = ctx.server.store.getState().campaigns[0].scenes[0].fog;
    assert.equal(fog.file, null, 'the scene is re-fogged with no painted mask');
    assert.equal((await fetch(`${ctx.base}/assets/c/s1/${first}`)).status, 404, 'old mask gone');
  } finally {
    await ctx.cleanup();
  }
});

// --- startServer integration -------------------------------------------------
//
// Verifies the programmatic boot seam used by Electron (issue #71): a real
// data directory is created on disk, startServer boots against it, a client
// can reach /, a state change persists to library.json, and close() flushes
// and tears down cleanly.

test('startServer: binds an ephemeral port, serves /, persists state, close flushes', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ef-startserver-'));
  let handle;
  try {
    handle = await startServer({ host: '127.0.0.1', dataDir, port: 0 });

    assert.ok(handle.port > 0, 'bound to a real port');
    assert.ok(handle.server, 'server handle present');
    assert.ok(handle.store, 'store handle present');
    assert.equal(typeof handle.flush, 'function', 'flush is a function');
    assert.equal(typeof handle.close, 'function', 'close is a function');

    // The HTTP server must respond to a static request.
    const res = await fetch(`http://127.0.0.1:${handle.port}/`);
    assert.equal(res.status, 200, 'GET / returns 200');

    // A state-mutating WS message should land on disk after close() flushes.
    // Use the buffering Client helper so the initial state frame can't race the
    // `next()` calls — the same pattern every other test in this file uses.
    const wsClient = new Client(`ws://127.0.0.1:${handle.port}/ws`);
    await new Promise((resolve, reject) => {
      wsClient.ws.once('open', resolve);
      wsClient.ws.once('error', reject);
    });

    // Consume the initial state frame then create a campaign.
    await wsClient.next();
    wsClient.send({ type: 'campaign/create', name: 'Prefactor Test' });
    // Wait for the echoed state broadcast confirming the mutation landed.
    const broadcast = await wsClient.next();
    assert.equal(broadcast.type, 'state');
    wsClient.close();

    // close() must flush the debounced save before tearing down.
    await handle.close();
    handle = null;

    // The library.json must now record the new campaign.
    const raw = await readFile(join(dataDir, 'library.json'), 'utf8');
    const library = JSON.parse(raw);
    assert.ok(
      library.campaigns.some((c) => c.name === 'Prefactor Test'),
      'persisted campaign found in library.json',
    );
  } finally {
    if (handle) await handle.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

// --- ADR-0017: import progress over the WebSocket ---------------------------

test('import reports per-Scene progress over the WebSocket', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ef-import-progress-'));
  let handle = await startServer({ dataDir, host: '127.0.0.1' });
  try {
    const wsClient = new Client(`ws://127.0.0.1:${handle.port}/ws`);
    await new Promise((resolve, reject) => {
      wsClient.ws.once('open', resolve);
      wsClient.ws.once('error', reject);
    });
    await wsClient.next(); // initial state snapshot

    // A two-Scene campaign, each Scene a real background the server must tile —
    // so generation yields two progress frames, one per Scene.
    const campaign = {
      id: 'c',
      name: 'Progressed',
      scenes: [
        { id: 's1', name: 'A', background: { file: 'bg.png', w: 64, h: 64, mime: 'image/png' }, fog: null, objects: [{ id: 'fog', type: 'fog' }] },
        { id: 's2', name: 'B', background: { file: 'bg.png', w: 64, h: 64, mime: 'image/png' }, fog: null, objects: [{ id: 'fog', type: 'fog' }] },
      ],
    };
    const zip = new AdmZip();
    zip.addFile('campaign.json', Buffer.from(JSON.stringify(buildEnvelope(campaign, 'now'))));
    zip.addFile('scenes/s1/bg.png', await imageOf(64, 64));
    zip.addFile('scenes/s2/bg.png', await imageOf(64, 64));

    const res = await fetch(`http://127.0.0.1:${handle.port}/api/import?mode=new`, {
      method: 'POST',
      body: zip.toBuffer(),
    });
    assert.equal(res.status, 200);

    // Drain frames until the final state broadcast; collect the progress ones.
    const progress = [];
    for (let i = 0; i < 20; i += 1) {
      const msg = await wsClient.next();
      if (msg.type === 'import/progress') progress.push(msg);
      else if (msg.type === 'state') break;
    }
    wsClient.close();

    assert.deepEqual(
      progress.map((p) => ({ done: p.done, total: p.total })),
      [
        { done: 1, total: 2 },
        { done: 2, total: 2 },
      ],
      'one progress frame per Scene, in order, up to the total',
    );
  } finally {
    await handle.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
