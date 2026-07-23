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
    'openViewer',
    'moveViewerDisplay',
    'toggleViewerFullscreen',
    'closeViewer',
    'openRecent',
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
