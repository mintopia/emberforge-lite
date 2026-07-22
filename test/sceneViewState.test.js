// Unit tests for public/sceneViewState.js — the pure per-scene DM View state
// core (ticket 08, ADR-0012). Serialize/deserialize of the remembered view
// state and the versioned localStorage store, both DOM-free: the store takes a
// Storage-shaped object so it runs under node --test with a tiny fake.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VIEW_STATE,
  serializeViewState,
  deserializeViewState,
  loadSceneViewState,
  saveSceneViewState,
  pruneViewState,
  STORAGE_KEY,
  STORAGE_VERSION,
} from '../public/sceneViewState.js';

// A minimal in-memory Storage stand-in (getItem/setItem/removeItem) — enough
// for the store to read and write one JSON blob under STORAGE_KEY.
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    // test helper — inspect the raw blob
    _raw: () => map.get(STORAGE_KEY),
  };
}

// A fully-populated, non-default live state for round-trip tests.
const LIVE = {
  fog: false,
  lightPreview: true,
  wallLines: false,
  snapMode: true,
  snapFraction: 0.25,
  view: { zoom: 2, panX: -120, panY: 40 },
  collapsedGroups: new Set(['g1', 'g2']),
  activeTypeFilters: new Set(['wall', 'door']),
};

// --- DEFAULT_VIEW_STATE ---

test('DEFAULT_VIEW_STATE matches today’s boot values', () => {
  assert.equal(DEFAULT_VIEW_STATE.fog, true);
  assert.equal(DEFAULT_VIEW_STATE.lightPreview, false);
  assert.equal(DEFAULT_VIEW_STATE.wallLines, true);
  assert.equal(DEFAULT_VIEW_STATE.snapMode, false);
  assert.equal(DEFAULT_VIEW_STATE.snapFraction, 0.5);
  assert.deepEqual(DEFAULT_VIEW_STATE.view, { zoom: 1, panX: 0, panY: 0 });
  assert.deepEqual(DEFAULT_VIEW_STATE.collapsedGroups, []);
  assert.deepEqual(DEFAULT_VIEW_STATE.activeTypeFilters, []);
});

// --- serializeViewState ---

test('serializeViewState turns live fields into a plain JSON-safe object', () => {
  const s = serializeViewState(LIVE);
  assert.deepEqual(s, {
    fog: false,
    lightPreview: true,
    wallLines: false,
    snapMode: true,
    snapFraction: 0.25,
    view: { zoom: 2, panX: -120, panY: 40 },
    collapsedGroups: ['g1', 'g2'],
    activeTypeFilters: ['wall', 'door'],
  });
});

test('serializeViewState output survives JSON round-trip (no Sets left)', () => {
  const s = serializeViewState(LIVE);
  const round = JSON.parse(JSON.stringify(s));
  assert.deepEqual(round, s);
});

// --- deserializeViewState ---

test('deserializeViewState fills defaults for an empty object', () => {
  const d = deserializeViewState({});
  assert.equal(d.fog, true);
  assert.equal(d.wallLines, true);
  assert.equal(d.snapMode, false);
  assert.equal(d.snapFraction, 0.5);
  assert.deepEqual(d.view, { zoom: 1, panX: 0, panY: 0 });
  assert.ok(d.collapsedGroups instanceof Set);
  assert.equal(d.collapsedGroups.size, 0);
  assert.ok(d.activeTypeFilters instanceof Set);
  assert.equal(d.activeTypeFilters.size, 0);
});

test('deserializeViewState round-trips serialized state back to live shape', () => {
  const d = deserializeViewState(serializeViewState(LIVE));
  assert.equal(d.fog, false);
  assert.equal(d.wallLines, false);
  assert.equal(d.snapMode, true);
  assert.equal(d.snapFraction, 0.25);
  assert.deepEqual(d.view, { zoom: 2, panX: -120, panY: 40 });
  assert.deepEqual([...d.collapsedGroups], ['g1', 'g2']);
  assert.deepEqual([...d.activeTypeFilters], ['wall', 'door']);
});

test('deserializeViewState coerces booleans and ignores wrong-typed junk', () => {
  const d = deserializeViewState({
    fog: 0, // falsy → false
    wallLines: 0, // falsy → false
    snapMode: 1, // truthy → true
    collapsedGroups: 'nope', // not an array → empty Set
    activeTypeFilters: null, // not an array → empty Set
  });
  assert.equal(d.fog, false);
  assert.equal(d.wallLines, false);
  assert.equal(d.snapMode, true);
  assert.equal(d.collapsedGroups.size, 0);
  assert.equal(d.activeTypeFilters.size, 0);
});

// Legacy migration (fix 06): saved state predating the Fog toggle carries a
// `workLight` bit and no `fog`. Old work light hid the fog, so a stored
// `workLight:true` maps to fog OFF, and `workLight:false` (or absent) to fog on
// — the default. A present `fog` always wins over a stale `workLight`.
test('deserializeViewState migrates a legacy workLight bit to fog (inverted)', () => {
  assert.equal(deserializeViewState({ workLight: true }).fog, false);
  assert.equal(deserializeViewState({ workLight: false }).fog, true);
  // truthy/falsy legacy values coerce the same way
  assert.equal(deserializeViewState({ workLight: 'yes' }).fog, false);
  // a present fog bit wins over a stale workLight
  assert.equal(deserializeViewState({ fog: true, workLight: true }).fog, true);
  assert.equal(deserializeViewState({ fog: false, workLight: false }).fog, false);
});

test('deserializeViewState rejects an out-of-range snapFraction, falling to default', () => {
  assert.equal(deserializeViewState({ snapFraction: 3 }).snapFraction, 0.5);
  assert.equal(deserializeViewState({ snapFraction: 'x' }).snapFraction, 0.5);
  assert.equal(deserializeViewState({ snapFraction: 0.125 }).snapFraction, 0.125);
});

test('deserializeViewState clamps a non-finite or absent view to defaults', () => {
  assert.deepEqual(deserializeViewState({ view: null }).view, { zoom: 1, panX: 0, panY: 0 });
  assert.deepEqual(deserializeViewState({ view: { zoom: 'x', panX: null, panY: 5 } }).view, {
    zoom: 1,
    panX: 0,
    panY: 5,
  });
});

test('deserializeViewState keeps only string members of the id/type Sets', () => {
  const d = deserializeViewState({
    collapsedGroups: ['g1', 5, null, 'g2'],
    activeTypeFilters: ['wall', {}, 'door'],
  });
  assert.deepEqual([...d.collapsedGroups], ['g1', 'g2']);
  assert.deepEqual([...d.activeTypeFilters], ['wall', 'door']);
});

// --- loadSceneViewState / saveSceneViewState ---

test('loadSceneViewState returns defaults when nothing is stored', () => {
  const store = fakeStorage();
  const d = loadSceneViewState(store, 'scene-1');
  assert.equal(d.snapMode, false);
  assert.deepEqual([...d.collapsedGroups], []);
});

test('saveSceneViewState then loadSceneViewState round-trips per scene', () => {
  const store = fakeStorage();
  saveSceneViewState(store, 'scene-1', LIVE);
  const d = loadSceneViewState(store, 'scene-1');
  assert.equal(d.snapMode, true);
  assert.equal(d.snapFraction, 0.25);
  assert.deepEqual([...d.collapsedGroups], ['g1', 'g2']);
  assert.deepEqual(d.view, { zoom: 2, panX: -120, panY: 40 });
});

test('saveSceneViewState keys state independently per scene', () => {
  const store = fakeStorage();
  saveSceneViewState(store, 'scene-1', { ...LIVE, snapMode: true });
  saveSceneViewState(store, 'scene-2', { ...LIVE, snapMode: false, snapFraction: 0.5 });
  assert.equal(loadSceneViewState(store, 'scene-1').snapMode, true);
  assert.equal(loadSceneViewState(store, 'scene-2').snapMode, false);
  assert.equal(loadSceneViewState(store, 'scene-2').snapFraction, 0.5);
});

test('the stored blob is versioned', () => {
  const store = fakeStorage();
  saveSceneViewState(store, 'scene-1', LIVE);
  const blob = JSON.parse(store._raw());
  assert.equal(blob.version, STORAGE_VERSION);
  assert.ok(blob.scenes && typeof blob.scenes === 'object');
});

test('a stored blob of a different version is ignored (defaults returned)', () => {
  const store = fakeStorage({
    [STORAGE_KEY]: JSON.stringify({
      version: STORAGE_VERSION + 99,
      scenes: { 'scene-1': { snapMode: true } },
    }),
  });
  assert.equal(loadSceneViewState(store, 'scene-1').snapMode, false);
});

test('a corrupt (non-JSON) blob is tolerated — defaults returned, no throw', () => {
  const store = fakeStorage({ [STORAGE_KEY]: '{not json' });
  assert.doesNotThrow(() => loadSceneViewState(store, 'scene-1'));
  assert.equal(loadSceneViewState(store, 'scene-1').snapMode, false);
});

test('load/save tolerate a null store (no localStorage available)', () => {
  assert.doesNotThrow(() => saveSceneViewState(null, 'scene-1', LIVE));
  assert.doesNotThrow(() => loadSceneViewState(null, 'scene-1'));
  assert.equal(loadSceneViewState(null, 'scene-1').snapMode, false);
});

// --- pruneViewState ---

test('pruneViewState drops keys for scene ids not in the live set', () => {
  const store = fakeStorage();
  saveSceneViewState(store, 'scene-1', LIVE);
  saveSceneViewState(store, 'scene-2', LIVE);
  saveSceneViewState(store, 'ghost', LIVE);
  pruneViewState(store, ['scene-1', 'scene-2']);
  const blob = JSON.parse(store._raw());
  assert.deepEqual(Object.keys(blob.scenes).sort(), ['scene-1', 'scene-2']);
});

test('pruneViewState is a no-op when every stored scene still exists', () => {
  const store = fakeStorage();
  saveSceneViewState(store, 'scene-1', LIVE);
  const before = store._raw();
  pruneViewState(store, ['scene-1', 'scene-2', 'scene-3']);
  assert.equal(store._raw(), before);
});

test('pruneViewState tolerates a null store and an empty store', () => {
  assert.doesNotThrow(() => pruneViewState(null, ['scene-1']));
  const store = fakeStorage();
  assert.doesNotThrow(() => pruneViewState(store, ['scene-1']));
});

test('pruneViewState accepts a Set of live ids as well as an array', () => {
  const store = fakeStorage();
  saveSceneViewState(store, 'scene-1', LIVE);
  saveSceneViewState(store, 'ghost', LIVE);
  pruneViewState(store, new Set(['scene-1']));
  const blob = JSON.parse(store._raw());
  assert.deepEqual(Object.keys(blob.scenes), ['scene-1']);
});
