// Pure per-scene DM View state core (ticket 08, ADR-0012). No DOM, no network,
// no server state — just serialize/deserialize of the remembered view state and
// a versioned localStorage store keyed by scene id.
//
// What's remembered per Scene (all DM-View chrome, never synced, never written
// into the scene document — ADR-0012): the Fog display toggle, Apply Lighting
// toggle, wall lines, Snap-to-Grid toggle + snap-size fraction, the DM's editor
// pan/zoom, the Group collapse state, and the object-list type filter. Grid
// config is already per-Scene in the scene doc and is deliberately not touched
// here. (The `fog` bit replaced the old `workLight` bit in fix 06 — see the
// migration in deserializeViewState.)
//
// The store takes a Storage-shaped object (getItem/setItem/removeItem) rather
// than reaching for window.localStorage itself, so it is DOM-free and testable
// and so app.js can pass `null` when storage is unavailable (private-mode
// throws) without every call site guarding.

// All state lives under one key as a single versioned blob: { version, scenes }
// where scenes maps sceneId → the serialized per-scene state. One blob keeps the
// prune-on-load cheap (rewrite one key) and namespaces everything so nothing
// collides with other emberforge localStorage (there is none today, but the
// prefix makes the intent explicit).
export const STORAGE_KEY = 'emberforge.dmViewState';
export const STORAGE_VERSION = 1;

// The snap-size fractions the status bar offers (½, ¼, ⅛). A stored fraction
// outside this set is treated as corrupt and falls back to the default.
const SNAP_FRACTIONS = [0.5, 0.25, 0.125];

// Today's boot values — the defaults when a Scene has no stored state. Kept in
// one place so app.js and the tests agree on "a fresh view".
export const DEFAULT_VIEW_STATE = Object.freeze({
  fog: true,
  lightPreview: false,
  wallLines: true,
  snapMode: false,
  snapFraction: 0.5,
  view: Object.freeze({ zoom: 1, panX: 0, panY: 0 }),
  collapsedGroups: Object.freeze([]),
  activeTypeFilters: Object.freeze([]),
});

// Turn the live app fields (Sets, the mutable view object) into a plain,
// JSON-safe object ready to persist. Sets become arrays; the view is copied.
export function serializeViewState(live) {
  const s = live ?? {};
  const v = s.view ?? {};
  return {
    fog: !!s.fog,
    lightPreview: !!s.lightPreview,
    wallLines: !!s.wallLines,
    snapMode: !!s.snapMode,
    snapFraction: s.snapFraction,
    view: { zoom: v.zoom, panX: v.panX, panY: v.panY },
    collapsedGroups: [...(s.collapsedGroups ?? [])],
    activeTypeFilters: [...(s.activeTypeFilters ?? [])],
  };
}

// A finite number or the fallback — guards every numeric field against NaN,
// strings, and null read back from a hand-mangled or partial blob.
function finiteOr(n, fallback) {
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

// Keep only the string members of a possibly-junk array → a Set. Non-arrays
// (missing, wrong type) yield an empty Set, so a corrupt filter/collapse blob
// silently degrades to "nothing collapsed / no filter" rather than throwing.
function stringSet(arr) {
  if (!Array.isArray(arr)) return new Set();
  return new Set(arr.filter((x) => typeof x === 'string'));
}

// Take a stored (or partial, or junk) plain object and produce a clean live
// state: every field defaulted and type-checked, Sets rebuilt. Never throws.
export function deserializeViewState(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const v = s.view && typeof s.view === 'object' ? s.view : {};
  const snap = SNAP_FRACTIONS.includes(s.snapFraction) ? s.snapFraction : DEFAULT_VIEW_STATE.snapFraction;
  return {
    // Fog display defaults on. A present `fog` bit wins; otherwise migrate a
    // legacy `workLight` bit — the old work light hid the fog, so `fog` is its
    // inverse. With neither present, fall back to the default (on). (fix 06)
    fog: 'fog' in s ? !!s.fog : 'workLight' in s ? !s.workLight : DEFAULT_VIEW_STATE.fog,
    lightPreview: !!s.lightPreview,
    // wallLines defaults true, so only an explicit stored value flips it off.
    wallLines: 'wallLines' in s ? !!s.wallLines : DEFAULT_VIEW_STATE.wallLines,
    snapMode: !!s.snapMode,
    snapFraction: snap,
    view: {
      zoom: finiteOr(v.zoom, 1),
      panX: finiteOr(v.panX, 0),
      panY: finiteOr(v.panY, 0),
    },
    collapsedGroups: stringSet(s.collapsedGroups),
    activeTypeFilters: stringSet(s.activeTypeFilters),
  };
}

// Read the whole versioned blob, or null if absent / corrupt / wrong version.
// Any read/parse failure is swallowed: storage is a convenience, never a
// dependency, so a bad blob just means "no remembered state".
function readBlob(store) {
  if (!store) return null;
  let raw;
  try {
    raw = store.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let blob;
  try {
    blob = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!blob || blob.version !== STORAGE_VERSION || !blob.scenes || typeof blob.scenes !== 'object') {
    return null;
  }
  return blob;
}

// Write the blob back. Swallows quota/private-mode failures — persisting view
// chrome must never break the app.
function writeBlob(store, blob) {
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(blob));
  } catch {
    // storage full or unavailable — the view still works, just not remembered
  }
}

// Load one Scene's remembered state as clean live state, or defaults when
// nothing is stored for it (or storage is unavailable).
export function loadSceneViewState(store, sceneId) {
  const blob = readBlob(store);
  return deserializeViewState(blob?.scenes?.[sceneId]);
}

// Write one Scene's live state through, merging into the existing blob so other
// scenes' entries survive. Coalescing is the caller's concern (write-through on
// each change is cheap — one small JSON blob).
export function saveSceneViewState(store, sceneId, live) {
  if (!store || !sceneId) return;
  const blob = readBlob(store) ?? { version: STORAGE_VERSION, scenes: {} };
  blob.scenes[sceneId] = serializeViewState(live);
  writeBlob(store, blob);
}

// Drop stored entries for scene ids no longer in the library (deleted scenes
// leave orphaned keys — ADR-0012). `liveIds` may be an array or a Set. No-op
// when nothing is pruned, so a clean load doesn't churn storage.
export function pruneViewState(store, liveIds) {
  const blob = readBlob(store);
  if (!blob) return;
  const live = liveIds instanceof Set ? liveIds : new Set(liveIds ?? []);
  let changed = false;
  for (const id of Object.keys(blob.scenes)) {
    if (!live.has(id)) {
      delete blob.scenes[id];
      changed = true;
    }
  }
  if (changed) writeBlob(store, blob);
}
