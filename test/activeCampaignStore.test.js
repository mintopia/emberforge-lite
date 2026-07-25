// Unit tests for public/activeCampaignStore.js — client-side persistence of the
// Active Campaign across launches (ADR-0018 §4, ADR-0012 idiom). A tiny versioned
// record { activeCampaignId, editingSceneId } in localStorage, so relaunching
// resumes the last Campaign the DM was working in (and its last-open Scene). Same
// shape as sceneViewState.js: the store takes a Storage-shaped handle, so it runs
// under node --test with a tiny fake, and a null handle (private-mode
// SecurityError) degrades to "not remembered" rather than a blank app.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadRememberedActive,
  saveRememberedActive,
  pruneRememberedActive,
  STORAGE_KEY,
  STORAGE_VERSION,
} from '../public/activeCampaignStore.js';

// A minimal in-memory Storage stand-in (getItem/setItem/removeItem) — enough for
// the store to read and write one JSON blob under STORAGE_KEY.
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    // test helpers
    _raw: () => map.get(STORAGE_KEY),
    _has: () => map.has(STORAGE_KEY),
  };
}

// A Storage-shaped handle whose every op throws — private mode's SecurityError.
const throwingStorage = {
  getItem() {
    throw new Error('SecurityError');
  },
  setItem() {
    throw new Error('SecurityError');
  },
  removeItem() {
    throw new Error('SecurityError');
  },
};

// --- save / load round-trip ---------------------------------------------------

test('saveRememberedActive then loadRememberedActive round-trips the record', () => {
  const store = fakeStorage();
  saveRememberedActive(store, { activeCampaignId: 'c1', editingSceneId: 's2' });
  assert.deepEqual(loadRememberedActive(store), { activeCampaignId: 'c1', editingSceneId: 's2' });
});

test('saveRememberedActive persists a versioned blob under STORAGE_KEY', () => {
  const store = fakeStorage();
  saveRememberedActive(store, { activeCampaignId: 'c1', editingSceneId: 's2' });
  const blob = JSON.parse(store._raw());
  assert.equal(blob.version, STORAGE_VERSION);
  assert.equal(blob.activeCampaignId, 'c1');
  assert.equal(blob.editingSceneId, 's2');
});

test('an empty Campaign (no Scene open) round-trips with a null editingSceneId', () => {
  const store = fakeStorage();
  saveRememberedActive(store, { activeCampaignId: 'c3', editingSceneId: null });
  assert.deepEqual(loadRememberedActive(store), { activeCampaignId: 'c3', editingSceneId: null });
});

// --- Close (null Campaign) clears the record ----------------------------------

test('saving a null Active Campaign (Close / Landing) clears the record', () => {
  const store = fakeStorage();
  saveRememberedActive(store, { activeCampaignId: 'c1', editingSceneId: 's2' });
  saveRememberedActive(store, { activeCampaignId: null, editingSceneId: null });
  assert.equal(store._has(), false);
  assert.equal(loadRememberedActive(store), null);
});

// --- load: nothing / corrupt / wrong version ----------------------------------

test('loadRememberedActive returns null when nothing is stored', () => {
  assert.equal(loadRememberedActive(fakeStorage()), null);
});

test('loadRememberedActive returns null on a corrupt (non-JSON) blob', () => {
  assert.equal(loadRememberedActive(fakeStorage({ [STORAGE_KEY]: 'not json{' })), null);
});

test('loadRememberedActive returns null on a wrong-version blob', () => {
  const raw = JSON.stringify({ version: STORAGE_VERSION + 1, activeCampaignId: 'c1', editingSceneId: 's2' });
  assert.equal(loadRememberedActive(fakeStorage({ [STORAGE_KEY]: raw })), null);
});

test('loadRememberedActive returns null when the stored Campaign id is missing/non-string', () => {
  const raw = JSON.stringify({ version: STORAGE_VERSION, activeCampaignId: 123, editingSceneId: 's2' });
  assert.equal(loadRememberedActive(fakeStorage({ [STORAGE_KEY]: raw })), null);
});

test('loadRememberedActive coerces a non-string editingSceneId to null', () => {
  const raw = JSON.stringify({ version: STORAGE_VERSION, activeCampaignId: 'c1', editingSceneId: 7 });
  assert.deepEqual(loadRememberedActive(fakeStorage({ [STORAGE_KEY]: raw })), {
    activeCampaignId: 'c1',
    editingSceneId: null,
  });
});

// --- prune-against-live-ids ---------------------------------------------------

test('pruneRememberedActive drops a record whose Campaign is no longer live', () => {
  const store = fakeStorage();
  saveRememberedActive(store, { activeCampaignId: 'gone', editingSceneId: 's1' });
  pruneRememberedActive(store, ['c1', 'c2']);
  assert.equal(store._has(), false);
  assert.equal(loadRememberedActive(store), null);
});

test('pruneRememberedActive keeps a record whose Campaign is still live', () => {
  const store = fakeStorage();
  saveRememberedActive(store, { activeCampaignId: 'c1', editingSceneId: 's2' });
  pruneRememberedActive(store, ['c1', 'c2']);
  assert.deepEqual(loadRememberedActive(store), { activeCampaignId: 'c1', editingSceneId: 's2' });
});

test('pruneRememberedActive accepts a Set of live ids', () => {
  const store = fakeStorage();
  saveRememberedActive(store, { activeCampaignId: 'c1', editingSceneId: 's2' });
  pruneRememberedActive(store, new Set(['c2']));
  assert.equal(loadRememberedActive(store), null);
});

test('pruneRememberedActive is a no-op when nothing is stored', () => {
  const store = fakeStorage();
  pruneRememberedActive(store, ['c1']);
  assert.equal(store._has(), false);
});

// --- private-mode degradation (null / throwing handle → not remembered) -------

test('a null storage handle degrades to "not remembered" without throwing', () => {
  assert.equal(loadRememberedActive(null), null);
  assert.doesNotThrow(() => saveRememberedActive(null, { activeCampaignId: 'c1', editingSceneId: 's1' }));
  assert.doesNotThrow(() => pruneRememberedActive(null, ['c1']));
});

test('a throwing storage handle (private-mode SecurityError) never crashes the app', () => {
  assert.equal(loadRememberedActive(throwingStorage), null);
  assert.doesNotThrow(() => saveRememberedActive(throwingStorage, { activeCampaignId: 'c1', editingSceneId: 's1' }));
  assert.doesNotThrow(() => pruneRememberedActive(throwingStorage, ['c1']));
});
