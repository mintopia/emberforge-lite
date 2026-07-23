// Window creation and the module-level references the app lifecycle reaches for
// (the single-instance handler restores+focuses the DM window; #72 will add the
// Viewer window beside it here). Kept out of main.js so window construction and
// the app-event wiring stay separable.

import { BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRELOAD = join(__dirname, 'preload.js');

// The one DM View window. Held at module scope so `second-instance` can focus
// the running app rather than spawn a second one. #72 adds `viewerWindow` here.
let dmWindow = null;

export function getDmWindow() {
  return dmWindow;
}

// Create the DM View window and point it at the loopback server's `/` route
// (index.html — the DM app; the Viewer is /viewer.html, a native window in #72).
// The renderer is locked down per ADR-0016: contextIsolation on, nodeIntegration
// off, everything the page needs crosses the preload bridge.
export function createDmWindow(url) {
  dmWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false, // reveal once painted, so there's no white flash on load
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  dmWindow.once('ready-to-show', () => dmWindow.show());
  dmWindow.on('closed', () => {
    dmWindow = null;
  });

  dmWindow.loadURL(url);
  return dmWindow;
}

// Bring the existing DM window to the front — un-minimise, then focus. Used by
// the single-instance handler when a second launch is folded into the first.
export function focusDmWindow() {
  if (!dmWindow) return;
  if (dmWindow.isMinimized()) dmWindow.restore();
  dmWindow.focus();
}
