// Seam B — server / sync protocol integration tests.
//
// These drive real WebSocket messages against a live server on an ephemeral
// port and assert observable outcomes (what payloads a client receives), never
// private methods. This is the pattern future server tickets extend.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

import { createServer } from '../server/index.js';

// --- helpers ---------------------------------------------------------------

// Start a fresh server on an OS-assigned port; return it plus its ws:// URL.
async function startTestServer() {
  const server = createServer();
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

test('a connecting client receives the current shared state', async () => {
  const { server, url } = await startTestServer();
  const client = new Client(url);
  try {
    const first = await client.next();
    assert.equal(first.type, 'state', 'first message is a full state snapshot');
    assert.equal(typeof first.state, 'object');
    assert.equal(first.state.note, '', 'initial note is empty');
  } finally {
    client.close();
    await server.close();
  }
});

test('a change from one client is broadcast to other clients', async () => {
  const { server, url } = await startTestServer();
  const dm = new Client(url);
  const viewer = new Client(url);
  try {
    await dm.next(); // initial snapshot
    await viewer.next();

    // The DM changes the shared state; the viewer should hear about it live,
    // without reconnecting.
    dm.send({ type: 'set', patch: { note: 'goblins ahead' } });

    const msg = await viewer.next();
    assert.equal(msg.type, 'state');
    assert.equal(msg.state.note, 'goblins ahead');
  } finally {
    dm.close();
    viewer.close();
    await server.close();
  }
});

test('a client connecting after a change restores the current state', async () => {
  const { server, url } = await startTestServer();
  const dm = new Client(url);
  try {
    await dm.next(); // initial snapshot
    dm.send({ type: 'set', patch: { note: 'trap disarmed' } });
    await dm.next(); // the broadcast echoing the applied change

    // A fresh client (e.g. the Viewer reloading) must restore exactly.
    const late = new Client(url);
    try {
      const restored = await late.next();
      assert.equal(restored.type, 'state');
      assert.equal(restored.state.note, 'trap disarmed');
    } finally {
      late.close();
    }
  } finally {
    dm.close();
    await server.close();
  }
});
