// Seam B — server / sync protocol integration tests.
//
// These drive real WebSocket messages against a live server on an ephemeral
// port and assert observable outcomes (what payloads a client receives, what
// lands on disk), never private methods. This is the pattern future server
// tickets extend.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

import { createServer } from '../server/index.js';
import { Store } from '../server/store.js';
import { createPersistence } from '../server/persistence.js';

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

// Start a fresh server on an OS-assigned port; return it plus its ws:// URL.
async function startTestServer(opts) {
  const server = createServer(opts);
  const port = await server.listen(0);
  return { server, url: `ws://127.0.0.1:${port}/ws` };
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
