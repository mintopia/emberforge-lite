// Seam — the native Export/Import dialog handler bodies (issue #74).
//
// This container is headless: the real Save As / Open dialogs can't be driven
// here. What CAN be tested is the non-GUI orchestration dialogs.js holds —
// suggested-filename default path, remembered-folder get/set, the canceled vs
// written/read outcomes, the loopback fetch + fs write for export, and the
// base64 encode for import. The handler bodies take their collaborators by
// injection and import no `electron`, so a fake dialog + fake fs + fake fetch
// exercise them end to end under plain `node --test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';

import {
  makeSaveCampaignExport,
  makePickCampaignImportFile,
  CAMPAIGN_FILTERS,
  LAST_FOLDER_KEY,
} from '../electron/dialogs.js';

// An in-memory stand-in for the shared settings store (settings.js): the two
// methods these handlers touch are get(key, fallback) and set(key, value).
function fakeSettings(initial = {}) {
  const data = { ...initial };
  return {
    get: (key, fallback) =>
      Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback,
    set: (key, value) => {
      data[key] = value;
    },
    _data: data,
  };
}

// --- Export ----------------------------------------------------------------

test('export seeds the Save As default path from the remembered folder + suggested name', async () => {
  let sawOptions = null;
  const settings = fakeSettings({ [LAST_FOLDER_KEY]: '/home/dm/campaigns' });
  const save = makeSaveCampaignExport({
    dialog: {
      showSaveDialog: async (_win, options) => {
        sawOptions = options;
        return { canceled: true };
      },
    },
    settings,
    fetchZip: async () => Buffer.from('unused'),
    fs: { writeFile: async () => {} },
    fallbackDir: '/downloads',
  });

  await save({ campaignId: 'c1', suggestedName: 'Ashfall Reach.emberforge.zip' });
  assert.equal(sawOptions.defaultPath, join('/home/dm/campaigns', 'Ashfall Reach.emberforge.zip'));
  assert.deepEqual(sawOptions.filters, CAMPAIGN_FILTERS);
});

test('export falls back to the injected folder when none is remembered yet', async () => {
  let sawOptions = null;
  const save = makeSaveCampaignExport({
    dialog: {
      showSaveDialog: async (_win, options) => {
        sawOptions = options;
        return { canceled: true };
      },
    },
    settings: fakeSettings(),
    fetchZip: async () => Buffer.from('unused'),
    fs: { writeFile: async () => {} },
    fallbackDir: '/downloads',
  });

  await save({ campaignId: 'c1', suggestedName: 'camp.emberforge.zip' });
  assert.equal(sawOptions.defaultPath, join('/downloads', 'camp.emberforge.zip'));
});

test('export cancels cleanly: no fetch, no write, folder untouched', async () => {
  let fetched = false;
  let wrote = false;
  const settings = fakeSettings();
  const save = makeSaveCampaignExport({
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    settings,
    fetchZip: async () => {
      fetched = true;
      return Buffer.from('x');
    },
    fs: {
      writeFile: async () => {
        wrote = true;
      },
    },
    fallbackDir: '/downloads',
  });

  const result = await save({ campaignId: 'c1', suggestedName: 'camp.emberforge.zip' });
  assert.deepEqual(result, { canceled: true });
  assert.equal(fetched, false);
  assert.equal(wrote, false);
  assert.equal(settings.get(LAST_FOLDER_KEY, null), null);
});

test('export writes the fetched archive to the chosen path and remembers its folder', async () => {
  let fetchedId = null;
  let written = null;
  const settings = fakeSettings();
  const save = makeSaveCampaignExport({
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: '/exports/Ashfall Reach.emberforge.zip' }),
    },
    settings,
    fetchZip: async (id) => {
      fetchedId = id;
      return Buffer.from('ZIPBYTES');
    },
    fs: {
      writeFile: async (path, data) => {
        written = { path, data };
      },
    },
    fallbackDir: '/downloads',
  });

  const result = await save({ campaignId: 'c-42', suggestedName: 'Ashfall Reach.emberforge.zip' });
  assert.deepEqual(result, { path: '/exports/Ashfall Reach.emberforge.zip' });
  assert.equal(fetchedId, 'c-42');
  assert.equal(written.path, '/exports/Ashfall Reach.emberforge.zip');
  assert.equal(written.data.toString(), 'ZIPBYTES');
  // The folder (not the file) is what the next dialog opens in.
  assert.equal(settings.get(LAST_FOLDER_KEY, null), dirname('/exports/Ashfall Reach.emberforge.zip'));
});

test('export remembers the folder even if the write later fails', async () => {
  const settings = fakeSettings();
  const save = makeSaveCampaignExport({
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: '/exports/camp.emberforge.zip' }) },
    settings,
    fetchZip: async () => Buffer.from('x'),
    fs: {
      writeFile: async () => {
        throw new Error('disk full');
      },
    },
    fallbackDir: '/downloads',
  });

  await assert.rejects(() => save({ campaignId: 'c1', suggestedName: 'camp.emberforge.zip' }), /disk full/);
  assert.equal(settings.get(LAST_FOLDER_KEY, null), '/exports');
});

// --- Import ----------------------------------------------------------------

test('import seeds the Open dialog with the remembered folder + single-file filters', async () => {
  let sawOptions = null;
  const pick = makePickCampaignImportFile({
    dialog: {
      showOpenDialog: async (_win, options) => {
        sawOptions = options;
        return { canceled: true, filePaths: [] };
      },
    },
    settings: fakeSettings({ [LAST_FOLDER_KEY]: '/home/dm/campaigns' }),
    fs: { readFile: async () => Buffer.from('') },
    fallbackDir: '/downloads',
  });

  await pick();
  assert.equal(sawOptions.defaultPath, '/home/dm/campaigns');
  assert.deepEqual(sawOptions.filters, CAMPAIGN_FILTERS);
  assert.deepEqual(sawOptions.properties, ['openFile']);
});

test('import cancels cleanly: no read, folder untouched', async () => {
  let read = false;
  const settings = fakeSettings();
  const pick = makePickCampaignImportFile({
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    settings,
    fs: {
      readFile: async () => {
        read = true;
        return Buffer.from('');
      },
    },
    fallbackDir: '/downloads',
  });

  const result = await pick();
  assert.deepEqual(result, { canceled: true });
  assert.equal(read, false);
  assert.equal(settings.get(LAST_FOLDER_KEY, null), null);
});

test('import reads the chosen file, returns its name + base64 bytes, and remembers the folder', async () => {
  const settings = fakeSettings();
  const raw = Buffer.from('EMBERFORGE-ARCHIVE');
  const pick = makePickCampaignImportFile({
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: ['/imports/Cinder Bridge.emberforge.zip'] }),
    },
    settings,
    fs: { readFile: async () => raw },
    fallbackDir: '/downloads',
  });

  const result = await pick();
  assert.equal(result.name, 'Cinder Bridge.emberforge.zip');
  // base64 round-trips back to the original bytes for the renderer to decode.
  assert.equal(Buffer.from(result.data, 'base64').toString(), 'EMBERFORGE-ARCHIVE');
  assert.equal(settings.get(LAST_FOLDER_KEY, null), '/imports');
});
