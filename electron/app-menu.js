// The application-menu wiring (issue #73): the real `electron` side of the pure
// buildMenuTemplate — it supplies the command callbacks, installs the menu, and
// keeps the Recent Campaigns list current as the DM navigates. main.js calls
// installAppMenu once, after the DM window and server are up.
//
// The menu → web-action bridge (New / Export / Import) drives the existing DOM
// controls through the DM window's webContents rather than duplicating their
// logic, so the web client is unchanged (ADR-0016's "packaged unchanged"). Those
// three go through the named `commands` indirection buildMenuTemplate reads.
//
// #74 (native Export/Import dialogs) needs no change here: the DOM controls those
// clicks trigger already gate on window.emberforge.isDesktop and take the native
// Save As / Open path in the desktop shell (public/app.js). Repointing the menu at
// the same controls therefore drives the native flows for free, and menu + in-app
// Export/Import stay identical by construction. The "nothing open to export"
// fallback below still applies — it fires before any dialog, when no campaign is open.

import { Menu, dialog, app, shell } from 'electron';

import { buildMenuTemplate } from './menu.js';
import { pushRecent, prunedRecents } from './recents.js';
import { openViewer, moveViewer } from './viewer.js';
import { toggleViewerFullscreen, closeViewer } from './windows.js';
import { parseHash, formatHash } from '../public/hashRoute.js';
import { checkForUpdate } from './updates.js';

const RECENTS_KEY = 'recentCampaigns';

// Click the DM app's New Campaign header control from the main process. The web
// client owns the flow (the prompt, the sync message); the menu just triggers
// the same button a mouse click would.
function clickNewCampaign(webContents) {
  webContents.executeJavaScript(
    `document.querySelector('[data-action="new-campaign"]')?.click();`,
    true,
  );
}

// Click the Import Campaign header control (same bridge as New).
function clickImportCampaign(webContents) {
  webContents.executeJavaScript(
    `document.querySelector('[data-action="import-campaign"]')?.click();`,
    true,
  );
}

// Trigger a per-Campaign action (export / rename / delete) on the Campaign the DM
// currently has open. These are hidden #menu-bridge controls keyed by campaign id
// (public/app.js renderCampaignBridge), so the menu resolves the current campaign
// from the DM's hash route and clicks the matching button. It reads location.hash
// from the renderer and parses it with the shared hashRoute parser (not a
// full-route-only regex), so a Scene-less Campaign route (#/campaign/<id>) still
// resolves the campaign (issue #89). Returns whether a button was found, so the
// caller can tell the DM when nothing is open to act on.
async function clickCampaignAction(webContents, action) {
  const hash = await webContents.executeJavaScript(`String(location.hash || '')`, true);
  const route = parseHash(hash);
  if (!route) return false;
  return webContents.executeJavaScript(
    `(() => {
      const btn = document.querySelector('[data-action="' + ${JSON.stringify(
        action,
      )} + '"][data-id="' + ${JSON.stringify(route.campaignId)} + '"]');
      if (!btn) return false;
      btn.click();
      return true;
    })();`,
    true,
  );
}

// The hash to open a recent campaign at — the Scene-less Campaign route for any
// live campaign, so an empty campaign (no scenes) is still reachable and
// openRecent no longer no-ops on it (issue #89). The renderer's applyRoute
// resolves the campaign to its first Scene when it has one. Null only when the
// campaign is gone.
function hashForCampaign(store, campaignId) {
  const campaign = store.getState().campaigns.find((c) => c.id === campaignId);
  if (!campaign) return null;
  return formatHash(campaignId, null);
}

// Resolve a campaign's current name from the live Store, or null if it is gone.
function campaignName(store, campaignId) {
  const campaign = store.getState().campaigns.find((c) => c.id === campaignId);
  return campaign ? campaign.name : null;
}

// Show a dialog offering "Open Releases Page" alongside a dismiss button, and
// open `url` in the OS browser if the DM picks it. Shared by the
// checkForUpdates command's failure and update-available cases below, which
// differ only in dialog type/wording, not in this open-or-dismiss shape.
async function promptOpenReleasesPage(dmWindow, { type, title, message, detail, dismissLabel, openIsDefault }, url) {
  const { response } = await dialog.showMessageBox(dmWindow, {
    type,
    title,
    message,
    detail,
    buttons: ['Open Releases Page', dismissLabel],
    defaultId: openIsDefault ? 0 : 1,
    cancelId: 1,
  });
  if (response === 0) shell.openExternal(url);
}

// Install the native application menu and keep it current. Wires the real
// command callbacks, builds + sets the menu, and observes DM navigation so the
// Recent Campaigns list tracks what the DM opens. Returns a `rebuild()` the
// caller can invoke if it needs to force a refresh.
export function installAppMenu({ dmWindow, store, subscribeCommit, settings, viewerUrl, screen }) {
  // Run a per-Campaign File-menu action (export / rename / delete) against the open
  // Campaign, or tell the DM to open one first. `verb` names the action in that
  // message. The renderer owns each flow (its dialog, its sync message); the menu
  // just clicks the hidden bridge button a mouse click would.
  async function runCampaignAction(action, verb) {
    const acted = await clickCampaignAction(dmWindow.webContents, action);
    if (!acted) {
      dialog.showMessageBox(dmWindow, {
        type: 'info',
        message: 'Open a campaign first',
        detail: `Open a campaign, then ${verb} to act on it.`,
      });
    }
  }

  const commands = {
    newCampaign: () => clickNewCampaign(dmWindow.webContents),
    importCampaign: () => clickImportCampaign(dmWindow.webContents),
    exportCampaign: () => runCampaignAction('campaign-export', 'Export'),
    renameCampaign: () => runCampaignAction('campaign-rename', 'Rename'),
    deleteCampaign: () => runCampaignAction('campaign-delete', 'Delete'),
    openViewer: () => openViewer({ viewerUrl, screen, settings }),
    moveViewerDisplay: () => moveViewer({ screen, settings }),
    toggleViewerFullscreen: () => toggleViewerFullscreen(),
    closeViewer: () => closeViewer(),
    openRecent: (campaignId) => {
      const hash = hashForCampaign(store, campaignId);
      if (hash) dmWindow.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)};`, true);
    },
    // Close the Active Campaign back to Landing (issue #92, ADR-0018 §6). It drives
    // a renderer-owned close directly rather than assigning location.hash: the hash
    // is canonicalized to `#/` on every active-state change, so it may already be
    // `#/` while a Campaign is still active — a hash-diff close would then fire no
    // hashchange and silently no-op. The renderer's own close handler reads
    // active-state, not the hash, so it always lands on Landing.
    closeCampaign: () => {
      dmWindow.webContents.executeJavaScript(`window.emberforgeCloseCampaign?.();`, true);
    },
    about: () => {
      dialog.showMessageBox(dmWindow, {
        type: 'info',
        title: 'About EmberForge Lite',
        message: 'EmberForge Lite',
        detail: `Version ${app.getVersion()}`,
      });
    },
    // Manual update check (#78, ADR-0016): v1 ships unsigned, so real
    // electron-updater auto-update is blocked (Squirrel.Mac refuses unsigned
    // updates) until code signing lands. This is a one-shot check against the
    // latest published GitHub Release — it only reports and links, it never
    // downloads or installs anything itself.
    checkForUpdates: async () => {
      const result = await checkForUpdate({ currentVersion: app.getVersion() });

      if (!result.ok) {
        await promptOpenReleasesPage(
          dmWindow,
          {
            type: 'warning',
            title: 'Check for Updates',
            message: "Couldn't check for updates",
            detail: `${result.error}\n\nYou can check the releases page yourself.`,
            dismissLabel: 'OK',
            openIsDefault: false,
          },
          result.url,
        );
        return;
      }

      if (result.hasUpdate) {
        await promptOpenReleasesPage(
          dmWindow,
          {
            type: 'info',
            title: 'Check for Updates',
            message: `A new version is available: v${result.latestVersion}`,
            detail:
              `You're running v${app.getVersion()}. EmberForge Lite ships unsigned in v1, ` +
              'so updates are manual — download the new build from the releases page.',
            dismissLabel: 'Later',
            openIsDefault: true,
          },
          result.url,
        );
      } else {
        dialog.showMessageBox(dmWindow, {
          type: 'info',
          title: 'Check for Updates',
          message: "You're up to date",
          detail: `EmberForge Lite v${app.getVersion()} is the latest version.`,
        });
      }
    },
  };

  function rebuild() {
    const campaigns = store.getState().campaigns;
    // Prune against the live Store on every rebuild so a deleted/replaced
    // campaign never lingers as a dead item, and a rename shows current.
    const recents = prunedRecents(settings.get(RECENTS_KEY, []), campaigns);
    // Open Campaign… lists EVERY campaign (id + name); menu.js sorts it by name.
    const openCampaignList = campaigns.map((c) => ({ id: c.id, name: c.name }));
    const template = buildMenuTemplate({
      platform: process.platform,
      recentCampaigns: recents,
      openCampaignList,
      commands,
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  // The signature of what the menu actually renders from the campaign list — its
  // ids and names. Open Campaign… and Recent depend on nothing else, so a commit
  // that doesn't touch this (an object drag streams commits at frame rate) needn't
  // rebuild the native menu. This keeps Menu.setApplicationMenu off the per-frame
  // path while still catching every create / delete / rename.
  const campaignSignature = () =>
    JSON.stringify(store.getState().campaigns.map((c) => [c.id, c.name]));
  let lastSignature = null;

  // Track what the DM opens. Hash navigation is in-page (the SPA route changes
  // without a full load), so did-navigate-in-page is the event that fires.
  dmWindow.webContents.on('did-navigate-in-page', (_event, url) => {
    let hash;
    try {
      hash = new URL(url).hash;
    } catch {
      return;
    }
    const parsed = parseHash(hash);
    if (!parsed) return;
    const name = campaignName(store, parsed.campaignId);
    if (name === null) return; // a campaign we can't resolve isn't worth listing
    const next = pushRecent(settings.get(RECENTS_KEY, []), { id: parsed.campaignId, name });
    settings.set(RECENTS_KEY, next);
    rebuild(); // reflect the new front-of-list entry immediately
  });

  rebuild();
  lastSignature = campaignSignature();

  // Keep Open Campaign… / Recent live on create / delete / rename, not just on
  // navigation (issue #92, ADR-0018 §6). The Store commits before this window and
  // menu exist, and its one onChange slot is autosave — so we subscribe the
  // server's post-boot commit fan-out AFTER the window+menu are up. Rebuild only
  // when the campaign id/name signature actually changed, so a frame-rate stream
  // of scene-edit commits doesn't thrash Menu.setApplicationMenu.
  subscribeCommit?.(() => {
    const sig = campaignSignature();
    if (sig === lastSignature) return;
    lastSignature = sig;
    rebuild();
  });

  return { rebuild };
}
