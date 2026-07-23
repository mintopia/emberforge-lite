// The local server: serves the static client bundle over HTTP and owns the
// shared state, which it mirrors to every connected client over a WebSocket.
//
// Architecture per ADR-0001 (local Node server owns persistence/state) and
// ADR-0002 (WebSocket sync, one source of truth on the server). Kept to Node's
// built-in `http` plus the `ws` library — no web framework (spec minimalism).

import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';
import { WebSocketServer } from 'ws';
import AdmZip from 'adm-zip';

import { Store } from './store.js';
import { createPersistence, createAssetStore } from './persistence.js';
import { readBackgroundMeta, generateTiles, tilesDescriptor, rotateBackgroundFile } from './tiles.js';
import {
  buildEnvelope,
  collectAssetRefs,
  safeDownloadName,
  stripTiles,
  parseImport,
  remapCampaignIds,
  IMPORT_ERROR_MESSAGES,
} from './transfer.js';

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
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// Background images the DM may upload, and the extension each is stored with.
// Kept small and explicit (spec minimalism): the raster formats browsers decode
// natively so the Viewer and DM View can render them with a plain <img>.
const IMAGE_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

// A generous ceiling on an uploaded background so a stray huge request can't
// exhaust memory; real battlemaps are comfortably under this.
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;

// A campaign export bundles EVERY scene's background and fog mask into one
// archive, so it is inevitably many times a single image — a dozen high-res
// battlemaps clears the per-image ceiling on their own. Import gets its own,
// far larger limit so a campaign that exported cleanly can always be imported
// back (the two directions must round-trip). Still bounded — the archive is
// buffered in memory and adm-zip decompresses one entry at a time — so a
// runaway upload can't grow without limit; this is just sized for a whole
// campaign of maps rather than a single one.
const MAX_IMPORT_BYTES = 1024 * 1024 * 1024;

// Import caps (ADR-0017): an import now regenerates every Scene's Tile Pyramid
// with `sharp`, so a hostile or corrupt archive can no longer be a mere copy of
// bytes — it can demand an unbounded amount of image-decode/tile work. These
// bound that work BEFORE any generation runs: an over-count of Scenes, a single
// background whose DECOMPRESSED pixels exceed the per-Scene ceiling, or a total
// across the campaign beyond the aggregate ceiling all reject the whole import.
// The per-Scene ceiling matches libvips' own decompression-bomb guard in
// tiles.js so the two agree on "too big to decode". Injectable so tests can pin
// the behaviour with tiny caps against tiny images.
const DEFAULT_IMPORT_LIMITS = {
  maxScenes: 1000,
  maxScenePixels: 512 * 1024 * 1024, // 512 MP per background
  maxTotalPixels: 8 * 1024 * 1024 * 1024, // 8 GP across the whole campaign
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

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(payload));
}

// Buffer a request body up to `limit` bytes; reject (and abort the socket) if it
// overflows, so an oversized upload can't grow our memory without bound.
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        const err = new Error('payload too large');
        err.code = 'TOO_LARGE';
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Find a scene and the campaign that owns it in a state snapshot — the server's
// read-side twin of the store's private locateScene, used to route an upload to
// the right on-disk Scene folder.
function locateSceneInState(state, sceneId) {
  for (const campaign of state.campaigns) {
    const scene = campaign.scenes.find((s) => s.id === sceneId);
    if (scene) return { campaign, scene };
  }
  return null;
}

// After a `scene/duplicate` applies, find the fresh copy: the reducer inserts it
// immediately after the original within the same campaign. Returns the copy's id
// and its campaign id (so its asset folder can be cloned), or null.
function duplicatedScene(state, originalId) {
  for (const campaign of state.campaigns) {
    const i = campaign.scenes.findIndex((s) => s.id === originalId);
    if (i !== -1 && campaign.scenes[i + 1]) {
      return { id: campaign.scenes[i + 1].id, campaignId: campaign.id };
    }
  }
  return null;
}

// Build the server without starting it, so tests can drive it on an ephemeral
// port. Returns a small handle: `listen(port)` resolves to the bound port,
// `close()` shuts everything down, and `store` exposes the state for assertions.
//
// `onChange(state)` fires after every applied change, before the broadcast — the
// server uses it to autosave to disk; tests can inject their own or omit it.
export function createServer({
  store = new Store(),
  onChange,
  assets,
  coalesceMs = 0,
  // Durably persist the current library and resolve once it is on disk. The
  // import path awaits this so a committed import is on disk before it reports
  // success; startServer wires its real debounced-save flush in. Defaults to a
  // no-op resolve for the plain test/embedding case (no persistence attached).
  flush = async () => {},
  importLimits = DEFAULT_IMPORT_LIMITS,
} = {}) {
  const http = createHttpServer(handleRequest);
  const wss = new WebSocketServer({ server: http, path: '/ws' });

  function send(client, message) {
    if (client.readyState === client.OPEN) {
      client.send(JSON.stringify(message));
    }
  }

  function broadcast(message, except) {
    const payload = JSON.stringify(message); // once, not per client
    for (const client of wss.clients) {
      if (client !== except && client.readyState === client.OPEN) client.send(payload);
    }
  }

  // Push the current library to every connected DM View and Viewer, and autosave
  // it — the single path every applied change (from a socket message or an image
  // upload) funnels through so the on-disk library and all windows stay in step.
  //
  // With `coalesceMs` set (production), snapshot broadcasts are coalesced: a
  // drag streams updates at frame rate, and echoing every one queues a growing
  // backlog of stale full-library snapshots on a slow socket, which the windows
  // then replay one by one — the released object snaps back and crawls to its
  // drop point. Since each snapshot supersedes the last, only the NEWEST state
  // is ever pending: bursts inside the window collapse to one trailing
  // broadcast, and a client whose socket is backed up skips intermediates
  // entirely — it gets the newest state once it drains.
  const MAX_BUFFERED = 512 * 1024; // past this a client is behind; don't pile on
  const delivered = new WeakMap(); // client → the state object last sent to it
  let pendingState = null;
  let flushTimer = null;
  let lastFlush = 0;

  // Post-boot commit observers (issue #92, ADR-0018 §6), a fan-out BESIDE the
  // autosave `onChange`. The Store commits before the DM window and menu exist
  // (main.js boots the server first), and the single `onChange` slot is already
  // autosave — so the menu can't compose into it at construction time. Instead it
  // subscribes here after the window+menu are up, and rebuilds Open Campaign… /
  // Recent on every commit (create/delete/rename). A subscriber must never break
  // the commit path (autosave/persistence must be unaffected), so each is guarded.
  const commitSubscribers = [];
  function fanoutCommit(nextState) {
    for (const fn of commitSubscribers) {
      try {
        fn(nextState);
      } catch (err) {
        console.error('[commit-subscriber] observer threw; commit unaffected', err);
      }
    }
  }

  function commit(nextState) {
    onChange?.(nextState); // autosave first, exactly as before
    fanoutCommit(nextState);
    if (!coalesceMs) {
      broadcast({ type: 'state', state: nextState });
      return;
    }
    pendingState = nextState;
    const wait = lastFlush + coalesceMs - Date.now();
    if (wait <= 0) flushState();
    else if (!flushTimer) flushTimer = setTimeout(flushState, wait);
  }

  function flushState() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!pendingState) return;
    lastFlush = Date.now();
    const payload = JSON.stringify({ type: 'state', state: pendingState });
    let behind = false;
    for (const client of wss.clients) {
      if (client.readyState !== client.OPEN) continue;
      if (delivered.get(client) === pendingState) continue; // already has this one
      if (client.bufferedAmount > MAX_BUFFERED) {
        behind = true; // let it drain; retry with whatever is newest then
        continue;
      }
      client.send(payload);
      delivered.set(client, pendingState);
    }
    if (behind) flushTimer = setTimeout(flushState, coalesceMs);
    else pendingState = null;
  }

  // Look up the on-disk file an object/remove message will orphan: its campaign
  // and filename, read from the current state before the descriptor is dropped.
  // Only image-backed Objects (overlays) carry a file; the rest return null.
  function objectFileFor(message) {
    const located = locateSceneInState(store.getState(), message.id);
    const object = located?.scene.objects?.find((o) => o.id === message.objectId);
    return object?.file ? { campaignId: located.campaign.id, file: object.file } : null;
  }

  function handleRequest(req, res) {
    const url = req.url ?? '/';
    if (url.startsWith('/api/')) return handleApi(req, res);
    if (url.startsWith('/assets/')) return serveAsset(req, res);
    return serveStatic(req, res);
  }

  // Data endpoints beyond what the WebSocket carries. Image bytes are binary and
  // large, so a background upload is a plain HTTP POST rather than a socket frame;
  // the resulting state change still flows back over the socket like any other.
  function handleApi(req, res) {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    // POST /api/scenes/:sceneId/background — replace a Scene's background image.
    const m = pathname.match(/^\/api\/scenes\/([^/]+)\/background$/);
    if (m && req.method === 'POST') {
      return uploadBackground(req, res, decodeURIComponent(m[1]));
    }
    // POST /api/scenes/:sceneId/ensure-tiles — build a legacy Scene's Tile
    // Pyramid from its on-disk original when the DM opens it for editing.
    const mt = pathname.match(/^\/api\/scenes\/([^/]+)\/ensure-tiles$/);
    if (mt && req.method === 'POST') {
      return ensureTiles(req, res, decodeURIComponent(mt[1]));
    }
    // POST /api/scenes/:sceneId/rotate-background — turn the background 90° and
    // regenerate its Tile Pyramid, all server-side (ADR-0017, issue #86).
    const mr = pathname.match(/^\/api\/scenes\/([^/]+)\/rotate-background$/);
    if (mr && req.method === 'POST') {
      return rotateBackground(req, res, decodeURIComponent(mr[1]));
    }
    // POST /api/scenes/:sceneId/overlays — add a layered Overlay image.
    const mo = pathname.match(/^\/api\/scenes\/([^/]+)\/overlays$/);
    if (mo && req.method === 'POST') {
      return uploadOverlay(req, res, decodeURIComponent(mo[1]), searchParams);
    }
    // PUT /api/scenes/:sceneId/fog — persist the DM-painted Fog mask PNG.
    const mf = pathname.match(/^\/api\/scenes\/([^/]+)\/fog$/);
    if (mf && req.method === 'PUT') {
      return uploadFog(req, res, decodeURIComponent(mf[1]));
    }
    // GET /api/campaigns/:id/export — download a campaign + its assets as a zip.
    const mx = pathname.match(/^\/api\/campaigns\/([^/]+)\/export$/);
    if (mx && req.method === 'GET') {
      return exportCampaign(req, res, decodeURIComponent(mx[1]));
    }
    // POST /api/import/peek — validate an upload and report a name collision.
    if (pathname === '/api/import/peek' && req.method === 'POST') {
      return peekImport(req, res);
    }
    // POST /api/import?mode=new|replace&target=<id> — commit an import.
    if (pathname === '/api/import' && req.method === 'POST') {
      return importCampaign(req, res, searchParams);
    }
    sendJson(res, 404, { error: 'not found' });
  }

  // The HTTP status a Tile-generation failure maps to: a bad input (an animated
  // or undecodable original) is the caller's fault (422), anything else is ours
  // (500). Shared by both generation triggers so they answer identically.
  function tileErrorStatus(err) {
    return err.code === 'ANIMATED' || err.code === 'UNREADABLE' ? 422 : 500;
  }

  // Build a whole Tile Pyramid from an on-disk original into a fresh
  // `tiles/<baseId>` directory (ADR-0017), shared by the background-upload path
  // and the legacy ensure-tiles path so the animated-input rejection, the
  // generate call, the descriptor, and the log line can never drift between them.
  // Reads Scene Space from the bytes when the caller doesn't already know it (an
  // upload has no descriptor yet; a legacy migration does). This owns its
  // `baseId`'s lifecycle: it returns a COMPLETE Pyramid `{ baseId, tiles, native }`
  // or, on any failure, removes its own partial output and rethrows — so a caller
  // only ever has to roll back the original it separately staged (if any).
  async function buildPyramid(campaignId, sceneId, srcFilename, knownNative, label) {
    const baseId = randomUUID().replace(/-/g, '').slice(0, 12);
    const startedAt = Date.now();
    try {
      const meta = await readBackgroundMeta(assets.pathOf(campaignId, sceneId, srcFilename));
      if (meta.animated) {
        const e = new Error('animated images are not supported — flatten to a single frame');
        e.code = 'ANIMATED';
        throw e;
      }
      const native = knownNative ?? { w: meta.w, h: meta.h };
      const gen = await generateTiles({
        srcPath: assets.pathOf(campaignId, sceneId, srcFilename),
        outDir: assets.tilesDir(campaignId, sceneId, baseId),
        native,
      });
      const tiles = tilesDescriptor({ levels: gen.levels, baseId });
      console.log(
        `[tiles] scene ${sceneId}: ${label} ${native.w}×${native.h}px → ${tiles.levels} levels, ` +
          `${gen.tileCount} tiles in ${Date.now() - startedAt}ms (baseId ${baseId})`,
      );
      return { baseId, tiles, native };
    } catch (err) {
      // Remove our own half-written Pyramid so a failure never orphans a partial
      // `tiles/<baseId>` dir; the caller handles any original it staged.
      await assets.removeTiles(campaignId, sceneId, baseId);
      console.error(
        `[tiles] scene ${sceneId}: ${label} background generation failed (${err.code ?? 'ERR'}): ${err.message}`,
      );
      throw err;
    }
  }

  // Upload a Scene's background and build its Tile Pyramid (ADR-0017), as a
  // staged transaction whose invariant is: the library is only ever updated once
  // every Tile is on disk, and a failure at any step leaves neither an orphan
  // original nor a partial tiles directory. The client POSTs the original bytes
  // only — the server is the sole source of Scene Space (w/h), read via `sharp`
  // inside buildPyramid; the old client-side dimension probe is gone.
  //
  // Order: stage the original → generate the whole Pyramid (measuring Scene Space
  // and rejecting animated inputs) file-to-file into a fresh `tiles/<baseId>` dir
  // → publish `{ file, w, h, mime, tiles }` into the library → and only THEN
  // retire the previous background's original, Pyramid, and now-stale fog mask.
  async function uploadBackground(req, res, sceneId) {
    if (!assets) return sendJson(res, 500, { error: 'no asset storage configured' });

    const located = locateSceneInState(store.getState(), sceneId);
    if (!located) return sendJson(res, 404, { error: 'unknown scene' });

    const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const ext = IMAGE_EXT[mime];
    if (!ext) return sendJson(res, 415, { error: 'unsupported image type' });

    let body;
    try {
      body = await readBody(req, MAX_UPLOAD_BYTES);
    } catch (err) {
      return sendJson(res, err.code === 'TOO_LARGE' ? 413 : 400, { error: err.message });
    }
    if (body.length === 0) return sendJson(res, 400, { error: 'empty upload' });

    const campaignId = located.campaign.id;
    const previous = located.scene.background?.file ?? null;
    const previousBaseId = located.scene.background?.tiles?.baseId ?? null;
    // A new background is new Scene Space, so the store re-fogs the Scene (fog.file
    // → null). The old mask PNG is now stale; capture it to retire alongside the
    // old background once the new state is the source of truth.
    const previousFog = located.scene.fog?.file ?? null;
    // A fresh filename per upload means replacing a background can never be masked
    // by a cached URL — the client fetches a genuinely new path. A fresh random
    // baseId per attempt means the Pyramid is a new nested URL space too, so a
    // half-written generation can never be confused with a live one.
    const filename = `bg-${randomUUID().slice(0, 8)}.${ext}`;

    // Stage the original on disk so generation runs file-to-file (never on a
    // whole-image buffer we hold), then measure + tile from that path.
    await assets.save(campaignId, sceneId, filename, body);
    let baseId;
    let native;
    let tiles;
    try {
      ({ baseId, native, tiles } = await buildPyramid(campaignId, sceneId, filename, null, 'upload'));
    } catch (err) {
      // buildPyramid already removed any partial Pyramid; drop the staged original
      // too, so a failed upload leaves the Scene exactly as it was.
      await assets.remove(campaignId, sceneId, filename);
      return sendJson(res, tileErrorStatus(err), { error: err.message });
    }

    const background = { file: filename, w: native.w, h: native.h, mime, tiles };
    const nextState = store.apply({ type: 'scene/set-background', id: sceneId, background });
    if (!nextState) {
      // The scene vanished between our lookup and the apply: don't leave the
      // just-written original or its Pyramid behind.
      await assets.remove(campaignId, sceneId, filename);
      await assets.removeTiles(campaignId, sceneId, baseId);
      return sendJson(res, 409, { error: 'could not set background' });
    }

    commit(nextState);
    // Only now retire the old original, its Pyramid, and the stale fog mask —
    // after the new state is the source of truth.
    if (previous && previous !== filename) await assets.remove(campaignId, sceneId, previous);
    if (previousBaseId && previousBaseId !== baseId) {
      await assets.removeTiles(campaignId, sceneId, previousBaseId);
    }
    if (previousFog) await assets.remove(campaignId, sceneId, previousFog);

    sendJson(res, 200, { ok: true, background });
  }

  // Rotate a Scene's background 90° and regenerate its Tile Pyramid, entirely
  // server-side (ADR-0017, issue #86). The browser used to decode the whole
  // original into a canvas to turn it; now it just POSTs a direction and the
  // server turns the retained original — so no browser path decodes the whole
  // background. `dir` is 'cw' or 'ccw'; `expectedFile` is the background the
  // client is looking at, a guard that refuses a rotate racing a replace.
  //
  // Same staged-transaction shape as uploadBackground: turn the original into a
  // fresh file → generate the whole Pyramid file-to-file into a fresh
  // `tiles/<baseId>` dir → publish `{ file, w, h, mime, tiles }` via
  // scene/set-background (so a quarter-turn transposes Scene Space and re-clamps
  // the Camera and re-fogs, exactly as a Replace does) → and only THEN retire the
  // previous original, Pyramid, and now-stale fog mask. Any failure rolls back the
  // staged file and its partial Pyramid, leaving the Scene exactly as it was.
  async function rotateBackground(req, res, sceneId) {
    if (!assets) return sendJson(res, 500, { error: 'no asset storage configured' });

    let payload;
    try {
      payload = JSON.parse((await readBody(req, MAX_UPLOAD_BYTES)).toString() || '{}');
    } catch (err) {
      return sendJson(res, err.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid request body' });
    }
    const dir = payload?.dir;
    const expectedFile = payload?.expectedFile;
    if (dir !== 'cw' && dir !== 'ccw') return sendJson(res, 400, { error: 'dir must be cw or ccw' });

    const located = locateSceneInState(store.getState(), sceneId);
    if (!located) return sendJson(res, 404, { error: 'unknown scene' });
    const bg = located.scene.background;
    if (!bg) return sendJson(res, 409, { error: 'scene has no background' });
    // The background must still be the one the client asked to rotate, or a replace
    // landed underneath — refuse rather than turn the wrong original.
    if (typeof expectedFile === 'string' && expectedFile !== '' && bg.file !== expectedFile) {
      return sendJson(res, 409, { error: 'background changed — nothing to rotate' });
    }

    const campaignId = located.campaign.id;
    const previous = bg.file;
    const previousBaseId = bg.tiles?.baseId ?? null;
    const previousFog = located.scene.fog?.file ?? null;
    // Keep the original's own extension so its type is unchanged; fall back to the
    // stored filename's extension when the mime isn't one we map.
    const ext = IMAGE_EXT[bg.mime] ?? bg.file.split('.').pop();
    const filename = `bg-${randomUUID().slice(0, 8)}.${ext}`;

    // Turn the retained original into the fresh file, file-to-file on the server.
    try {
      await rotateBackgroundFile({
        srcPath: assets.pathOf(campaignId, sceneId, previous),
        outPath: assets.pathOf(campaignId, sceneId, filename),
        dir,
      });
    } catch {
      await assets.remove(campaignId, sceneId, filename);
      return sendJson(res, 500, { error: 'could not rotate background' });
    }

    // Tile the rotated original. buildPyramid measures the transposed Scene Space
    // off the bytes (knownNative null), cleans up its own partial output on failure.
    let baseId;
    let native;
    let tiles;
    try {
      ({ baseId, native, tiles } = await buildPyramid(campaignId, sceneId, filename, null, 'rotate'));
    } catch (err) {
      await assets.remove(campaignId, sceneId, filename);
      return sendJson(res, tileErrorStatus(err), { error: err.message });
    }

    const background = { file: filename, w: native.w, h: native.h, mime: bg.mime, tiles };
    const nextState = store.apply({ type: 'scene/set-background', id: sceneId, background });
    if (!nextState) {
      await assets.remove(campaignId, sceneId, filename);
      await assets.removeTiles(campaignId, sceneId, baseId);
      return sendJson(res, 409, { error: 'could not rotate background' });
    }

    commit(nextState);
    // Retire the old original, its Pyramid, and the stale fog mask only after the
    // rotated state is the source of truth.
    if (previous !== filename) await assets.remove(campaignId, sceneId, previous);
    if (previousBaseId && previousBaseId !== baseId) {
      await assets.removeTiles(campaignId, sceneId, previousBaseId);
    }
    if (previousFog) await assets.remove(campaignId, sceneId, previousFog);

    sendJson(res, 200, { ok: true, background });
  }

  // Build a legacy Scene's Tile Pyramid from its on-disk original (ADR-0017,
  // legacy migration). Existing pre-tiling Scenes have a background but no
  // Pyramid; when the DM opens one FOR EDITING, the client asks here so the heavy
  // map gets the same tiled treatment without a big-bang upgrade — never on
  // presenting. The request carries `expectedFile` (the background the client is
  // looking at) always, and `expectedBaseId` only when it already sees a Pyramid.
  //
  // Same staged-transaction shape as uploadBackground, minus the upload: generate
  // the whole Pyramid file-to-file from the existing original into a fresh
  // `tiles/<baseId>` dir, then publish the descriptor — but through scene/set-tiles,
  // whose race guard applies it ONLY if the Scene's current background still
  // matches what we generated against (same file, same Pyramid identity). A
  // background replaced (or a Pyramid that appeared) underneath the async
  // generation is refused, and the just-generated Tiles are removed rather than
  // left to orphan. The original is never touched; the Camera and Fog are left
  // exactly as they are (this attaches Tiles, it does not replace the background).
  async function ensureTiles(req, res, sceneId) {
    if (!assets) return sendJson(res, 500, { error: 'no asset storage configured' });

    let payload;
    try {
      payload = JSON.parse((await readBody(req, MAX_UPLOAD_BYTES)).toString() || '{}');
    } catch (err) {
      return sendJson(res, err.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid request body' });
    }
    const expectedFile = payload?.expectedFile;
    const expectedBaseId = payload?.expectedBaseId ?? null;
    if (typeof expectedFile !== 'string' || expectedFile === '') {
      return sendJson(res, 400, { error: 'expectedFile is required' });
    }

    const located = locateSceneInState(store.getState(), sceneId);
    if (!located) return sendJson(res, 404, { error: 'unknown scene' });
    const bg = located.scene.background;
    if (!bg) return sendJson(res, 409, { error: 'scene has no background' });

    // The background must still be the one the client saw (same file, same Pyramid
    // identity), or a replace/concurrent-generation landed underneath the request.
    const currentBaseId = bg.tiles?.baseId ?? null;
    if (bg.file !== expectedFile || currentBaseId !== expectedBaseId) {
      return sendJson(res, 409, { error: 'background changed — nothing to prepare' });
    }
    // Already prepared: the Pyramid exists and matches. Idempotent success — an
    // edit-open that races another (or the descriptor already carries Tiles) just
    // gets back the current descriptor, no regeneration.
    if (bg.tiles) return sendJson(res, 200, { ok: true, background: bg });

    const campaignId = located.campaign.id;
    // Tile the existing original into a fresh Pyramid. The Scene Space is already
    // known (this is not a new background), so buildPyramid tiles against it
    // directly. It cleans up its own partial output on failure; the original is
    // the Scene's own, pre-existing background and is never touched here.
    let baseId;
    let tiles;
    try {
      ({ baseId, tiles } = await buildPyramid(campaignId, sceneId, bg.file, { w: bg.w, h: bg.h }, 'legacy'));
    } catch (err) {
      return sendJson(res, tileErrorStatus(err), { error: err.message });
    }

    // Publish through the race-guarded reducer: it applies only if the background
    // is STILL the one we tiled (same file, still no Pyramid). If it moved under
    // us during generation, our fresh Tiles are discarded rather than orphaned.
    const nextState = store.apply({
      type: 'scene/set-tiles',
      id: sceneId,
      expectedFile,
      expectedBaseId,
      tiles,
    });
    if (!nextState) {
      await assets.removeTiles(campaignId, sceneId, baseId);
      return sendJson(res, 409, { error: 'background changed — preparation discarded' });
    }

    commit(nextState);
    sendJson(res, 200, { ok: true, background: locateSceneInState(nextState, sceneId).scene.background });
  }

  // The present/startup gate (ADR-0017, issue #88): ensure a Scene has a Tile
  // Pyramid, generating one from its on-disk original when it is missing. This is
  // the fourth prep-time generation trigger — a Scene must never reach the Viewer
  // without a Pyramid, not even a legacy Presented Scene restored from saved state
  // that was never opened for editing. It reuses the shared buildPyramid generator
  // and the scene/set-tiles race guard, exactly like the ensure-tiles endpoint,
  // but is server-driven: it is called from the socket handler BEFORE a `present`
  // reducer applies, and at startup/after-import for the current Presented Scene —
  // never lazily during a live render. Returns when there is nothing to do (no
  // asset store, unknown Scene, no background, or already tiled) so callers can
  // await it unconditionally. On a generation failure it logs and returns rather
  // than throwing: the Viewer has no whole-image fallback (ADR-0017), so the DM
  // sees a "couldn't prepare background" surface, never a whole-original decode.
  async function ensureSceneTiles(sceneId) {
    if (!assets || !sceneId) return;
    const located = locateSceneInState(store.getState(), sceneId);
    if (!located) return;
    const bg = located.scene.background;
    if (!bg || bg.tiles) return; // nothing to tile, or already tiled — idempotent no-op

    const campaignId = located.campaign.id;
    const expectedFile = bg.file;
    let baseId;
    let tiles;
    try {
      // The Scene Space is already known (this attaches Tiles to an existing
      // background, it never replaces one), so buildPyramid tiles against it
      // directly; it cleans up its own partial output on failure.
      ({ baseId, tiles } = await buildPyramid(campaignId, sceneId, bg.file, { w: bg.w, h: bg.h }, 'gate'));
    } catch {
      // buildPyramid already logged and removed any partial output. Don't throw:
      // presenting still proceeds, and the client surfaces the failure.
      return;
    }

    // Publish through the SAME race-guarded reducer the ensure-tiles endpoint
    // uses: apply only if the background is still the one we tiled (same file,
    // still no Pyramid). The gate fires solely for a legacy, tileless background,
    // so there is no baseId to expect (expectedBaseId null). A background replaced
    // (or a Pyramid that appeared) underneath the async generation is refused, and
    // our fresh Tiles are removed rather than orphaned.
    const nextState = store.apply({
      type: 'scene/set-tiles',
      id: sceneId,
      expectedFile,
      expectedBaseId: null,
      tiles,
    });
    if (!nextState) {
      await assets.removeTiles(campaignId, sceneId, baseId);
      return;
    }
    commit(nextState);
  }

  // Ensure the currently Presented Scene has a Tile Pyramid (ADR-0017, issue #88).
  // The startup and after-import triggers: a legacy Presented Scene arrives from
  // saved state or survives an import with no edit-open, so this guarantees the
  // Viewer never renders it without a Pyramid. A no-op when nothing is presented.
  function ensurePresentedTiles() {
    return ensureSceneTiles(store.getState().presentedSceneId);
  }

  // Add an Overlay image to a Scene as a new Object in its stack (ADR-0007).
  // Mirrors uploadBackground: the bytes are too big for the socket, so they
  // arrive as a plain POST; the file is copied into the Scene's own folder and
  // the resulting state change flows back over the socket. Overlays layer on
  // Scene Space, so the Scene must already have a background. The store mints
  // the Object id and its initial placement.
  async function uploadOverlay(req, res, sceneId, params) {
    if (!assets) return sendJson(res, 500, { error: 'no asset storage configured' });

    const located = locateSceneInState(store.getState(), sceneId);
    if (!located) return sendJson(res, 404, { error: 'unknown scene' });
    if (!located.scene.background) return sendJson(res, 409, { error: 'scene has no background' });

    const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const ext = IMAGE_EXT[mime];
    if (!ext) return sendJson(res, 415, { error: 'unsupported image type' });

    const w = Number(params.get('w'));
    const h = Number(params.get('h'));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return sendJson(res, 400, { error: 'missing or invalid image dimensions' });
    }

    let body;
    try {
      body = await readBody(req, MAX_UPLOAD_BYTES);
    } catch (err) {
      return sendJson(res, err.code === 'TOO_LARGE' ? 413 : 400, { error: err.message });
    }
    if (body.length === 0) return sendJson(res, 400, { error: 'empty upload' });

    const campaignId = located.campaign.id;
    const filename = `ov-${randomUUID().slice(0, 8)}.${ext}`;
    await assets.save(campaignId, sceneId, filename, body);

    // `shared: true` keeps upload→players-see-it parity with the pre-Objects
    // behaviour: the interim UI has no share control for overlays yet, so a
    // not-shared default would strand new overlays off the Viewer. Ticket 2's
    // object list adds the control and flips this to the compose-then-reveal
    // default (ADR-0007).
    const nextState = store.apply({
      type: 'object/add',
      id: sceneId,
      object: { type: 'overlay', file: filename, mime, w: Math.round(w), h: Math.round(h), shared: true },
    });
    if (!nextState) {
      // The scene vanished between lookup and apply: don't orphan the new file.
      await assets.remove(campaignId, sceneId, filename);
      return sendJson(res, 409, { error: 'could not add overlay' });
    }

    commit(nextState);
    // The freshly-minted filename is unique, so it finds the new Object exactly.
    const scene = locateSceneInState(nextState, sceneId).scene;
    const object = scene.objects.find((o) => o.file === filename);
    sendJson(res, 200, { ok: true, object });
  }

  // Persist the DM-painted Fog mask. The browser authors the reduced-resolution
  // mask as a PNG and PUTs it here (ADR-0006); the server stores it as an opaque
  // per-Scene asset — it owns no PNG codec — and records the filename, bumping the
  // Scene's fog `rev` so every client re-fetches the new authoritative mask. One
  // mask per Scene, overwritten in place; `rev` (not the filename) busts caches.
  // Needs Scene Space (a fog descriptor), which a background provides.
  async function uploadFog(req, res, sceneId) {
    if (!assets) return sendJson(res, 500, { error: 'no asset storage configured' });

    const located = locateSceneInState(store.getState(), sceneId);
    if (!located) return sendJson(res, 404, { error: 'unknown scene' });
    if (!located.scene.fog) return sendJson(res, 409, { error: 'scene has no Scene Space to fog' });

    const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (mime !== 'image/png') return sendJson(res, 415, { error: 'fog mask must be image/png' });

    let body;
    try {
      body = await readBody(req, MAX_UPLOAD_BYTES);
    } catch (err) {
      return sendJson(res, err.code === 'TOO_LARGE' ? 413 : 400, { error: err.message });
    }
    if (body.length === 0) return sendJson(res, 400, { error: 'empty upload' });

    const campaignId = located.campaign.id;
    const filename = 'fog.png';
    await assets.save(campaignId, sceneId, filename, body);

    const nextState = store.apply({ type: 'fog/touch', id: sceneId, file: filename });
    if (!nextState) {
      // The scene (or its fog descriptor) vanished between lookup and apply.
      await assets.remove(campaignId, sceneId, filename);
      return sendJson(res, 409, { error: 'could not record fog mask' });
    }

    commit(nextState);
    sendJson(res, 200, { ok: true, fog: locateSceneInState(nextState, sceneId).scene.fog });
  }

  // Bundle a campaign and every asset its scenes reference into a single zip and
  // send it as a download. Read-only: it reflects exactly what's saved on disk
  // right now, so a descriptor pointing at a since-deleted file is skipped, not a
  // 500. The archive format (envelope + scenes/<id>/<file> layout) lives in
  // transfer.js so export here and import later agree on one shape.
  async function exportCampaign(req, res, campaignId) {
    if (!assets) return sendJson(res, 500, { error: 'no asset storage configured' });

    const campaign = store.getState().campaigns.find((c) => c.id === campaignId);
    if (!campaign) return sendJson(res, 404, { error: 'unknown campaign' });

    const zip = new AdmZip();
    // The envelope wraps the campaign subtree, but with every Scene's Tile Pyramid
    // descriptor stripped (ADR-0017): the Pyramid is a derived cache rebuilt on
    // import, so an Export ships the background original alone. collectAssetRefs
    // only ever walks `.file` descriptors (background/fog/objects) — never the
    // nested `tiles/<baseId>/…` tree — so no Tile bytes are bundled either.
    // Pretty JSON so an unzipped archive is hand-readable (ADR-0001).
    const envelope = buildEnvelope(stripTiles(campaign), new Date().toISOString());
    zip.addFile('campaign.json', Buffer.from(JSON.stringify(envelope, null, 2), 'utf8'));

    for (const ref of collectAssetRefs(campaign)) {
      const bytes = await assets.read(campaign.id, ref.sceneId, ref.file);
      if (bytes) zip.addFile(`scenes/${ref.sceneId}/${ref.file}`, bytes);
    }

    const filename = `${safeDownloadName(campaign.name)}.emberforge.zip`;
    res
      .writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
      })
      .end(zip.toBuffer());
  }

  // Validate an uploaded archive without writing anything, and tell the client
  // whether importing it would collide with an existing campaign name. The client
  // uses the answer to choose the commit mode (Keep Both vs Replace) — this call
  // itself never changes state or disk. A parse failure is the same mapped message
  // the commit endpoint returns, so the user sees one consistent explanation.
  async function peekImport(req, res) {
    let body;
    try {
      body = await readBody(req, MAX_IMPORT_BYTES);
    } catch (err) {
      return sendJson(res, err.code === 'TOO_LARGE' ? 413 : 400, { error: err.message });
    }
    const { campaign, error } = parseImport(body);
    if (error) return sendJson(res, 400, { error: IMPORT_ERROR_MESSAGES[error] });

    // A case-insensitive name match is a collision the client must resolve; its
    // id lets a Replace target the exact campaign. No match → collisionId null.
    const wanted = campaign.name.trim().toLowerCase();
    const match = store.getState().campaigns.find((c) => c.name.toLowerCase() === wanted);
    sendJson(res, 200, { ok: true, name: campaign.name, collisionId: match?.id ?? null });
  }

  // Commit an import (ADR-0017, amending ADR-0015). The archive ships background
  // ORIGINALS only, so import regenerates every Scene's Tile Pyramid as part of
  // the all-or-nothing transaction. The staging→promote→apply→flush ordering is
  // the correctness-critical part:
  //
  //   1. Unpack the originals under a throwaway STAGING campaign id.
  //   2. Measure the DECOMPRESSED originals and enforce caps (Scene count, per-
  //      Scene and total pixels) BEFORE any generation runs.
  //   3. Generate every Scene's Pyramid in the staging tree, reporting progress.
  //   4. PROMOTE the completed staging tree to the final campaign id — an atomic
  //      rename, so the library is only ever pointed at assets already complete
  //      on disk under their final id.
  //   5. Apply the library change, then FLUSH it durably.
  //
  // Any failure up to and including the promote removes the staging tree and
  // changes nothing (all-or-nothing). An apply-null or a flush failure removes
  // the just-promoted final dir (and, for flush, restores the in-memory library),
  // so a committed library can never reference missing assets. For Replace, the
  // old campaign's folder is retired only AFTER the replacement has fully landed.
  async function importCampaign(req, res, params) {
    if (!assets) return sendJson(res, 500, { error: 'no asset storage configured' });

    let body;
    try {
      body = await readBody(req, MAX_IMPORT_BYTES);
    } catch (err) {
      return sendJson(res, err.code === 'TOO_LARGE' ? 413 : 400, { error: err.message });
    }
    const { campaign, error } = parseImport(body);
    if (error) return sendJson(res, 400, { error: IMPORT_ERROR_MESSAGES[error] });

    const mode = params.get('mode');
    const target = mode === 'replace' ? params.get('target') : null;
    if (mode === 'replace') {
      // Re-verify the target still exists before touching disk — the client
      // decided the mode against a snapshot that may have moved on.
      if (!store.getState().campaigns.some((c) => c.id === target)) {
        return sendJson(res, 409, { error: 'The campaign to replace no longer exists.' });
      }
    }

    // Fresh identity for the whole subtree; `assetOps` pairs each referenced file
    // with the (old) zip-entry scene folder and the (new) on-disk scene folder.
    // stripTiles discards any Tile Pyramid descriptor an older or tampered archive
    // carries — the Pyramid is a derived cache, rebuilt from the original below
    // (ADR-0017) — using the SAME helper the export side strips with, so the two
    // directions can't drift on what "no Pyramid in the archive" means.
    const { campaign: remapped, assetOps } = remapCampaignIds(campaign, randomUUID);
    const fresh = stripTiles(remapped);

    // Cap the Scene count before touching disk — a runaway archive is refused
    // before a single byte is staged.
    if (fresh.scenes.length > importLimits.maxScenes) {
      return sendJson(res, 413, { error: 'This campaign has too many scenes to import.' });
    }

    // parseImport already opened this buffer to validate; re-open it here to lift
    // each entry's bytes. (It guaranteed every referenced entry exists, so a null
    // entry below is a genuine I/O surprise, caught by the same rollback.)
    const zip = new AdmZip(body);
    const staging = `staging-${randomUUID()}`;

    // Phase A — stage the originals. A write failure here rolls the staging tree
    // back and reports the same message the pre-tiling import always did.
    try {
      for (const op of assetOps) {
        const entry = zip.getEntry(`scenes/${op.oldSceneId}/${op.file}`);
        if (!entry) throw new Error(`missing entry scenes/${op.oldSceneId}/${op.file}`);
        await assets.save(staging, op.newSceneId, op.file, entry.getData());
      }
    } catch {
      await assets.removeCampaign(staging);
      return sendJson(res, 500, { error: 'Import failed while writing files; nothing was changed.' });
    }

    // Phase B — caps + generation. Everything runs against the staging tree; a
    // failure anywhere removes it whole, so disk and the library are untouched.
    try {
      const bgScenes = fresh.scenes.filter((s) => s?.background?.file);

      // Measure the decompressed originals and enforce the pixel caps BEFORE any
      // Pyramid is generated. The exported w/h is untrusted, so the server reads
      // the real dimensions from the staged bytes (readBackgroundMeta) and tiles
      // against THOSE — the same value the cap was checked with.
      const natives = [];
      let totalPixels = 0;
      for (const scene of bgScenes) {
        const meta = await readBackgroundMeta(assets.pathOf(staging, scene.id, scene.background.file));
        if (meta.animated) {
          const e = new Error('animated images are not supported — flatten to a single frame');
          e.code = 'ANIMATED';
          throw e;
        }
        const pixels = meta.w * meta.h;
        if (pixels > importLimits.maxScenePixels) {
          const e = new Error('A background in this campaign is too large to import.');
          e.status = 413;
          throw e;
        }
        totalPixels += pixels;
        natives.push({ w: meta.w, h: meta.h });
      }
      if (totalPixels > importLimits.maxTotalPixels) {
        const e = new Error('This campaign is too large to import.');
        e.status = 413;
        throw e;
      }

      // Generate every Scene's Pyramid in the staging tree, reporting progress
      // over the socket (ADR-0017: a large import is slower and progress-reported).
      for (let i = 0; i < bgScenes.length; i += 1) {
        const scene = bgScenes[i];
        const native = natives[i];
        const { tiles } = await buildPyramid(staging, scene.id, scene.background.file, native, 'import');
        // Publish the server-measured Scene Space alongside the fresh descriptor.
        scene.background = { ...scene.background, w: native.w, h: native.h, tiles };
        broadcast({ type: 'import/progress', done: i + 1, total: bgScenes.length });
      }
    } catch (err) {
      await assets.removeCampaign(staging);
      const status = err.status ?? tileErrorStatus(err);
      return sendJson(res, status, { error: err.message });
    }

    // Phase C — promote the completed staging tree to the final campaign id. Only
    // after this rename do the fresh subtree's asset references resolve on disk.
    try {
      await assets.promoteCampaign(staging, fresh.id);
    } catch {
      await assets.removeCampaign(staging);
      await assets.removeCampaign(fresh.id);
      return sendJson(res, 500, { error: 'Import failed while finalising files; nothing was changed.' });
    }

    // Phase D — land the campaign in the library (assets already under its final
    // id), then persist it durably. A snapshot BEFORE the apply lets a flush
    // failure roll the in-memory library back to exactly what it was.
    const before = store.getState();
    const message =
      mode === 'replace'
        ? { type: 'campaign/import', campaign: fresh, replaceId: target }
        : { type: 'campaign/import', campaign: fresh };
    const nextState = store.apply(message);
    if (!nextState) {
      // The subtree normalised to nothing, or the Replace target vanished after
      // our re-check: remove the promoted dir so the untouched library never
      // references orphaned assets.
      await assets.removeCampaign(fresh.id);
      return sendJson(res, 409, { error: 'Could not import this campaign.' });
    }

    onChange?.(nextState);
    try {
      await flush();
    } catch {
      // The library never made it to disk. Undo the in-memory apply and remove
      // the promoted dir so the whole import is as if it never happened — the
      // clients were not told about the applied state yet, so nothing to unwind
      // there.
      store.restore(before);
      await assets.removeCampaign(fresh.id);
      return sendJson(res, 500, { error: 'Import failed while saving; nothing was changed.' });
    }

    // Now that the library is durable, tell every window.
    broadcast({ type: 'state', state: nextState });

    // An import is a create too, so post-boot commit observers (the app menu's
    // Open Campaign… / Recent rebuild — issue #92) must see it. Fanned out HERE,
    // after the durable save and broadcast, not beside the `onChange` above: a
    // flush failure rolls the apply back before this line, so a rolled-back import
    // never leaves a phantom campaign in the menu.
    fanoutCommit(nextState);

    // The replacement is the source of truth now, so the old campaign's assets
    // can go. Its library entry is already gone (its slot holds the import).
    if (mode === 'replace') await assets.removeCampaign(target);

    // After-import gate (ADR-0017, issue #88): the Presented Scene survives an
    // import (an Export never carries it, and a Replace of its campaign blanks the
    // Viewer), so it is normally already tiled — but ensure it defensively so no
    // import can ever leave a tileless Scene on the Viewer. Idempotent: a no-op
    // when nothing is presented or the Presented Scene already has a Pyramid.
    await ensurePresentedTiles();

    sendJson(res, 200, { ok: true, campaignId: fresh.id });
  }

  async function serveAsset(req, res) {
    if (!assets) return sendJson(res, 404, { error: 'not found' });
    const { pathname } = new URL(req.url, 'http://localhost');
    // /assets/:campaignId/:sceneId/:relPath — where relPath is a single
    // filename (background/overlay/fog) or a nested Tile path with its own
    // segments (tiles/<baseId>/<level>/<col>_<row>.webp; ADR-0017). Everything
    // past the sceneId is rejoined and handed to the resolver, which enforces
    // containment (lexical + symlink) so a nested path can't escape the Scene.
    const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.length < 4) return sendJson(res, 404, { error: 'not found' });
    const [, campaignId, sceneId, ...rest] = parts;
    const path = await assets.resolve(campaignId, sceneId, rest.join('/'));
    if (!path) return sendJson(res, 404, { error: 'not found' });
    try {
      const body = await readFile(path);
      // Scene assets are immutable at their URL: every background/overlay upload
      // mints a fresh filename, and the fog mask is fetched with a ?rev= buster.
      // So the browser may cache hard — a multi-MB map is re-downloaded only
      // when its URL genuinely changes, not on every render.
      res
        .writeHead(200, {
          'Content-Type': contentTypeFor(path),
          'Cache-Control': 'public, max-age=31536000, immutable',
        })
        .end(body);
    } catch {
      sendJson(res, 404, { error: 'not found' });
    }
  }

  wss.on('connection', (socket) => {
    // On connect/reconnect the server hands over the full current state, so a
    // freshly loaded DM View or Viewer restores exactly (spec, story 46).
    send(socket, { type: 'state', state: store.getState() });

    socket.on('message', async (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return; // ignore malformed frames
      }
      // A live Fog stroke is not a library edit — it mutates the reduced-resolution
      // mask buffer, which each client keeps its own copy of and replays through the
      // shared core (ADR-0006). So it never touches the store: relay it to every
      // other client (the painter already applied it locally; an echo would double
      // the stroke) so a reveal on the Presented Scene lands on the Viewer live. The
      // authoritative mask is persisted separately by the PUT below.
      if (message.type === 'fog/stroke') {
        if (message.id && Array.isArray(message.stamps)) {
          broadcast({ type: 'fog/stroke', id: message.id, stamps: message.stamps }, socket);
        }
        return;
      }

      // (Measurements used to ride an ephemeral relay here; they are persisted
      // Objects now — ADR-0007 — so they flow through the store like overlays.)

      // A dropped Ping is likewise ephemeral (spec, story 57): a fire-and-forget
      // attention marker, always shared (story 58), never persisted. Relay it to
      // the other windows (the Viewer, chiefly) so the ring the DM dropped appears
      // on the players' screen at the same spot. Like a Fog stroke the dropper
      // already animates its own ring, so it's not echoed back. The store never
      // sees it — a Ping is gone in a couple of seconds, so a client that joins
      // mid-ring simply misses it.
      if (message.type === 'ping/drop') {
        if (message.id && message.ping) {
          broadcast({ type: 'ping/drop', id: message.id, ping: message.ping }, socket);
        }
        return;
      }

      // The present/startup gate (ADR-0017, issue #88): a Scene must never reach
      // the Viewer without a Tile Pyramid. Presenting a legacy, tileless Scene
      // ensures its Pyramid HERE — in the handler, BEFORE the `present` reducer
      // applies and the state change broadcasts — because generation is async and
      // the reducer stays synchronous and pure. Ensuring is idempotent: a Scene
      // that already has Tiles, or has no background, or was cleared (sceneId
      // null) is a no-op. The await means the Tiles are on disk AND in the state
      // the present reducer reads, so the frame that first names the Scene as
      // Presented already carries the Pyramid the Viewer renders from.
      if (message.type === 'present' && message.sceneId) {
        await ensureSceneTiles(message.sceneId);
      }

      // A client-minted Campaign id (ADR-0018 §3.9): the create HONOURS a well-formed,
      // non-colliding id and otherwise REJECTS — it must never silently mint a
      // different id, which would strand the client's pending activation. The reducer
      // signals a reject only by returning null (indistinguishable from a stray no-op),
      // so check the reason first and echo it back on THIS socket, the non-state
      // channel the client clears its pending activation and shows the failure from.
      if (message.type === 'campaign/create') {
        const reason = store.createRejectionReason(message);
        if (reason) {
          send(socket, { type: 'campaign/create-rejected', id: message.id, reason });
          return;
        }
      }

      // Removing an image-backed Object retires its file — capture the filename
      // from the pre-change state, since the apply below drops the descriptor.
      const objectToPurge =
        message.type === 'object/remove' && assets ? objectFileFor(message) : null;

      const nextState = store.apply(message);
      if (!nextState) return;

      // Duplicating a Scene must bring its asset folder along, or the copy's
      // background and overlays (which reuse the originals' filenames) would
      // resolve to nothing. Do this before the broadcast so the copied files are
      // on disk by the time any window renders the new Scene.
      if (message.type === 'scene/duplicate' && assets) {
        const copy = duplicatedScene(nextState, message.id);
        if (copy) await assets.copyScene(copy.campaignId, message.id, copy.id);
      }

      // Autosave then broadcast. The library is DM-facing metadata; one broadcast
      // keeps every DM View in sync. The Viewer derives its output purely from the
      // Presented Scene, so a state frame from editing a non-presented Scene
      // leaves its rendering unchanged.
      commit(nextState);

      // The descriptor is gone from state now; delete the file it named.
      if (objectToPurge) {
        await assets.remove(objectToPurge.campaignId, message.id, objectToPurge.file);
      }
    });
  });

  return {
    http,
    wss,
    store,
    // The startup/after-import gate, exposed so the boot sequence can ensure the
    // restored Presented Scene is tiled before the port opens (ADR-0017, #88).
    ensurePresentedTiles,
    // Post-boot commit observer (issue #92): register `fn(nextState)` to run on
    // every commit, beside autosave. Returns an unsubscribe. The app menu uses it
    // to keep Open Campaign… / Recent live on create/delete/rename (ADR-0018 §6).
    subscribeCommit(fn) {
      commitSubscribers.push(fn);
      return () => {
        const i = commitSubscribers.indexOf(fn);
        if (i >= 0) commitSubscribers.splice(i, 1);
      };
    },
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

// Boot the server with explicit bind host and data directory. Extracted from
// the `isMain` block so Electron (issue #71) can start the exact same server
// without duplicating the load/persist/debounce/flush/shutdown logic.
//
// Signal handlers are intentionally NOT installed here — they belong to the
// host process. `npm start` installs SIGINT/SIGTERM below; Electron uses its
// own `before-quit` + `app.quit()` lifecycle and must not double-install them.
//
// Returns { server, store, port, flush(), close() }:
//   server  — the raw createServer handle (http, wss, store, listen, close)
//   store   — the live Store (for assertions / Electron IPC introspection)
//   port    — the actual bound port number
//   flush() — awaitable flush of the pending debounced save (safe to call
//             when nothing is pending; resolves immediately)
//   close() — flush then close all connections; awaitable
export async function startServer({ host = '127.0.0.1', dataDir = DATA_DIR, port = 0 } = {}) {
  // Restore the library from disk, then persist every change through the same
  // handle (autosave). This is the whole of ADR-0001's "survives a restart".
  // Saves are debounced: a drag commits at frame rate, and writing the whole
  // library per frame keeps the event loop busy serialising JSON. The trailing
  // write always lands, and the caller (isMain / Electron) flushes before exit.
  const persistence = createPersistence(dataDir);
  const assets = createAssetStore(dataDir);
  const store = new Store(await persistence.load());

  const SAVE_DEBOUNCE_MS = 400;
  let unsaved = null;
  let saveTimer = null;
  function flush() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!unsaved) return Promise.resolve();
    const state = unsaved;
    unsaved = null;
    return persistence.save(state);
  }

  const server = createServer({
    store,
    coalesceMs: 25,
    onChange: (state) => {
      unsaved = state;
      if (!saveTimer) saveTimer = setTimeout(flush, SAVE_DEBOUNCE_MS);
    },
    // The import path awaits a durable save before reporting success (ADR-0017),
    // so a committed import is on disk before the DM sees it land.
    flush,
    assets,
  });

  // Startup gate (ADR-0017, issue #88): a legacy Presented Scene restored from
  // saved state may carry a background but no Tile Pyramid. Ensure it BEFORE the
  // port opens, so the Viewer can never connect to a tileless Presented Scene —
  // there is no whole-image fallback for it to fall back to.
  await server.ensurePresentedTiles();

  const boundPort = await server.listen(port, host);

  return {
    server,
    store,
    port: boundPort,
    flush,
    // Forwarded so the app menu can observe commits without reaching into the
    // raw createServer handle (issue #92).
    subscribeCommit: server.subscribeCommit,
    close: async () => {
      await flush();
      await server.close();
    },
  };
}

// Start listening when run directly (`npm start`), not when imported by a test.
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  // Default to 0.0.0.0 so the Cloud Agent port-forward can reach the server
  // (ADR-0016: npm start binds all interfaces for in-browser dev testing;
  // Electron calls startServer with '127.0.0.1' directly).
  const host = process.env.HOST || '0.0.0.0';

  const handle = await startServer({ host, dataDir: DATA_DIR, port });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      await handle.flush();
      process.exit(0);
    });
  }

  console.log(`EmberForge Lite — DM View: http://${host}:${handle.port}/`);
}
