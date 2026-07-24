// Seam — the native application menu template (issue #73). buildMenuTemplate is
// a pure function of { platform, recentCampaigns, commands }; these tests assert
// its structure (accelerators, command wiring, recents submenu, mac vs non-mac
// placement of About/Quit) without any `electron` runtime.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildMenuTemplate } from '../electron/menu.js';

// Record every command invocation so tests can assert an item's click fires the
// right named command (with its argument, for openRecent).
function spyCommands() {
  const calls = [];
  const names = [
    'newCampaign',
    'exportCampaign',
    'importCampaign',
    'renameCampaign',
    'deleteCampaign',
    'openViewer',
    'moveViewerDisplay',
    'toggleViewerFullscreen',
    'closeViewer',
    'openRecent',
    'closeCampaign',
    'undo',
    'redo',
    'about',
    'checkForUpdates',
  ];
  const commands = {};
  for (const name of names) {
    commands[name] = (...args) => calls.push({ name, args });
  }
  return { commands, calls };
}

// Depth-first search for the first submenu item with a given label.
function findItem(template, label) {
  for (const item of template) {
    if (item.label === label) return item;
    if (Array.isArray(item.submenu)) {
      const hit = findItem(item.submenu, label);
      if (hit) return hit;
    }
  }
  return null;
}

// Every top-level menu label, in order.
function topLabels(template) {
  return template.map((m) => m.label ?? m.role);
}

test('template exposes File / Edit / Viewer / Window / Help top-level menus', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  const labels = topLabels(template);
  assert.ok(labels.includes('&File'));
  assert.ok(labels.includes('&Edit'));
  assert.ok(labels.includes('&Viewer'));
  assert.ok(labels.includes('&Help'));
  // windowMenu is role-only.
  assert.ok(template.some((m) => m.role === 'windowMenu'));
});

test('View menu exposes reload and DevTools roles (unreachable under a custom menu otherwise)', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  const view = template.find((m) => m.label === '&View');
  assert.ok(view, 'a View menu exists');
  const roles = view.submenu.map((i) => i.role);
  assert.ok(roles.includes('reload'));
  assert.ok(roles.includes('toggleDevTools'));
});

test('on macOS the app-name menu is first and carries About + Quit', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'darwin', commands });
  assert.equal(template[0].role, 'appMenu');
  const about = findItem([template[0]], 'About EmberForge Lite');
  assert.ok(about, 'About lives in the app menu on mac');
  assert.ok(template[0].submenu.some((i) => i.role === 'quit'), 'Quit in the app menu on mac');
});

test('off macOS there is no app menu; About is under Help and Quit under File', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'win32', commands });
  assert.ok(!template.some((m) => m.role === 'appMenu'));
  const help = findItem(template, '&Help') ? template.find((m) => m.label === '&Help') : null;
  assert.ok(findItem(help.submenu, 'About EmberForge Lite'), 'About under Help off-mac');
  const file = template.find((m) => m.label === '&File');
  assert.ok(file.submenu.some((i) => i.role === 'quit'), 'Quit under File off-mac');
});

test('New / Export / Import each carry an accelerator and fire their command', () => {
  const { commands, calls } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });

  const newItem = findItem(template, 'New Campaign');
  assert.equal(newItem.accelerator, 'CmdOrCtrl+N');
  newItem.click();

  const exportItem = findItem(template, 'Export Campaign…');
  assert.equal(exportItem.accelerator, 'CmdOrCtrl+E');
  exportItem.click();

  const importItem = findItem(template, 'Import Campaign…');
  assert.equal(importItem.accelerator, 'CmdOrCtrl+I');
  importItem.click();

  assert.deepEqual(
    calls.map((c) => c.name),
    ['newCampaign', 'exportCampaign', 'importCampaign'],
  );
});

test('Viewer items carry accelerators and fire their commands', () => {
  const { commands, calls } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });

  const open = findItem(template, 'Open Viewer');
  assert.equal(open.accelerator, 'CmdOrCtrl+Shift+V');
  open.click();

  const move = findItem(template, 'Move Viewer to Another Display');
  assert.equal(move.accelerator, 'CmdOrCtrl+Shift+M');
  move.click();

  const full = findItem(template, 'Toggle Viewer Fullscreen');
  assert.equal(full.accelerator, 'CmdOrCtrl+Shift+F');
  full.click();

  assert.deepEqual(
    calls.map((c) => c.name),
    ['openViewer', 'moveViewerDisplay', 'toggleViewerFullscreen'],
  );
});

test('Close Viewer fires its command', () => {
  const { commands, calls } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  findItem(template, 'Close Viewer').click();
  assert.deepEqual(calls, [{ name: 'closeViewer', args: [] }]);
});

test('About fires the about command (off-mac, under Help)', () => {
  const { commands, calls } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  findItem(template, 'About EmberForge Lite').click();
  assert.deepEqual(calls, [{ name: 'about', args: [] }]);
});

test('Check for updates… lives under Help on every platform, mac included', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const { commands, calls } = spyCommands();
    const template = buildMenuTemplate({ platform, commands });
    const help = template.find((m) => m.label === '&Help');
    assert.ok(help, `a Help menu exists on ${platform}`);
    const item = findItem(help.submenu, 'Check for updates…');
    assert.ok(item, `Check for updates… is under Help on ${platform}`);
    item.click();
    assert.deepEqual(calls, [{ name: 'checkForUpdates', args: [] }]);
  }
});

test('Recent Campaigns lists each recent and navigates on click', () => {
  const { commands, calls } = spyCommands();
  const recentCampaigns = [
    { id: 'c2', name: 'Two' },
    { id: 'c1', name: 'One' },
  ];
  const template = buildMenuTemplate({ platform: 'linux', recentCampaigns, commands });
  const recents = findItem(template, 'Recent Campaigns');
  assert.equal(recents.submenu.length, 2);
  assert.equal(recents.submenu[0].label, 'Two');
  assert.equal(recents.submenu[1].label, 'One');

  recents.submenu[0].click();
  recents.submenu[1].click();
  assert.deepEqual(calls, [
    { name: 'openRecent', args: ['c2'] },
    { name: 'openRecent', args: ['c1'] },
  ]);
});

test('Recent Campaigns shows a disabled placeholder when empty', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', recentCampaigns: [], commands });
  const recents = findItem(template, 'Recent Campaigns');
  assert.equal(recents.submenu.length, 1);
  assert.equal(recents.submenu[0].enabled, false);
});

test('a recent with a blank name falls back to a readable label', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({
    platform: 'linux',
    recentCampaigns: [{ id: 'c1', name: '' }],
    commands,
  });
  const recents = findItem(template, 'Recent Campaigns');
  assert.equal(recents.submenu[0].label, 'Untitled campaign');
});

// --- Open Campaign… (issue #92): the all-Campaigns switcher (name-sorted),
// above Recent Campaigns; reuses openRecent(id) for its navigation path. ------

test('Open Campaign… lists every campaign name-sorted and navigates on click', () => {
  const { commands, calls } = spyCommands();
  // Deliberately out of order so the assertion proves name-sorting, not input order.
  const openCampaignList = [
    { id: 'c2', name: 'Zephyr Vale' },
    { id: 'c1', name: 'Ashfall Reach' },
    { id: 'c3', name: 'Mistmoor' },
  ];
  const template = buildMenuTemplate({ platform: 'linux', openCampaignList, commands });
  const open = findItem(template, 'Open Campaign…');
  assert.ok(open, 'an Open Campaign… submenu exists');
  assert.deepEqual(
    open.submenu.map((i) => i.label),
    ['Ashfall Reach', 'Mistmoor', 'Zephyr Vale'],
  );

  open.submenu[0].click(); // Ashfall Reach → c1
  open.submenu[2].click(); // Zephyr Vale → c2
  assert.deepEqual(calls, [
    { name: 'openRecent', args: ['c1'] },
    { name: 'openRecent', args: ['c2'] },
  ]);
});

test('Open Campaign… shows a disabled placeholder when there are no campaigns', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', openCampaignList: [], commands });
  const open = findItem(template, 'Open Campaign…');
  assert.equal(open.submenu.length, 1);
  assert.equal(open.submenu[0].enabled, false);
});

test('Open Campaign… defaults to an empty (placeholder) list when unset', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  const open = findItem(template, 'Open Campaign…');
  assert.ok(open, 'Open Campaign… exists even with no list supplied');
  assert.equal(open.submenu.length, 1);
  assert.equal(open.submenu[0].enabled, false);
});

test('Open Campaign… sits above Recent Campaigns in the File menu', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  const file = template.find((m) => m.label === '&File');
  const labels = file.submenu.map((i) => i.label);
  const openIdx = labels.indexOf('Open Campaign…');
  const recentIdx = labels.indexOf('Recent Campaigns');
  assert.ok(openIdx >= 0, 'Open Campaign… is a File-menu item');
  assert.ok(recentIdx >= 0, 'Recent Campaigns is a File-menu item');
  assert.ok(openIdx < recentIdx, 'Open Campaign… is above Recent Campaigns');
});

test('Open Campaign… falls back to a readable label for a blank name', () => {
  const { commands } = spyCommands();
  const template = buildMenuTemplate({
    platform: 'linux',
    openCampaignList: [{ id: 'c1', name: '' }],
    commands,
  });
  const open = findItem(template, 'Open Campaign…');
  assert.equal(open.submenu[0].label, 'Untitled campaign');
});

// --- Close Campaign (issue #92): the File-menu item that returns to Landing. --

test('Close Campaign is a File-menu item that fires its command', () => {
  const { commands, calls } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  const file = template.find((m) => m.label === '&File');
  const close = findItem(file.submenu, 'Close Campaign');
  assert.ok(close, 'a Close Campaign item exists under File');
  close.click();
  assert.deepEqual(calls, [{ name: 'closeCampaign', args: [] }]);
});

// --- Rename / Delete Campaign: the campaign-lifecycle actions moved off the
// sidebar into the File menu, beside Export. -------------------------------------

test('Rename / Delete Campaign are File-menu items that fire their commands', () => {
  const { commands, calls } = spyCommands();
  const template = buildMenuTemplate({ platform: 'linux', commands });
  const file = template.find((m) => m.label === '&File');

  const rename = findItem(file.submenu, 'Rename Campaign…');
  assert.ok(rename, 'a Rename Campaign… item exists under File');
  rename.click();

  const del = findItem(file.submenu, 'Delete Campaign…');
  assert.ok(del, 'a Delete Campaign… item exists under File');
  del.click();

  assert.deepEqual(
    calls.map((c) => c.name),
    ['renameCampaign', 'deleteCampaign'],
  );
});

test('Delete Campaign… sits below Export/Import in the File menu (destructive, last)', () => {
  const template = buildMenuTemplate({ platform: 'linux', commands: {} });
  const file = template.find((m) => m.label === '&File');
  const labels = file.submenu.map((i) => i.label);
  const exportIdx = labels.indexOf('Export Campaign…');
  const deleteIdx = labels.indexOf('Delete Campaign…');
  assert.ok(exportIdx >= 0 && deleteIdx >= 0, 'both items exist');
  assert.ok(deleteIdx > exportIdx, 'Delete sits below Export');
});

// --- Edit: Undo / Redo (issue #103, ADR-0021) ----------------------------------
// The Undo History is DM-View-local, so the menu is a mirror: the renderer pushes
// { canUndo, canRedo, undoLabel, redoLabel } and these items relabel and grey out
// from it. They must show their accelerator WITHOUT capturing it — the in-page
// dispatcher owns Cmd-Z, which is what keeps Cmd-Z in a rename box doing text undo.

// The Edit submenu's first two items, in order.
function editItems(template) {
  const edit = template.find((m) => m.label === '&Edit');
  return edit.submenu.slice(0, 2);
}

test('Edit leads with Undo / Redo, and they fire the renderer-owned commands', () => {
  const { commands, calls } = spyCommands();
  const template = buildMenuTemplate({
    platform: 'darwin',
    editState: { canUndo: true, canRedo: true, undoLabel: 'Move Token', redoLabel: 'Move Token' },
    commands,
  });
  const [undo, redo] = editItems(template);
  assert.equal(undo.label, 'Undo Move Token', 'the label names the action it walks back');
  assert.equal(redo.label, 'Redo Move Token');
  undo.click();
  redo.click();
  assert.deepEqual(
    calls.map((c) => c.name),
    ['undo', 'redo'],
  );
});

test('Undo / Redo grey out with a bare verb when there is nothing on the stack', () => {
  const template = buildMenuTemplate({ platform: 'darwin', commands: {} });
  const [undo, redo] = editItems(template);
  assert.equal(undo.label, 'Undo');
  assert.equal(redo.label, 'Redo');
  assert.equal(undo.enabled, false);
  assert.equal(redo.enabled, false);
});

test('each side enables independently — undone work is redoable with nothing left to undo', () => {
  const template = buildMenuTemplate({
    platform: 'darwin',
    editState: { canUndo: false, canRedo: true, undoLabel: null, redoLabel: 'Move Goblin' },
    commands: {},
  });
  const [undo, redo] = editItems(template);
  assert.equal(undo.enabled, false);
  assert.equal(undo.label, 'Undo');
  assert.equal(redo.enabled, true);
  assert.equal(redo.label, 'Redo Move Goblin');
});

test('the items display their shortcut without capturing the key', () => {
  const mac = editItems(buildMenuTemplate({ platform: 'darwin', commands: {} }));
  assert.equal(mac[0].accelerator, 'CmdOrCtrl+Z');
  assert.equal(mac[1].accelerator, 'Shift+CmdOrCtrl+Z', 'macOS redoes with Cmd-Shift-Z');
  const win = editItems(buildMenuTemplate({ platform: 'win32', commands: {} }));
  assert.equal(win[1].accelerator, 'CmdOrCtrl+Y', 'Windows/Linux redo the Ctrl-Y way');
  for (const item of [...mac, ...win]) {
    assert.equal(item.registerAccelerator, false, 'the in-page dispatcher owns the keypress');
  }
});

test('the standard text-editing roles still sit under Edit', () => {
  const template = buildMenuTemplate({ platform: 'linux', commands: {} });
  const edit = template.find((m) => m.label === '&Edit');
  const roles = edit.submenu.map((i) => i.role).filter(Boolean);
  assert.deepEqual(roles, ['cut', 'copy', 'paste', 'selectAll']);
});
