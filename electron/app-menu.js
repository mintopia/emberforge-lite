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

import { Menu, dialog, app } from 'electron';

import { buildMenuTemplate } from './menu.js';
import { pushRecent, prunedRecents } from './recents.js';
import { openViewer, moveViewer } from './viewer.js';
import { toggleViewerFullscreen, closeViewer } from './windows.js';
import { parseHash, formatHash } from '../public/hashRoute.js';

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

// Export the campaign the DM currently has open. Export is a per-row control
// keyed by campaign id, so the menu resolves the current campaign from the DM's
// hash route in the renderer and clicks that row's Export button. Returns whether
// a button was found, so the caller can tell the DM when nothing is open to
// export. The parse mirrors hashRoute.js's #/campaign/<id>/scene/<id> shape.
function clickExportCampaign(webContents) {
  return webContents.executeJavaScript(
    `(() => {
      const m = String(location.hash || '').match(/^#\\/campaign\\/([^/]+)\\/scene\\/[^/]+$/);
      if (!m) return false;
      const id = decodeURIComponent(m[1]);
      const btn = document.querySelector('[data-action="campaign-export"][data-id="' + id + '"]');
      if (!btn) return false;
      btn.click();
      return true;
    })();`,
    true,
  );
}

// The campaign + scene hash to open a recent campaign at — its first scene,
// resolved live from the Store so the DM always lands on a real scene. A
// campaign with no scenes has nowhere valid to route to, so it's skipped.
function hashForCampaign(store, campaignId) {
  const state = store.getState();
  const campaign = state.campaigns.find((c) => c.id === campaignId);
  if (!campaign || campaign.scenes.length === 0) return null;
  return formatHash(campaignId, campaign.scenes[0].id);
}

// Resolve a campaign's current name from the live Store, or null if it is gone.
function campaignName(store, campaignId) {
  const campaign = store.getState().campaigns.find((c) => c.id === campaignId);
  return campaign ? campaign.name : null;
}

// Install the native application menu and keep it current. Wires the real
// command callbacks, builds + sets the menu, and observes DM navigation so the
// Recent Campaigns list tracks what the DM opens. Returns a `rebuild()` the
// caller can invoke if it needs to force a refresh.
export function installAppMenu({ dmWindow, store, settings, viewerUrl, screen }) {
  const commands = {
    newCampaign: () => clickNewCampaign(dmWindow.webContents),
    importCampaign: () => clickImportCampaign(dmWindow.webContents),
    exportCampaign: async () => {
      const exported = await clickExportCampaign(dmWindow.webContents);
      if (!exported) {
        // Nothing open to export — tell the DM rather than silently no-op.
        dialog.showMessageBox(dmWindow, {
          type: 'info',
          message: 'Open a campaign first',
          detail: 'Select a scene in a campaign, then Export to save that campaign.',
        });
      }
    },
    openViewer: () => openViewer({ viewerUrl, screen, settings }),
    moveViewerDisplay: () => moveViewer({ screen, settings }),
    toggleViewerFullscreen: () => toggleViewerFullscreen(),
    closeViewer: () => closeViewer(),
    openRecent: (campaignId) => {
      const hash = hashForCampaign(store, campaignId);
      if (hash) dmWindow.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)};`, true);
    },
    about: () => {
      dialog.showMessageBox(dmWindow, {
        type: 'info',
        title: 'About EmberForge Lite',
        message: 'EmberForge Lite',
        detail: `Version ${app.getVersion()}`,
      });
    },
  };

  function rebuild() {
    // Prune against the live Store on every rebuild so a deleted/replaced
    // campaign never lingers as a dead item, and a rename shows current.
    const recents = prunedRecents(settings.get(RECENTS_KEY, []), store.getState().campaigns);
    const template = buildMenuTemplate({
      platform: process.platform,
      recentCampaigns: recents,
      commands,
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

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
  return { rebuild };
}
