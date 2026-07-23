// The "Open Viewer" flow (issue #72), orchestrating the pure display logic
// (displays.js), the persisted last-used monitor (settings.js), the picker +
// Identify chrome, and the native Viewer window (windows.js).
//
// The existing in-app control opens the Viewer by calling
//   window.open('viewer.html', 'emberforge-viewer', ...)
// (public/app.js) — code this ticket must NOT touch. We intercept it in the main
// process: a `setWindowOpenHandler` on the DM window denies the popup when the
// requested URL is the Viewer and runs this native flow instead. So the web
// client is unchanged; the desktop shell quietly upgrades the same button.
//
// Single display → a normal resizable window. Two-or-more → a picker (pre-
// selecting the last-used monitor, with an Identify helper that flashes a big
// number on each screen); on confirm the Viewer opens fullscreen + chrome-free on
// the chosen display and the choice is remembered.

import { BrowserWindow, ipcMain } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  viewerOpenPlan,
  rememberedIdentity,
  resolveRemembered,
  preselectIndex,
  isViewerUrl,
  displayForRenderer,
} from './displays.js';
import { createViewerWindow, getViewerWindow, moveViewerToDisplay } from './windows.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PICKER_HTML = join(__dirname, 'viewer-picker.html');
const PICKER_PRELOAD = join(__dirname, 'picker-preload.js');
const IDENTIFY_HTML = join(__dirname, 'viewer-identify.html');

// How long the Identify numbers flash on each screen before auto-closing.
const IDENTIFY_MS = 1500;
const SETTINGS_KEY = 'viewer.lastDisplay';

// Flash a big number on every display, each in a transient frameless, always-on-
// top, click-through window over that display's bounds, all auto-closing after
// ~1.5s. Returns nothing; purely visual so the DM can tell which monitor is which.
function flashIdentify(displays) {
  const windows = displays.map((display, index) => {
    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setIgnoreMouseEvents(true); // click-through: never steals a click
    win.once('ready-to-show', () => win.showInactive());
    // The number is passed in the hash so the static page needs no preload/IPC.
    // loadFile resolves the path correctly across platforms (spaces, drive letters).
    win.loadFile(IDENTIFY_HTML, { hash: String(index + 1) });
    return win;
  });

  setTimeout(() => {
    for (const win of windows) if (!win.isDestroyed()) win.close();
  }, IDENTIFY_MS);
}

// Show the display picker and resolve to the chosen Electron Display, or null if
// the DM cancelled (closed the picker without confirming). A small locked-down
// BrowserWindow loading a local page; the display list and the pre-selected index
// cross the picker preload, and confirm/cancel/identify come back over IPC.
function pickDisplay(displays, remembered) {
  return new Promise((resolve) => {
    const preselect = preselectIndex(displays, remembered);
    const payload = {
      displays: displays.map(displayForRenderer),
      preselect,
    };

    const picker = new BrowserWindow({
      width: 460,
      height: 420,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'Choose Viewer display',
      show: false,
      webPreferences: {
        preload: PICKER_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        additionalArguments: [`--ef-picker=${encodeURIComponent(JSON.stringify(payload))}`],
      },
    });

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      ipcMain.removeListener('viewer-picker:confirm', onConfirm);
      ipcMain.removeListener('viewer-picker:identify', onIdentify);
      if (!picker.isDestroyed()) picker.close();
      resolve(result);
    };

    const onConfirm = (event, index) => {
      if (event.sender !== picker.webContents) return;
      finish(displays[index] ?? null);
    };
    const onIdentify = (event) => {
      if (event.sender !== picker.webContents) return;
      flashIdentify(displays);
    };

    ipcMain.on('viewer-picker:confirm', onConfirm);
    ipcMain.on('viewer-picker:identify', onIdentify);

    picker.once('ready-to-show', () => picker.show());
    picker.on('closed', () => finish(null)); // closing without confirm = cancel
    picker.loadFile(PICKER_HTML);
  });
}

// The whole flow, given the injected Electron `screen` and the settings store.
// Exported so #73's menu can reuse it for a "reopen Viewer" command. The single-
// vs-picker branch is the pure `viewerOpenPlan` (unit-tested); this executes it.
export async function openViewer({ viewerUrl, screen, settings }) {
  const displays = screen.getAllDisplays();
  const remembered = settings.get(SETTINGS_KEY, null);
  const plan = viewerOpenPlan(displays, remembered);

  if (plan.mode === 'single') {
    // One display (or none): a normal resizable window, no picker, no fullscreen.
    createViewerWindow({ url: viewerUrl });
    return;
  }

  const chosen = await pickDisplay(displays, plan.remembered);
  if (!chosen) return; // DM cancelled

  settings.set(SETTINGS_KEY, rememberedIdentity(chosen));
  createViewerWindow({ url: viewerUrl, display: chosen });
}

// Move an already-open Viewer to another monitor (#73's menu: "Move Viewer to
// Another Display"). Reuses the same picker the open flow shows so the DM chooses
// which screen, then repositions and re-fullscreens the existing window there
// (windows.js). A no-op when there's no Viewer open or fewer than two displays —
// there is nowhere else to move it — and the choice is remembered like an open.
export async function moveViewer({ screen, settings }) {
  if (!getViewerWindow()) return; // nothing open to move
  const displays = screen.getAllDisplays();
  if (displays.length < 2) return; // only one screen: nowhere to move
  const remembered = settings.get(SETTINGS_KEY, null);
  const chosen = await pickDisplay(displays, resolveRemembered(displays, remembered) ? remembered : null);
  if (!chosen) return; // DM cancelled
  settings.set(SETTINGS_KEY, rememberedIdentity(chosen));
  moveViewerToDisplay(chosen);
}

// Install the interception on the DM window: deny the Viewer popup and run the
// native flow instead. Called once, right after the DM window is created.
export function installViewerInterception(dmWindow, { viewerUrl, screen, settings }) {
  dmWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isViewerUrl(url)) {
      openViewer({ viewerUrl, screen, settings });
      return { action: 'deny' };
    }
    // Anything else the page tries to open is denied too — the DM View has no
    // legitimate popups, and a locked-down shell shouldn't spawn arbitrary ones.
    return { action: 'deny' };
  });
}
