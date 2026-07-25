// The shared locked-down webPreferences triple (issue #79, ADR-0016): every
// BrowserWindow the app creates — DM View, Viewer, the Identify flash windows,
// and the display picker — must carry the same contextIsolation/nodeIntegration/
// sandbox lockdown, so a future window can't silently omit a flag. Pure data,
// no `electron` import, so it's unit-tested directly.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SECURE_WEB_PREFERENCES } from '../electron/web-preferences.js';

test('SECURE_WEB_PREFERENCES locks down the ADR-0016 security triple', () => {
  assert.deepEqual(SECURE_WEB_PREFERENCES, {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  });
});

test('SECURE_WEB_PREFERENCES is frozen so a call site cannot mutate the shared constant', () => {
  assert.equal(Object.isFrozen(SECURE_WEB_PREFERENCES), true);
});
