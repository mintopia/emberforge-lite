// Electron main-process entry (ADR-0016). Boots the existing Node server in
// this process bound to loopback on an ephemeral port, opens the DM View window
// against it, and holds the safety rails: one instance per data directory, and a
// before-quit flush of the debounced autosave so no in-flight edit is lost.
//
// The pieces later tickets extend live in siblings: window construction in
// windows.js (#72 adds the Viewer window), the preload API in preload.js
// (#72/#74/#75), and the server lifecycle in lifecycle.js. This file is just the
// app-event wiring that stitches them together.

import { app, nativeImage, screen } from 'electron';

import { bootServer, serverUrl, createShutdown } from './lifecycle.js';
import { createDmWindow, focusDmWindow, APP_ICON } from './windows.js';
import { installViewerInterception } from './viewer.js';
import { installAppMenu } from './app-menu.js';
import { installDialogHandlers } from './dialogs-wiring.js';
import { createSettings } from './settings.js';
import { SMOKE_ENV, runSmokeAndExit } from './smoke.js';

// The booted server handle ({ server, store, port, flush, close }), captured for
// the DM window's URL and for the quit flush. Null until the server is up.
let serverHandle = null;

// Packaged-app smoke test (#87, ADR-0017). When EMBERFORGE_SMOKE is set — only
// the CI release-matrix smoke runner does — the packaged main process must NOT
// boot the server or open windows: it loads the unpacked sharp/libvips prebuild,
// runs one real op, and exits 0/1. Gated first so it also bypasses the
// single-instance lock (nothing to contend with) and every wiring step below.
if (process.env[SMOKE_ENV]) {
  runSmokeAndExit({ app });
} else if (!app.requestSingleInstanceLock()) {
  // One instance per data directory (ADR-0016): a second launch would boot a
  // second server against the same library and race its autosave. If we can't
  // get the lock another instance already holds it — hand off and quit
  // immediately, BEFORE booting anything. The running instance's
  // `second-instance` fires below.
  app.quit();
} else {
  app.on('second-instance', () => {
    // A user relaunched us; surface the window they already have.
    focusDmWindow();
  });

  app.whenReady().then(async () => {
    // The dock icon on macOS: in a packaged .app the OS uses the bundle's icns,
    // but an unpackaged run (npm run electron) shows Electron's default. Stamp
    // our flame over it so dev matches the shipped app. No-op off macOS (no
    // app.dock).
    app.dock?.setIcon(nativeImage.createFromPath(APP_ICON));

    serverHandle = await bootServer({ electronApp: app });

    // One shared desktop settings store: the Viewer's last-used monitor (#72),
    // the DM window's bounds, and the recent-campaigns list (#73) all live here.
    const settings = createSettings(app.getPath('userData'));
    const viewerUrl = `${serverUrl(serverHandle)}viewer.html`;

    // Restore the DM window to its last bounds, clamped to a currently-available
    // display (#73 — never off-screen), and save them on move/resize/close.
    const dmWindow = createDmWindow(serverUrl(serverHandle), { settings, screen });

    // The in-app "Open Viewer" control calls window.open('viewer.html', …); we
    // deny that popup and open the native Viewer window instead (#72), so the web
    // client is unchanged.
    installViewerInterception(dmWindow, { viewerUrl, screen, settings });

    // Native Export/Import file dialogs (#74): register the ipcMain handlers the
    // preload's window.emberforge.saveCampaignExport / pickCampaignImportFile
    // invoke, driving Save As / Open against the loopback server + fs.
    installDialogHandlers({ baseUrl: serverUrl(serverHandle), settings, dmWindow });

    // The native app menu (#73): shortcuts, Viewer commands, About, and the
    // Recent Campaigns list, kept current as the DM navigates.
    installAppMenu({
      dmWindow,
      store: serverHandle.store,
      subscribeCommit: serverHandle.subscribeCommit,
      settings,
      viewerUrl,
      screen,
    });
  }).catch((err) => {
    // The server couldn't start (a port bind or disk failure): there is nothing
    // for the app to show, so surface it and quit rather than hang windowless.
    console.error('EmberForge Lite failed to start:', err);
    app.quit();
  });

  // Flush the debounced save and close the server before the process exits.
  // before-quit fires again for the app.quit() we call once the flush resolves,
  // so the shutdown is guarded against re-entrancy (createShutdown) and we only
  // preventDefault + await on the first pass. `quitting` gates the recursion.
  const shutdown = createShutdown(() => serverHandle);
  let quitting = false;
  app.on('before-quit', (event) => {
    if (quitting) return; // the flush already ran; let this quit proceed
    event.preventDefault();
    quitting = true;
    shutdown().finally(() => app.quit());
  });

  // A pure server-in-main-process desktop app has no work to do with no
  // windows: on every platform, closing the DM window quits (there is no
  // dock-relaunch story in v1 — ADR-0016). before-quit still runs, so the
  // library is flushed on the way out.
  app.on('window-all-closed', () => {
    app.quit();
  });
}
