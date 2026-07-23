// Native Export / Import file dialogs (issue #74) — the desktop shell's answer
// to the web client's browser download (<a download>) and <input type=file>.
// When the page runs inside Electron it routes Export/Import through here instead
// (a capability gate on window.emberforge.isDesktop, preload.js), so the DM gets
// a real Save As / Open dialog and the archive lands on (or comes from) a path of
// their choosing. The existing all-or-nothing import — peek, Keep Both / Replace
// collision handling, commit — is untouched: this only swaps how the *bytes* are
// acquired, feeding them into the same renderer flow.
//
// The handler bodies are factored as injectable functions taking their
// collaborators ({ dialog, settings, fetchZip, fs, browserWindow }) so the
// orchestration — suggested-filename default path, remembered-folder get/set,
// canceled vs written outcomes — is unit-tested under plain `node --test` with a
// fake dialog + fs, no `electron` runtime and no window. installDialogHandlers
// wires the real electron collaborators to ipcMain.handle; main.js calls it once.

import { join, dirname, basename } from 'node:path';

// The one settings key the remembered folder persists under. Both Export and
// Import read and write it, so a Save As and the next Open start in the same
// place the DM last used — the "previously used folder is remembered" criterion.
const LAST_FOLDER_KEY = 'dialogs.lastFolder';

// The archive file-type filter, shared by both dialogs so Save As and Open agree
// on what a campaign archive is. Just `zip`: Electron's dialog filters match only
// the final path extension, so a `emberforge.zip` entry would never match
// anything a bare `zip` doesn't already cover (`<name>.emberforge.zip` still ends
// in `.zip`) — listing it too was dead weight, not a wider net.
export const CAMPAIGN_FILTERS = [
  { name: 'EmberForge Campaign', extensions: ['zip'] },
  { name: 'All Files', extensions: ['*'] },
];

// The folder a dialog should open in: the last one the DM used, falling back to
// the injected default (main.js passes app.getPath('downloads')) on first use or
// if the remembered value was cleared. Kept tiny and pure so both flows share it.
function rememberedFolder(settings, fallbackDir) {
  const saved = settings.get(LAST_FOLDER_KEY, null);
  return typeof saved === 'string' && saved ? saved : fallbackDir;
}

// Export handler body. Shows a Save As dialog seeded with the campaign's
// suggested filename in the remembered folder, then — on confirm — fetches the
// zip from the loopback server and writes it to the chosen path, remembering that
// folder. Returns { canceled: true } when the DM backs out, or { path } once the
// archive is written. Injected:
//   dialog     — { showSaveDialog(window, options) → { canceled, filePath } }
//   settings   — the shared settings store (get/set)
//   fetchZip   — (campaignId) → Promise<Buffer|Uint8Array> of the archive bytes
//   fs         — { writeFile(path, data) }  (node:fs/promises shape)
//   fallbackDir— the folder to use when none is remembered yet
//   browserWindow — the parent window to attach the sheet to (may be null)
export function makeSaveCampaignExport({ dialog, settings, fetchZip, fs, fallbackDir, browserWindow = null }) {
  return async function saveCampaignExport({ campaignId, suggestedName } = {}) {
    const defaultPath = join(rememberedFolder(settings, fallbackDir), suggestedName || 'campaign.emberforge.zip');
    const { canceled, filePath } = await dialog.showSaveDialog(browserWindow, {
      defaultPath,
      filters: CAMPAIGN_FILTERS,
    });
    if (canceled || !filePath) return { canceled: true };

    // Remember before the (fallible) fetch/write so the folder sticks even if the
    // write then fails — the DM's chosen location is a UI preference, independent
    // of whether this particular export succeeded.
    settings.set(LAST_FOLDER_KEY, dirname(filePath));

    const bytes = await fetchZip(campaignId);
    await fs.writeFile(filePath, bytes);
    return { path: filePath };
  };
}

// Import handler body. Shows an Open dialog (single file, same filters,
// remembered folder), then reads the chosen archive and returns its bytes for the
// renderer to feed into the existing peek → collision → commit flow. Returns
// { canceled: true } when the DM backs out, or { name, data } where `data` is the
// archive as a base64 string (a clean, structured-clone-free IPC payload the
// renderer decodes back to bytes). Injected:
//   dialog     — { showOpenDialog(window, options) → { canceled, filePaths } }
//   settings, fs ({ readFile }), fallbackDir, browserWindow — as above.
export function makePickCampaignImportFile({ dialog, settings, fs, fallbackDir, browserWindow = null }) {
  return async function pickCampaignImportFile() {
    const { canceled, filePaths } = await dialog.showOpenDialog(browserWindow, {
      defaultPath: rememberedFolder(settings, fallbackDir),
      filters: CAMPAIGN_FILTERS,
      properties: ['openFile'],
    });
    const filePath = Array.isArray(filePaths) ? filePaths[0] : null;
    if (canceled || !filePath) return { canceled: true };

    settings.set(LAST_FOLDER_KEY, dirname(filePath));

    const buffer = await fs.readFile(filePath);
    return { name: basename(filePath), data: Buffer.from(buffer).toString('base64') };
  };
}

export const IPC_SAVE_EXPORT = 'dialogs:saveCampaignExport';
export const IPC_PICK_IMPORT = 'dialogs:pickCampaignImportFile';

export { LAST_FOLDER_KEY };
