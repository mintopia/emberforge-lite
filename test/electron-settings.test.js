// Seam — the desktop settings store (issue #72; reused by #73 for window bounds
// and recent campaigns). A minimal JSON key/value store under a directory the
// caller provides, so it can be exercised against a temp dir under `node --test`
// with no `electron` runtime. The real app passes app.getPath('userData').

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSettings } from '../electron/settings.js';

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'ef-settings-'));
}

test('get returns the fallback when nothing is stored', async () => {
  const dir = await tempDir();
  try {
    const settings = createSettings(dir);
    assert.equal(settings.get('missing', 'fallback'), 'fallback');
    assert.equal(settings.get('missing'), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('set then get round-trips a value in the same instance', async () => {
  const dir = await tempDir();
  try {
    const settings = createSettings(dir);
    settings.set('lastDisplay', { id: 7, label: 'DELL' });
    assert.deepEqual(settings.get('lastDisplay'), { id: 7, label: 'DELL' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('set persists to settings.json and a fresh instance reads it back', async () => {
  const dir = await tempDir();
  try {
    createSettings(dir).set('recent', ['a', 'b']);
    // A brand-new instance (a fresh app launch) must see the persisted value.
    const reloaded = createSettings(dir);
    assert.deepEqual(reloaded.get('recent'), ['a', 'b']);
    // And it really landed on disk as JSON at the documented path.
    const onDisk = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));
    assert.deepEqual(onDisk.recent, ['a', 'b']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('set creates the settings directory if it does not exist yet', async () => {
  const dir = await tempDir();
  try {
    // A first launch may not have created userData yet; the store must not fail.
    const nested = join(dir, 'not', 'there', 'yet');
    const settings = createSettings(nested);
    settings.set('k', 1);
    assert.equal(createSettings(nested).get('k'), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('multiple keys coexist and later writes do not clobber earlier ones', async () => {
  const dir = await tempDir();
  try {
    const settings = createSettings(dir);
    settings.set('a', 1);
    settings.set('b', 2);
    const reloaded = createSettings(dir);
    assert.equal(reloaded.get('a'), 1);
    assert.equal(reloaded.get('b'), 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a corrupt settings.json degrades to empty rather than throwing', async () => {
  const dir = await tempDir();
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'settings.json'), '{ not valid json', 'utf8');
    const settings = createSettings(dir);
    // Reads fall back; a subsequent write repairs the file.
    assert.equal(settings.get('anything', 'def'), 'def');
    settings.set('fixed', true);
    assert.equal(createSettings(dir).get('fixed'), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
