// The local server: serves the static client bundle over HTTP and owns the
// shared state, which it mirrors to every connected client over a WebSocket.
//
// Architecture per ADR-0001 (local Node server owns persistence/state) and
// ADR-0002 (WebSocket sync, one source of truth on the server). Kept to Node's
// built-in `http` plus the `ws` library — no web framework (spec minimalism).

import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';
import { WebSocketServer } from 'ws';

import { Store } from './store.js';
import { createPersistence } from './persistence.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');
const DATA_DIR = join(__dirname, '..', 'data');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function contentTypeFor(filePath) {
  const dot = filePath.lastIndexOf('.');
  const ext = dot === -1 ? '' : filePath.slice(dot).toLowerCase();
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

// Resolve a request URL to a file inside PUBLIC_DIR, or null if it escapes it.
function resolveStaticPath(urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0]);
  const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
  const full = normalize(join(PUBLIC_DIR, rel));
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + '/')) return null;
  return full;
}

async function serveStatic(req, res) {
  const filePath = resolveStaticPath(req.url ?? '/');
  if (!filePath) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const body = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': contentTypeFor(filePath) }).end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}

// Build the server without starting it, so tests can drive it on an ephemeral
// port. Returns a small handle: `listen(port)` resolves to the bound port,
// `close()` shuts everything down, and `store` exposes the state for assertions.
//
// `onChange(state)` fires after every applied change, before the broadcast — the
// server uses it to autosave to disk; tests can inject their own or omit it.
export function createServer({ store = new Store(), onChange } = {}) {
  const http = createHttpServer(serveStatic);
  const wss = new WebSocketServer({ server: http, path: '/ws' });

  function send(client, message) {
    if (client.readyState === client.OPEN) {
      client.send(JSON.stringify(message));
    }
  }

  function broadcast(message) {
    for (const client of wss.clients) send(client, message);
  }

  wss.on('connection', (socket) => {
    // On connect/reconnect the server hands over the full current state, so a
    // freshly loaded DM View or Viewer restores exactly (spec, story 46).
    send(socket, { type: 'state', state: store.getState() });

    socket.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return; // ignore malformed frames
      }
      const nextState = store.apply(message);
      if (nextState) {
        // Autosave every persistent change before telling clients about it, so
        // the on-disk library never lags behind what players are seeing.
        onChange?.(nextState);
        // The library is DM-facing metadata; one broadcast keeps every DM View
        // in sync. The Viewer derives its output purely from the Presented
        // Scene (see viewer.html), so a state frame from editing a non-presented
        // Scene leaves the Viewer's rendering unchanged — the spec's "editing a
        // non-presented Scene broadcasts nothing" concerns renderable Scene
        // edits (camera, fog, overlays), which arrive with those later tickets.
        broadcast({ type: 'state', state: nextState });
      }
    });
  });

  return {
    http,
    wss,
    store,
    listen(port = 0, host) {
      return new Promise((resolve, reject) => {
        http.once('error', reject);
        const done = () => resolve(http.address().port);
        if (host) http.listen(port, host, done);
        else http.listen(port, done);
      });
    },
    close() {
      return new Promise((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => http.close(() => resolve()));
      });
    },
  };
}

// Start listening when run directly (`npm start`), not when imported by a test.
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  const host = process.env.HOST || 'localhost';

  // Restore the library from disk, then persist every change through the same
  // handle (autosave). This is the whole of ADR-0001's "survives a restart".
  const persistence = createPersistence(DATA_DIR);
  const store = new Store(await persistence.load());
  const server = createServer({ store, onChange: (state) => persistence.save(state) });

  server.listen(port, host).then((bound) => {
    console.log(`EmberForge Lite — DM View: http://${host}:${bound}/`);
  });
}
