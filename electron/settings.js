// A tiny persistent key/value store for desktop settings — the last-used Viewer
// display for #72, and window bounds + recent campaigns for #73. Deliberately
// minimal: a single JSON object under `<dir>/settings.json`, read on construction
// and rewritten whole on every set. `dir` is injected (the app passes
// app.getPath('userData')) so the store carries no `electron` import and is unit-
// tested against a temp dir under `node --test`.
//
// Writes are synchronous: the payload is a handful of small keys, it is written
// on discrete user actions (choosing a display, closing a window) rather than in
// a hot path, and a synchronous write means the value is durable the instant set
// returns — including from a `before-quit` handler where the loop is unwinding.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function createSettings(dir) {
  const file = join(dir, 'settings.json');

  // Load once. A missing file is a fresh install; a corrupt one (a truncated
  // write, a hand-edit) degrades to empty rather than crashing the app — the
  // next set() rewrites it whole and repairs it.
  let data = {};
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) ?? {};
  } catch {
    data = {};
  }

  function get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
  }

  function set(key, value) {
    data[key] = value;
    mkdirSync(dir, { recursive: true }); // userData may not exist on first launch
    writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  }

  return { get, set };
}
