// The native application menu (issue #73), built as a PURE function of its
// inputs so the whole template is unit-testable without an `electron` runtime.
// main.js passes the real command callbacks and the current recents, calls this,
// and hands the result to `Menu.buildFromTemplate` / `Menu.setApplicationMenu`.
//
// `commands` is a named indirection — an object of zero-arg callbacks the menu
// items invoke. Keeping the menu's knowledge of "what New/Export/Import do" down
// to a name means #74 can repoint `exportCampaign` / `importCampaign` at native
// dialogs by swapping those callbacks, with no change here. The command names:
//
//   newCampaign, exportCampaign, importCampaign, renameCampaign, deleteCampaign
//       — bridge to the web app's hidden #menu-bridge controls (main.js drives the
//       DOM via the DM webContents); export/rename/delete act on the open Campaign.
//   openViewer, moveViewerDisplay, toggleViewerFullscreen, closeViewer — the
//       native Viewer actions from windows.js / viewer.js (#72).
//   openRecent(id) — navigate the DM window to a recent campaign; the only
//       command that takes an argument (the chosen campaign id).
//   undo, redo — step the Scene's Undo History (#103, ADR-0021). Renderer-owned
//       like closeCampaign: the history is DM-View-local, so the menu asks the DM
//       window to step and the window pushes the new labels back.
//   about — show the About panel.
//   checkForUpdates — manual update check (#78, ADR-0016): v1 ships unsigned
//       so real auto-update is blocked, so this is a one-shot check against the
//       latest published release rather than an electron-updater download.
//
// `recentCampaigns` is the pruned { id, name } list (recents.js); it becomes the
// Recent Campaigns submenu. `platform` is process.platform — on darwin the app
// gets the conventional app-name menu (About/Quit live there, not under File).

// The Recent Campaigns submenu items — one per recent, newest first, each
// navigating to its campaign; a disabled placeholder when the list is empty so
// the submenu is never a dead blank. Accelerators aren't assigned per-item (the
// list is dynamic); the top-level menu carries the shortcuts that matter.
function recentItems(recentCampaigns, commands) {
  const list = Array.isArray(recentCampaigns) ? recentCampaigns : [];
  if (list.length === 0) {
    return [{ label: 'No recent campaigns', enabled: false }];
  }
  return list.map((r) => ({
    label: r.name || 'Untitled campaign',
    click: () => commands.openRecent(r.id),
  }));
}

// The Open Campaign… submenu items (issue #92): EVERY campaign, name-sorted, each
// navigating to it. Sits above Recent Campaigns because Recent is capped
// (recents.js) — a campaign that ages off would otherwise be unreachable once the
// sidebar shows only the Active Campaign (ADR-0018). It reuses openRecent(id) — the
// same hash-nav path a recent uses — so a menu switch inherits the leave-stops-
// Present invariant for free. A disabled placeholder keeps the submenu from being a
// dead blank when the library is empty (the Landing case).
function openCampaignItems(openCampaignList, commands) {
  const list = Array.isArray(openCampaignList) ? openCampaignList : [];
  if (list.length === 0) {
    return [{ label: 'No campaigns', enabled: false }];
  }
  const label = (c) => c.name || 'Untitled campaign';
  return [...list]
    .sort((a, b) => label(a).localeCompare(label(b)))
    .map((c) => ({
      label: label(c),
      click: () => commands.openRecent(c.id),
    }));
}

// An Edit-menu action's label: the bare verb when there is nothing on that side
// of the Undo History, the verb plus the action name when there is — "Undo Move
// Token", so the menu says what pressing it would walk back (ADR-0021).
function editActionLabel(verb, action) {
  return action ? `${verb} ${action}` : verb;
}

// Build the application menu template — a plain array of role/label descriptors
// in the exact shape Menu.buildFromTemplate accepts. Pure: no `electron`, no
// side effects; the click handlers close over the injected `commands`.
//
// `editState` is the top of the DM window's Undo History — { canUndo, canRedo,
// undoLabel, redoLabel } — pushed over the renderer bridge (app-menu.js). It
// only ever relabels and enables/disables; the stack itself lives in the DM View.
export function buildMenuTemplate({
  platform,
  recentCampaigns = [],
  openCampaignList = [],
  editState = {},
  commands = {},
} = {}) {
  const isMac = platform === 'darwin';
  const template = [];

  // The macOS app-name menu: the conventional home for About and Quit on darwin
  // (they do NOT belong under File there). Other platforms fold About into Help
  // and Quit into File, below.
  if (isMac) {
    template.push({
      role: 'appMenu',
      submenu: [
        { label: 'About EmberForge Lite', click: () => commands.about() },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }

  // File: the campaign actions (New / Export / Import) plus Quit off-mac. Each
  // carries an accelerator; CmdOrCtrl maps to ⌘ on mac and Ctrl elsewhere.
  const fileSubmenu = [
    { label: 'New Campaign', accelerator: 'CmdOrCtrl+N', click: () => commands.newCampaign() },
    { type: 'separator' },
    // Open Campaign… (all campaigns) directly above Recent Campaigns (issue #92).
    { label: 'Open Campaign…', submenu: openCampaignItems(openCampaignList, commands) },
    { label: 'Recent Campaigns', submenu: recentItems(recentCampaigns, commands) },
    { label: 'Close Campaign', click: () => commands.closeCampaign() },
    { type: 'separator' },
    { label: 'Export Campaign…', accelerator: 'CmdOrCtrl+E', click: () => commands.exportCampaign() },
    { label: 'Import Campaign…', accelerator: 'CmdOrCtrl+I', click: () => commands.importCampaign() },
    { type: 'separator' },
    // Rename / Delete act on the open Campaign (the sidebar no longer carries these
    // controls); they bridge to the same hidden DOM buttons Export does. Delete is
    // destructive, so it sits last, apart from the rest.
    { label: 'Rename Campaign…', click: () => commands.renameCampaign() },
    { label: 'Delete Campaign…', click: () => commands.deleteCampaign() },
  ];
  if (!isMac) {
    fileSubmenu.push({ type: 'separator' }, { role: 'quit' });
  }
  template.push({ label: '&File', role: 'fileMenu', submenu: fileSubmenu });

  // Edit: the Scene's Undo / Redo at the top (#103, ADR-0021), then the standard
  // roles so the OS wires cut/copy/paste for the DM's text inputs (rename
  // dialogs, Text objects) for free.
  //
  // Undo/Redo replace the `undo`/`redo` roles because they mean something else
  // here: they walk the Scene's edit history, not a text field's. They carry
  // dynamic labels and a greyed-out disabled state from `editState`, and
  // `registerAccelerator: false` shows the shortcut WITHOUT capturing the key —
  // the in-page dispatcher owns the keypress, which is what keeps Cmd-Z inside a
  // rename box doing *text* undo.
  template.push({
    label: '&Edit',
    role: 'editMenu',
    submenu: [
      {
        label: editActionLabel('Undo', editState.undoLabel),
        accelerator: 'CmdOrCtrl+Z',
        registerAccelerator: false,
        enabled: !!editState.canUndo,
        click: () => commands.undo(),
      },
      {
        label: editActionLabel('Redo', editState.redoLabel),
        accelerator: isMac ? 'Shift+CmdOrCtrl+Z' : 'CmdOrCtrl+Y',
        registerAccelerator: false,
        enabled: !!editState.canRedo,
        click: () => commands.redo(),
      },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  });

  // View: the DM window's own reload / DevTools / zoom, via standard roles. These
  // are otherwise unreachable once a custom application menu replaces Electron's
  // default (the default View submenu is where those accelerators normally live).
  // Distinct from the Viewer menu below, which drives the separate player window.
  template.push({
    label: '&View',
    submenu: [
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
    ],
  });

  // Viewer: the native Viewer actions (#72's window/viewer modules). Open, move
  // to another display (a no-op with one monitor; the callback guards that), and
  // toggle fullscreen — each with an accelerator.
  template.push({
    label: '&Viewer',
    submenu: [
      { label: 'Open Viewer', accelerator: 'CmdOrCtrl+Shift+V', click: () => commands.openViewer() },
      {
        label: 'Move Viewer to Another Display',
        accelerator: 'CmdOrCtrl+Shift+M',
        click: () => commands.moveViewerDisplay(),
      },
      {
        label: 'Toggle Viewer Fullscreen',
        accelerator: 'CmdOrCtrl+Shift+F',
        click: () => commands.toggleViewerFullscreen(),
      },
      { type: 'separator' },
      { label: 'Close Viewer', click: () => commands.closeViewer() },
    ],
  });

  // Window: standard minimise/zoom/close roles (macOS also gets the window list).
  template.push({ role: 'windowMenu' });

  // Help: About lives here off-mac (on mac it's in the app menu above). Check
  // for updates… lives here on EVERY platform, mac included — it's not an
  // app-identity action like About/Quit, and ADR-0016 specifies it as a
  // Help-menu link regardless of OS.
  const helpSubmenu = [];
  if (!isMac) {
    helpSubmenu.push({ label: 'About EmberForge Lite', click: () => commands.about() });
    helpSubmenu.push({ type: 'separator' });
  }
  helpSubmenu.push({ label: 'Check for updates…', click: () => commands.checkForUpdates() });
  template.push({ label: '&Help', role: 'help', submenu: helpSubmenu });

  return template;
}
