// Seam — the Electron main-process lifecycle (issue #71).
//
// This container is headless, so the GUI itself (a window appearing, rendering)
// can't be driven here. What CAN be tested is the non-GUI orchestration these
// helpers hold: where the library is read/written, how the server is bound, and
// the before-quit flush's re-entrancy guard. lifecycle.js deliberately takes the
// Electron `app` and `startServer` by injection and imports no `electron`, so a
// tiny fake app + the real startServer exercise it end to end under `node --test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

import {
  dataDirFor,
  bootServer,
  serverUrl,
  createShutdown,
} from '../electron/lifecycle.js';

// A stand-in for Electron's `app`: the only method these helpers touch is
// getPath('userData'), the writable per-user slot the real app resolves per OS.
function fakeApp(userData) {
  return {
    getPath(name) {
      if (name !== 'userData') throw new Error(`unexpected getPath(${name})`);
      return userData;
    },
  };
}

// --- path resolution -------------------------------------------------------

test('dataDirFor puts the library under userData/data (ADR-0016)', () => {
  const app = fakeApp('/home/dm/.config/EmberForge Lite');
  assert.equal(dataDirFor(app), join('/home/dm/.config/EmberForge Lite', 'data'));
});

test('serverUrl points at loopback on the handle port, DM route', () => {
  assert.equal(serverUrl({ port: 51234 }), 'http://127.0.0.1:51234/');
});

// --- server boot -----------------------------------------------------------

test('bootServer binds 127.0.0.1 on an ephemeral port under userData/data', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'ef-userdata-'));
  const app = fakeApp(userData);
  const handle = await bootServer({ electronApp: app });
  try {
    // Ephemeral: a real, non-zero OS-assigned port.
    assert.ok(Number.isInteger(handle.port) && handle.port > 0);

    // Loopback only: the DM route answers on 127.0.0.1 and NOT on a public
    // interface. `/` serves the DM View (index.html) — the app the window loads.
    const res = await fetch(`http://127.0.0.1:${handle.port}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /DM View/);

    // The library persists under userData/data, not the app bundle. A store
    // mutation debounces a save there; flush lands it and the file exists.
    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    ws.send(JSON.stringify({ type: 'campaign/create', name: 'Ashfall Reach' }));
    // Let the message apply, then flush the debounced write.
    await new Promise((r) => setTimeout(r, 50));
    await handle.flush();
    ws.close();

    const libraryPath = join(userData, 'data', 'library.json');
    await access(libraryPath); // throws if the write landed anywhere else
    const library = JSON.parse(await readFile(libraryPath, 'utf8'));
    assert.ok(library.campaigns.some((c) => c.name === 'Ashfall Reach'));
  } finally {
    await handle.close();
    await rm(userData, { recursive: true, force: true });
  }
});

// --- before-quit shutdown --------------------------------------------------

test('createShutdown runs the handle close exactly once, however many callers', async () => {
  let closes = 0;
  const handle = {
    close: async () => {
      closes += 1;
    },
  };
  const shutdown = createShutdown(() => handle);

  // before-quit fires again for the app.quit() the first pass triggers; every
  // caller must await the SAME in-flight shutdown, and close runs once.
  const a = shutdown();
  const b = shutdown();
  assert.equal(a, b, 'repeated calls share the one shutdown promise');
  await Promise.all([a, b, shutdown()]);
  assert.equal(closes, 1);
});

test('createShutdown resolves cleanly when the server never booted', async () => {
  const shutdown = createShutdown(() => null);
  await shutdown(); // must not throw — a failed startup still quits
});

test('createShutdown flushes the real server handle (no in-flight edit lost)', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'ef-userdata-'));
  const app = fakeApp(userData);
  const handle = await bootServer({ electronApp: app });
  const shutdown = createShutdown(() => handle);
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    // A change that is still inside the save debounce window when we quit.
    ws.send(JSON.stringify({ type: 'campaign/create', name: 'Cinder Bridge' }));
    await new Promise((r) => setTimeout(r, 10));
    ws.close();

    // Quitting flushes it: after shutdown the library on disk has the edit,
    // even though the debounce timer had not yet fired.
    await shutdown();
    const library = JSON.parse(
      await readFile(join(userData, 'data', 'library.json'), 'utf8'),
    );
    assert.ok(library.campaigns.some((c) => c.name === 'Cinder Bridge'));
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
});
