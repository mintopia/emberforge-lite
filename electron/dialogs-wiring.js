// The real-`electron` side of the native Export/Import dialogs (issue #74): it
// binds the pure, injectable handler bodies (dialogs.js) to their live
// collaborators — Electron's `dialog`, node:fs/promises, the loopback fetch — and
// registers them on ipcMain so the preload's `window.emberforge.saveCampaignExport`
// / `pickCampaignImportFile` invokes reach them. main.js calls installDialogHandlers
// once, after the server and DM window are up.
//
// Kept apart from dialogs.js (which imports no `electron`, so its orchestration
// stays unit-testable under plain `node --test`) the same way viewer.js's wiring
// sits apart from displays.js's pure logic.

import { ipcMain, dialog, app } from 'electron';
import { writeFile, readFile } from 'node:fs/promises';

import {
  makeSaveCampaignExport,
  makePickCampaignImportFile,
  IPC_SAVE_EXPORT,
  IPC_PICK_IMPORT,
} from './dialogs.js';

// Fetch the campaign archive from the in-process loopback server — the same
// GET /api/campaigns/:id/export the web client hits, so the zip is built by the
// unchanged server route. Returns the body as a Buffer for fs.writeFile. `fetch`
// is the runtime global (Node 18+/Electron); the server is loopback so there is
// no network hop to fail slowly.
function makeFetchZip(baseUrl) {
  return async function fetchZip(campaignId) {
    const res = await fetch(`${baseUrl}api/campaigns/${encodeURIComponent(campaignId)}/export`);
    if (!res.ok) throw new Error(`export request failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
}

// Wire both handlers to ipcMain. `baseUrl` is serverUrl(handle) (…:<port>/),
// `settings` the shared store, `dmWindow` the parent to attach the dialogs to.
// The remembered-folder fallback is the OS Downloads folder on first use.
export function installDialogHandlers({ baseUrl, settings, dmWindow }) {
  const fallbackDir = app.getPath('downloads');

  const saveCampaignExport = makeSaveCampaignExport({
    dialog,
    settings,
    fetchZip: makeFetchZip(baseUrl),
    fs: { writeFile },
    fallbackDir,
    browserWindow: dmWindow,
  });

  const pickCampaignImportFile = makePickCampaignImportFile({
    dialog,
    settings,
    fs: { readFile },
    fallbackDir,
    browserWindow: dmWindow,
  });

  // invoke(...) → the handler's resolved value crosses back to the renderer.
  ipcMain.handle(IPC_SAVE_EXPORT, (_event, arg) => saveCampaignExport(arg));
  ipcMain.handle(IPC_PICK_IMPORT, () => pickCampaignImportFile());
}
