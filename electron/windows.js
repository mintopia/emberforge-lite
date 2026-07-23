// Window creation and the module-level references the app lifecycle reaches for.
// Two windows live here: the DM View (loopback `/`) and the native Viewer
// (loopback `/viewer.html`) that #72 adds. The single-instance handler focuses
// the DM window; #73's menu drives the Viewer's move-to-display / toggle-
// fullscreen through the seams exported here. Kept out of main.js so window
// construction and the app-event wiring stay separable.

import { BrowserWindow, powerSaveBlocker } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { createDisplaySleepGuard } from './sleep-guard.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRELOAD = join(__dirname, 'preload.js');

// The one DM View window. Held at module scope so `second-instance` can focus
// the running app rather than spawn a second one.
let dmWindow = null;

// The native Viewer window (#72). Also module-scope so #73's menu can act on it
// (move display, toggle fullscreen) and so opening the Viewer a second time
// re-focuses the one window rather than stacking another.
let viewerWindow = null;

// Keeps the screen awake while the Viewer is open (#72). One guard for the app's
// lifetime; it starts when a Viewer opens and stops on its `closed`, by any path.
const sleepGuard = createDisplaySleepGuard(powerSaveBlocker);

export function getDmWindow() {
  return dmWindow;
}

export function getViewerWindow() {
  return viewerWindow;
}

// Create the DM View window and point it at the loopback server's `/` route
// (index.html — the DM app). The renderer is locked down per ADR-0016:
// contextIsolation on, nodeIntegration off, everything the page needs crosses
// the preload bridge.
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

// Create the native Viewer window (#72). `display` (an Electron Display) chooses
// the monitor; when it's given, the window is positioned on that display's
// bounds and taken fullscreen + chrome-free (the multi-display path). With no
// display it's a normal resizable window on the default monitor (single-display).
// The renderer is the same locked-down web content the DM View uses — the Viewer
// page needs nothing from the main process, so it rides the existing preload.
//
// The display-sleep guard starts here and stops on `closed`, so the screen is
// held awake exactly for the window's life, however it is closed.
export function createViewerWindow({ url, display = null } = {}) {
  // Reopening focuses the existing window rather than stacking a second Viewer.
  if (viewerWindow) {
    if (viewerWindow.isMinimized()) viewerWindow.restore();
    viewerWindow.focus();
    return viewerWindow;
  }

  const fullscreen = display != null;
  const options = {
    width: 1280,
    height: 720,
    show: false,
    frame: !fullscreen, // chrome-free on the chosen monitor; framed when windowed
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (display) {
    // Land the window on the target monitor first, then go fullscreen there — a
    // fullscreen flag alone would open on whichever display Electron defaults to.
    options.x = display.bounds.x;
    options.y = display.bounds.y;
  }

  viewerWindow = new BrowserWindow(options);

  viewerWindow.once('ready-to-show', () => {
    viewerWindow.show();
    if (fullscreen) viewerWindow.setFullScreen(true);
  });
  viewerWindow.on('closed', () => {
    viewerWindow = null;
    sleepGuard.stop(); // normal sleep resumes the instant the Viewer is gone
  });

  sleepGuard.start();
  viewerWindow.loadURL(url);
  return viewerWindow;
}

// Move the open Viewer to another monitor and go fullscreen there (#73's menu:
// "move Viewer to display"). No-op when there's no Viewer. Leaves fullscreen
// first so the reposition takes on the framed window, then re-enters it on the
// new bounds — some platforms ignore a bounds change while fullscreen.
export function moveViewerToDisplay(display) {
  if (!viewerWindow || !display) return;
  viewerWindow.setFullScreen(false);
  viewerWindow.setBounds(display.bounds);
  viewerWindow.setFullScreen(true);
}

// Toggle the Viewer's fullscreen (#73's menu). No-op with no Viewer.
export function toggleViewerFullscreen() {
  if (!viewerWindow) return;
  viewerWindow.setFullScreen(!viewerWindow.isFullScreen());
}
