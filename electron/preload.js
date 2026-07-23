// The preload bridge: the single, controlled seam between the locked-down
// renderer (contextIsolation on, nodeIntegration off — ADR-0016) and the main
// process. It exposes one namespace, `window.emberforge`, that later tickets
// extend — #72 (which view am I / pick a display), #74 (native Export/Import
// dialogs), #75 (OS drag-and-drop). The DM View skeleton needs nothing from the
// main process yet, so the surface is deliberately near-empty; it exists to fix
// the pattern (a frozen, namespaced, typed-by-convention API) before those
// tickets bolt onto it.

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('emberforge', {
  // Marks the page as running inside the desktop shell (vs. a plain browser
  // against `npm start`), so the web client can light up native-only
  // affordances behind a capability check instead of sniffing the user agent.
  isDesktop: true,
});
