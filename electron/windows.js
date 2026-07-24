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
import {
  restoreBounds,
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  VIEWER_DEFAULT_WIDTH,
  VIEWER_DEFAULT_HEIGHT,
} from './window-bounds.js';
import { SECURE_WEB_PREFERENCES } from './web-preferences.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRELOAD = join(__dirname, 'preload.js');

// The window/taskbar icon. Ships inside the app (electron/**), so it resolves in
// dev and in the packaged build alike. macOS ignores the BrowserWindow icon (it
// uses the .app bundle's icns), so this drives Windows and Linux; the dock icon
// is set separately in main.js. Kept beside the runtime PNG the dock uses.
export const APP_ICON = join(__dirname, 'icon.png');

// The settings key the DM window's bounds persist under (#73). Its own key,
// distinct from #72's viewer.lastDisplay.
const DM_BOUNDS_KEY = 'dmWindow.bounds';

// Coalesce the flurry of move/resize events a single drag emits into one write.
const BOUNDS_SAVE_DEBOUNCE_MS = 400;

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

// Capture the DM window's current bounds + maximized state for persistence
// (#73). When maximized, `getBounds()` returns the maximized rect; the pre-
// maximize rect (what un-maximize restores to) is `getNormalBounds()`, so we
// save that as the geometry and the flag separately. restoreBounds re-clamps it
// on the next launch.
function boundsSnapshot(win) {
  const isMaximized = win.isMaximized();
  const rect = isMaximized ? win.getNormalBounds() : win.getBounds();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, isMaximized };
}

// Create the DM View window and point it at the loopback server's `/` route
// (index.html — the DM app). The renderer is locked down per ADR-0016:
// contextIsolation on, nodeIntegration off, everything the page needs crosses
// the preload bridge.
//
// `settings` + `screen` (#73) drive window-bounds memory: the saved rect is
// clamped to a currently-available display on open (restoreBounds — off-screen or
// missing falls back to a centred default), and the current bounds are saved,
// debounced, on move/resize and on close. When the saved state was maximized we
// restore the pre-maximize rect and then maximize on top of it, so un-maximizing
// lands where the DM last had the floating window.
export function createDmWindow(url, { settings = null, screen = null } = {}) {
  const saved = settings ? settings.get(DM_BOUNDS_KEY, null) : null;
  const displays = screen ? screen.getAllDisplays() : [];
  const restored = settings
    ? restoreBounds(saved, displays)
    : { x: undefined, y: undefined, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, isMaximized: false };

  dmWindow = new BrowserWindow({
    x: restored.x,
    y: restored.y,
    width: restored.width,
    height: restored.height,
    icon: APP_ICON,
    show: false, // reveal once painted, so there's no white flash on load
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: PRELOAD,
    },
  });

  if (restored.isMaximized) dmWindow.maximize();

  dmWindow.once('ready-to-show', () => dmWindow.show());

  // Persist bounds on move/resize (debounced — one drag fires many events) and
  // on the maximize/unmaximize toggles. The close save is synchronous (settings
  // writes are), so the final geometry lands even as the window tears down.
  if (settings) {
    let saveTimer = null;
    const saveBounds = () => {
      if (!dmWindow || dmWindow.isDestroyed()) return;
      settings.set(DM_BOUNDS_KEY, boundsSnapshot(dmWindow));
    };
    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(saveBounds, BOUNDS_SAVE_DEBOUNCE_MS);
    };
    dmWindow.on('move', scheduleSave);
    dmWindow.on('resize', scheduleSave);
    dmWindow.on('maximize', saveBounds);
    dmWindow.on('unmaximize', saveBounds);
    dmWindow.on('close', () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveBounds();
    });
  }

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
    width: VIEWER_DEFAULT_WIDTH,
    height: VIEWER_DEFAULT_HEIGHT,
    icon: APP_ICON,
    show: false,
    frame: !fullscreen, // chrome-free on the chosen monitor; framed when windowed
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: PRELOAD,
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

// Close the open Viewer from the menu. A fullscreen, chrome-free Viewer has no
// close button of its own, so this is the DM's way out. No-op with no Viewer;
// the `closed` handler above nulls the reference and stops the sleep guard.
export function closeViewer() {
  if (!viewerWindow) return;
  viewerWindow.close();
}
