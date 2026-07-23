// The locked-down webPreferences triple every BrowserWindow in the app must
// carry (ADR-0016): contextIsolation on, nodeIntegration off, sandbox on. Before
// this was extracted, the triple was hand-copied into four window constructions
// (the DM View and Viewer in windows.js, the Identify flash windows and the
// display picker in viewer.js) — spreading this constant instead means a future
// window can't silently omit a lockdown flag by typo or oversight.
//
// Frozen so a call site can extend it (`{ ...SECURE_WEB_PREFERENCES, preload }`)
// but never mutate the shared object itself.
export const SECURE_WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
});
