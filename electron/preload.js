// The preload bridge: the single, controlled seam between the locked-down
// renderer (contextIsolation on, nodeIntegration off — ADR-0016) and the main
// process. It exposes one namespace, `window.emberforge`, that later tickets
// extend — #72 (which view am I / pick a display), #74 (native Export/Import
// dialogs), #75 (OS drag-and-drop). The DM View skeleton needs nothing from the
// main process yet, so the surface is deliberately near-empty; it exists to fix
// the pattern (a frozen, namespaced, typed-by-convention API) before those
// tickets bolt onto it.

const { contextBridge, ipcRenderer } = require('electron');

// The IPC channel names, kept in lock-step with electron/dialogs.js. (This file
// runs in the sandboxed preload, which can't `import` the ESM module, so the two
// string pairs are duplicated deliberately — a mismatch would surface instantly
// as a dead Export/Import in the desktop build.)
const IPC_SAVE_EXPORT = 'dialogs:saveCampaignExport';
const IPC_PICK_IMPORT = 'dialogs:pickCampaignImportFile';
// …and with electron/app-menu.js, for the Edit menu's Undo/Redo state.
const IPC_EDIT_MENU_STATE = 'menu:editState';

contextBridge.exposeInMainWorld('emberforge', {
  // Marks the page as running inside the desktop shell (vs. a plain browser
  // against `npm start`), so the web client can light up native-only
  // affordances behind a capability check instead of sniffing the user agent.
  isDesktop: true,

  // Native Export (#74): show a Save As dialog seeded with `suggestedName`, then
  // fetch the campaign archive from the loopback server and write it to the
  // chosen path in the main process. Resolves { canceled: true } if the DM backs
  // out, or { path } once written. The renderer gates this on isDesktop and falls
  // back to the browser <a download> otherwise.
  saveCampaignExport: ({ campaignId, suggestedName }) =>
    ipcRenderer.invoke(IPC_SAVE_EXPORT, { campaignId, suggestedName }),

  // Native Import (#74): show an Open dialog filtered to campaign archives and
  // return the chosen file's bytes for the renderer's existing peek → collision
  // (Keep Both / Replace) → commit flow. Resolves { canceled: true } if the DM
  // backs out, or { name, data } where `data` is the archive as a base64 string.
  pickCampaignImportFile: () => ipcRenderer.invoke(IPC_PICK_IMPORT),

  // The Edit menu's Undo / Redo (#103, ADR-0021). The Undo History is
  // DM-View-local, so the native menu can't read it — the renderer pushes the top
  // of each stack ({ canUndo, canRedo, undoLabel, redoLabel }) and the main
  // process relabels and greys the two items. Fire-and-forget: the menu is a
  // mirror of the DM View's state, and nothing is ever read back.
  setEditMenuState: (state) => ipcRenderer.send(IPC_EDIT_MENU_STATE, state),
});
