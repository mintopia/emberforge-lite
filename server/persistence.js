// On-disk persistence for the library (ADR-0001: the local server owns storage;
// data is plain JSON on disk, hand-editable and easy to back up).
//
// The whole library — Campaigns, their Scenes, and the Presented Scene — lives
// in a single `library.json` under the data directory. Per-Scene asset folders
// (background image, fog mask) arrive with later tickets and sit alongside this
// index; keeping the metadata in one readable file is the minimal thing that
// satisfies "persists on disk and survives a restart" for the library itself.
//
// Writes are atomic (temp file + rename) so a crash mid-write can never leave a
// truncated, unparseable library, and they are serialised through a single
// promise chain so overlapping autosaves land in order without clobbering.

import { cp, mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

import { emptyLibrary } from './store.js';

const LIBRARY_FILE = 'library.json';
const ASSETS_ROOT = 'campaigns';

// A persistence handle bound to one data directory. `load()` restores the saved
// library (or a fresh empty one on first run / unreadable file); `save(state)`
// writes it back, autosave-style, one write at a time.
export function createPersistence(dir) {
  const file = join(dir, LIBRARY_FILE);
  let queue = Promise.resolve();

  async function load() {
    let raw;
    try {
      raw = await readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return emptyLibrary(); // first run: nothing saved yet
      throw err;
    }
    try {
      return JSON.parse(raw);
    } catch {
      // A corrupt file shouldn't brick startup; fall back to empty rather than
      // crash. (The bad file is left in place so the DM can inspect/recover it.)
      return emptyLibrary();
    }
  }

  function save(state) {
    // Chain every save so writes never interleave; swallow nothing — a rejected
    // link is surfaced but doesn't poison the chain for the next save.
    queue = queue.then(
      () => writeAtomically(file, state),
      () => writeAtomically(file, state),
    );
    return queue;
  }

  return { file, load, save };
}

async function writeAtomically(file, state) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
  await rename(tmp, file); // atomic on the same filesystem
}

// The on-disk home for Scene assets (background images now; overlays and the fog
// mask later). Each Scene owns a folder nested under its Campaign, so the library
// is self-contained and portable as a tree of folders (spec, story 11; ADR-0001):
//
//   <dir>/campaigns/<campaignId>/scenes/<sceneId>/<filename>
//
// The server writes here after receiving an upload and reads here when serving an
// asset back to the client; the client never touches disk. Ids are server-minted
// UUIDs, but `resolve()` still refuses any filename that would escape the Scene's
// folder, since it is handed a client-supplied path segment from an asset URL.
export function createAssetStore(dir) {
  const base = join(dir, ASSETS_ROOT);

  function sceneDir(campaignId, sceneId) {
    return join(base, seg(campaignId), 'scenes', seg(sceneId));
  }

  async function save(campaignId, sceneId, filename, bytes) {
    const folder = sceneDir(campaignId, sceneId);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, seg(filename)), bytes);
  }

  // Read an asset's bytes back for export — the one place the server reads a
  // Scene file into memory rather than streaming it from disk to the socket.
  // Returns null (not a throw) when the file isn't there: an export reflects
  // what's currently on disk, so a descriptor pointing at a since-deleted file
  // is simply skipped, never a 500.
  async function read(campaignId, sceneId, filename) {
    try {
      return await readFile(join(sceneDir(campaignId, sceneId), seg(filename)));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function remove(campaignId, sceneId, filename) {
    try {
      await unlink(join(sceneDir(campaignId, sceneId), seg(filename)));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // already gone is fine
    }
  }

  // Duplicate a Scene's whole asset folder so the copy is self-contained and its
  // descriptors (which reuse the same filenames) resolve. A Scene with no assets
  // yet has no folder — nothing to copy, not an error.
  async function copyScene(campaignId, fromSceneId, toSceneId) {
    try {
      await cp(sceneDir(campaignId, fromSceneId), sceneDir(campaignId, toSceneId), {
        recursive: true,
      });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  // Remove a whole campaign's asset tree — every Scene folder beneath it. Used
  // by import: to roll back the bytes a failed import wrote (leaving disk exactly
  // as before), and to retire a replaced campaign's assets once its replacement
  // has fully landed. `force` makes a never-had-assets campaign (no folder yet) a
  // no-op rather than an error, like the other removers here.
  async function removeCampaign(campaignId) {
    await rm(join(base, seg(campaignId)), { recursive: true, force: true });
  }

  // Absolute path to an asset for serving, or null if `filename` tries to escape
  // the Scene's folder. Callers still handle a missing file (a 404) themselves.
  function resolve(campaignId, sceneId, filename) {
    const folder = sceneDir(campaignId, sceneId);
    const full = join(folder, filename);
    if (full !== join(folder, seg(filename)) || !full.startsWith(folder + sep)) return null;
    return full;
  }

  return { base, sceneDir, save, read, remove, copyScene, removeCampaign, resolve };
}

// Collapse a path segment to something that can't traverse the tree: no
// separators, no '..'. Server ids are safe UUIDs; this guards the one segment
// (an asset filename) that originates from a client-controlled URL.
function seg(value) {
  return String(value).replace(/[/\\]/g, '').replace(/\.\.+/g, '.');
}
