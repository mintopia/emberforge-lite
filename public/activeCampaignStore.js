// Client-side persistence of the Active Campaign across launches (ADR-0018 §4,
// ADR-0012 idiom). A tiny versioned record — { activeCampaignId, editingSceneId }
// — in localStorage, so relaunching resumes the last Campaign the DM was working
// in (and its last-open Scene). DM-View-local, never synced: the Viewer keys off
// presentedSceneId and never knew about the Active Campaign.
//
// Same shape as sceneViewState.js: takes a Storage-shaped handle (getItem /
// setItem / removeItem) rather than reaching for window.localStorage, so it is
// DOM-free and testable, and app.js can pass `null` when storage is unavailable
// (a private-mode SecurityError) without every call site guarding — the missing
// record simply degrades to "not remembered" → Landing, never a blank app.

// One key, one small versioned blob: { version, activeCampaignId, editingSceneId }.
// A namespaced prefix so it never collides with the per-scene view-state blob
// (sceneViewState.js) or any future emberforge localStorage.
export const STORAGE_KEY = 'emberforge.activeCampaign';
export const STORAGE_VERSION = 1;

// Read the remembered record, or null when absent / corrupt / wrong version /
// storage unavailable, or when it names no Campaign (Landing — nothing to resume).
// Any read/parse failure is swallowed: persistence is a convenience, never a
// dependency, so a bad blob just means "not remembered" (→ Landing).
export function loadRememberedActive(store) {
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
  if (!blob || blob.version !== STORAGE_VERSION) return null;
  const activeCampaignId = typeof blob.activeCampaignId === 'string' ? blob.activeCampaignId : null;
  // No Campaign remembered is the Landing state — nothing to resume.
  if (!activeCampaignId) return null;
  const editingSceneId = typeof blob.editingSceneId === 'string' ? blob.editingSceneId : null;
  return { activeCampaignId, editingSceneId };
}

// Write the remembered record through. A null activeCampaignId — a Close, or a
// launch that landed on Landing — clears the record rather than storing a
// "nothing active" blob, so the next launch resumes nothing. Swallows quota /
// private-mode failures: persisting the Active Campaign must never break the app.
export function saveRememberedActive(store, { activeCampaignId = null, editingSceneId = null } = {}) {
  if (!store) return;
  try {
    if (!activeCampaignId) {
      store.removeItem(STORAGE_KEY);
      return;
    }
    store.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: STORAGE_VERSION, activeCampaignId, editingSceneId: editingSceneId ?? null }),
    );
  } catch {
    // storage full or unavailable — the app still works, just not remembered
  }
}

// Drop the remembered record when its Campaign is no longer in the library — a
// Campaign deleted between launches (ADR-0012 prune-on-load). `liveCampaignIds`
// may be an array or a Set. No-op when the record still points at a live Campaign
// (or there is none), so a clean load doesn't churn storage.
export function pruneRememberedActive(store, liveCampaignIds) {
  const record = loadRememberedActive(store);
  if (!record) return;
  const live = liveCampaignIds instanceof Set ? liveCampaignIds : new Set(liveCampaignIds ?? []);
  if (!live.has(record.activeCampaignId)) {
    try {
      store.removeItem(STORAGE_KEY);
    } catch {
      // unavailable — nothing to prune, and the app is unaffected
    }
  }
}
