// Preload bridge for the display picker window (issue #72). The picker renderer
// is locked down like every other (contextIsolation on, nodeIntegration off,
// sandbox on), so it reaches the main process only through this frozen namespace.
//
// The display list + pre-selected index are handed in through the window's
// `additionalArguments` (a `--ef-picker=<json>` flag on process.argv) rather than
// an async IPC round-trip, so the list is available synchronously as the page
// first paints. Confirm/cancel/identify go back the other way over ipcRenderer.

const { contextBridge, ipcRenderer } = require('electron');

// Pull the payload the main process attached to this window's arguments.
function readPayload() {
  const prefix = '--ef-picker=';
  const arg = process.argv.find((a) => a.startsWith(prefix));
  if (!arg) return { displays: [], preselect: 0 };
  try {
    return JSON.parse(decodeURIComponent(arg.slice(prefix.length)));
  } catch {
    return { displays: [], preselect: 0 };
  }
}

const payload = readPayload();

contextBridge.exposeInMainWorld('viewerPicker', {
  // The displays to list and which to pre-select (the last-used monitor).
  displays: payload.displays,
  preselect: payload.preselect,
  // Confirm the choice: the main process opens the Viewer on displays[index].
  confirm(index) {
    ipcRenderer.send('viewer-picker:confirm', index);
  },
  // Flash the Identify numbers across every screen.
  identify() {
    ipcRenderer.send('viewer-picker:identify');
  },
});
