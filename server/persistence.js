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

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { emptyLibrary } from './store.js';

const LIBRARY_FILE = 'library.json';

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
