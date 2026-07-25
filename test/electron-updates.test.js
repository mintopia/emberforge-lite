// Seam — the manual update check (issue #78, ADR-0016). v1 ships unsigned, so
// electron-updater/Squirrel auto-update is blocked; Help -> "Check for updates…"
// instead does a one-shot comparison against the latest published GitHub
// Release. checkForUpdate/compareVersions are electron-free and pure — the
// network call is injected as `fetchLatest` — so this is all testable under
// plain `node --test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkForUpdate, compareVersions, stripTagPrefix, RELEASES_PAGE } from '../electron/updates.js';

test('stripTagPrefix drops a leading v, leaves a bare version alone', () => {
  assert.equal(stripTagPrefix('v1.2.3'), '1.2.3');
  assert.equal(stripTagPrefix('1.2.3'), '1.2.3');
  assert.equal(stripTagPrefix(''), '');
  assert.equal(stripTagPrefix(undefined), '');
});

test('compareVersions orders dotted numeric versions', () => {
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('1.2.4', '1.2.3'), 1);
  assert.equal(compareVersions('1.2.3', '1.2.4'), -1);
  assert.equal(compareVersions('2.0.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
});

test('checkForUpdate reports hasUpdate when the release is newer', async () => {
  const result = await checkForUpdate({
    currentVersion: '0.1.0',
    fetchLatest: async () => ({ tag_name: 'v0.2.0', html_url: 'https://example.test/releases/v0.2.0' }),
  });
  assert.deepEqual(result, {
    ok: true,
    latestVersion: '0.2.0',
    url: 'https://example.test/releases/v0.2.0',
    hasUpdate: true,
  });
});

test('checkForUpdate reports no update when already current', async () => {
  const result = await checkForUpdate({
    currentVersion: '0.2.0',
    fetchLatest: async () => ({ tag_name: 'v0.2.0', html_url: 'https://example.test/releases/v0.2.0' }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.hasUpdate, false);
});

test('checkForUpdate reports no update when the running build is ahead of the latest release', async () => {
  const result = await checkForUpdate({
    currentVersion: '0.3.0',
    fetchLatest: async () => ({ tag_name: 'v0.2.0', html_url: 'https://example.test/releases/v0.2.0' }),
  });
  assert.equal(result.hasUpdate, false);
});

test('checkForUpdate falls back to the releases page when fetchLatest throws', async () => {
  const result = await checkForUpdate({
    currentVersion: '0.1.0',
    fetchLatest: async () => {
      throw new Error('network down');
    },
  });
  assert.deepEqual(result, { ok: false, error: 'network down', url: RELEASES_PAGE });
});

test('checkForUpdate reports failure when the release has no usable tag', async () => {
  const result = await checkForUpdate({
    currentVersion: '0.1.0',
    fetchLatest: async () => ({}),
  });
  assert.equal(result.ok, false);
  assert.equal(result.url, RELEASES_PAGE);
});
