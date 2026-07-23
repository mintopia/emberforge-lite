// The server lifecycle, factored out of main.js so it can be unit-tested without
// a display or the real `electron` module (this container is headless — see the
// tests, which drive these helpers against a fake app + a real startServer).
//
// main.js owns the Electron event wiring (app.whenReady, before-quit, the
// single-instance lock) and passes in the real `app`; everything here is pure
// orchestration over the `startServer` handle from server/index.js and the
// injected app + startServer. Nothing here imports `electron` — that module
// only resolves under the Electron runtime, so importing it would make these
// helpers un-unit-testable under plain `node --test`.

import { join } from 'node:path';

import { startServer as defaultStartServer } from '../server/index.js';

// The library lives under the OS per-user application-data directory, NOT the
// (read-only, once packaged) app bundle — ADR-0016. `app.getPath('userData')`
// is the per-app slot Electron guarantees is writable on every OS; `data/`
// under it matches the layout server/persistence.js expects.
export function dataDirFor(electronApp) {
  return join(electronApp.getPath('userData'), 'data');
}

// Boot the exact same server npm start runs, but bound to loopback on an
// ephemeral port (ADR-0016: nothing is exposed on the network; the port is
// invisible to the user). Returns the startServer handle
// ({ server, store, port, flush, close }); the caller keeps it to point windows
// at http://127.0.0.1:<port>/ and to flush/close it on quit.
export async function bootServer({
  electronApp,
  startServer = defaultStartServer,
} = {}) {
  return startServer({
    host: '127.0.0.1',
    dataDir: dataDirFor(electronApp),
    port: 0,
  });
}

// The base URL the renderers load, given a bound server handle.
export function serverUrl(handle) {
  return `http://127.0.0.1:${handle.port}/`;
}

// Flush the debounced autosave and shut the server down on quit, guarded
// against re-entrancy: before-quit fires again for the app.quit() we call once
// the flush resolves, and without the guard that would try to close an
// already-closing server. Returns the shared in-flight promise so repeated
// calls all await the one shutdown.
//
// `handle` may be null if the server never booted (a failed startup still
// quits cleanly); then there is nothing to flush.
export function createShutdown(getHandle) {
  let shutting = null;
  return function shutdown() {
    if (shutting) return shutting;
    const handle = getHandle();
    shutting = handle ? handle.close() : Promise.resolve();
    return shutting;
  };
}
