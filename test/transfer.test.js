// Seam — the pure transfer helpers (server/transfer.js).
//
// No I/O: given a campaign subtree, what asset refs / envelope / filename come
// back. These pin the archive format's contract so export (this ticket) and
// import (later) can't drift on which files a subtree references.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  EXPORT_FORMAT,
  EXPORT_VERSION,
  collectAssetRefs,
  buildEnvelope,
  safeDownloadName,
} from '../server/transfer.js';

// --- collectAssetRefs ------------------------------------------------------

test('collectAssetRefs gathers background, fog, and object files per scene', () => {
  const campaign = {
    id: 'c',
    name: 'Ashfall',
    scenes: [
      {
        id: 's1',
        background: { file: 'bg-1.png' },
        fog: { file: 'fog.png' },
        objects: [
          { id: 'fog', type: 'fog' }, // the fog-layer marker — no .file, skipped
          { id: 'o1', type: 'overlay', file: 'ov-1.png' },
        ],
      },
    ],
  };
  assert.deepEqual(collectAssetRefs(campaign), [
    { sceneId: 's1', file: 'bg-1.png' },
    { sceneId: 's1', file: 'fog.png' },
    { sceneId: 's1', file: 'ov-1.png' },
  ]);
});

test('collectAssetRefs recurses into group children', () => {
  const campaign = {
    id: 'c',
    name: 'X',
    scenes: [
      {
        id: 's1',
        objects: [
          { id: 'o1', type: 'overlay', file: 'top.png' },
          {
            id: 'g1',
            type: 'group', // a group has no file of its own; its children may
            children: [
              { id: 'gc1', type: 'overlay', file: 'inside.png' },
              { id: 'gc2', type: 'text' }, // no file
            ],
          },
        ],
      },
    ],
  };
  assert.deepEqual(collectAssetRefs(campaign), [
    { sceneId: 's1', file: 'top.png' },
    { sceneId: 's1', file: 'inside.png' },
  ]);
});

test('collectAssetRefs skips a null fog file (unpainted scene)', () => {
  const campaign = {
    id: 'c',
    name: 'X',
    scenes: [{ id: 's1', background: { file: 'bg.png' }, fog: { file: null }, objects: [] }],
  };
  assert.deepEqual(collectAssetRefs(campaign), [{ sceneId: 's1', file: 'bg.png' }]);
});

test('collectAssetRefs dedups exact {sceneId,file} pairs but keeps same file across scenes', () => {
  const campaign = {
    id: 'c',
    name: 'X',
    scenes: [
      {
        id: 's1',
        background: { file: 'fog.png' },
        objects: [{ id: 'o1', type: 'overlay', file: 'fog.png' }], // same pair — deduped
      },
      { id: 's2', objects: [{ id: 'o2', type: 'overlay', file: 'fog.png' }] }, // different scene — kept
    ],
  };
  assert.deepEqual(collectAssetRefs(campaign), [
    { sceneId: 's1', file: 'fog.png' },
    { sceneId: 's2', file: 'fog.png' },
  ]);
});

test('collectAssetRefs on a campaign with no scenes is empty', () => {
  assert.deepEqual(collectAssetRefs({ id: 'c', name: 'X', scenes: [] }), []);
});

// --- safeDownloadName ------------------------------------------------------

test('safeDownloadName keeps a clean name unchanged', () => {
  assert.equal(safeDownloadName('Ashfall Reach'), 'Ashfall Reach');
});

test('safeDownloadName replaces unsafe chars, collapses and trims dashes', () => {
  assert.equal(safeDownloadName('Ash/fall: Reach?'), 'Ash-fall- Reach');
  assert.equal(safeDownloadName('a///b'), 'a-b');
  assert.equal(safeDownloadName('  spaced  '), 'spaced');
});

test('safeDownloadName falls back to "campaign" for empty or all-unsafe names', () => {
  assert.equal(safeDownloadName(''), 'campaign');
  assert.equal(safeDownloadName('///'), 'campaign');
  assert.equal(safeDownloadName(null), 'campaign');
  assert.equal(safeDownloadName(undefined), 'campaign');
});

// --- buildEnvelope ---------------------------------------------------------

test('buildEnvelope wraps the campaign verbatim with format/version/appName', () => {
  const campaign = { id: 'c', name: 'Ashfall', scenes: [{ id: 's1' }] };
  const envelope = buildEnvelope(campaign, '2026-07-22T00:00:00.000Z');
  assert.deepEqual(envelope, {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: '2026-07-22T00:00:00.000Z',
    appName: 'EmberForge Lite',
    campaign,
  });
  assert.equal(EXPORT_FORMAT, 'emberforge-campaign');
  assert.equal(EXPORT_VERSION, 1);
});
