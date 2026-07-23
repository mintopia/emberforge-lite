// Seam — the display-sleep guard bookkeeping (issue #72). The screen must not
// sleep while a Viewer is open and must resume when it closes, by any close path.
// The bookkeeping around Electron's powerSaveBlocker (start once, stop once, never
// stop a blocker that isn't running) is extracted here over an injected
// powerSaveBlocker-like object so it can be unit-tested without the real module.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDisplaySleepGuard } from '../electron/sleep-guard.js';

// A fake standing in for electron.powerSaveBlocker: hands out ids, tracks which
// are running, and records the type it was started with.
function fakeBlocker() {
  let next = 1;
  const running = new Set();
  const starts = [];
  return {
    start(type) {
      const id = next++;
      running.add(id);
      starts.push({ id, type });
      return id;
    },
    stop(id) {
      running.delete(id);
    },
    isStarted(id) {
      return running.has(id);
    },
    _running: running,
    _starts: starts,
  };
}

test('start begins a prevent-display-sleep blocker', () => {
  const blocker = fakeBlocker();
  const guard = createDisplaySleepGuard(blocker);
  guard.start();
  assert.equal(blocker._starts.length, 1);
  assert.equal(blocker._starts[0].type, 'prevent-display-sleep');
  assert.equal(blocker._running.size, 1);
});

test('start is idempotent — a second start does not open a second blocker', () => {
  const blocker = fakeBlocker();
  const guard = createDisplaySleepGuard(blocker);
  guard.start();
  guard.start();
  assert.equal(blocker._starts.length, 1);
  assert.equal(blocker._running.size, 1);
});

test('stop ends the running blocker so normal sleep resumes', () => {
  const blocker = fakeBlocker();
  const guard = createDisplaySleepGuard(blocker);
  guard.start();
  guard.stop();
  assert.equal(blocker._running.size, 0);
});

test('stop is safe when nothing is running', () => {
  const blocker = fakeBlocker();
  const guard = createDisplaySleepGuard(blocker);
  guard.stop(); // must not throw and must not call blocker.stop with a bad id
  assert.equal(blocker._running.size, 0);
});

test('stop is idempotent — a double stop does not blow up', () => {
  const blocker = fakeBlocker();
  const guard = createDisplaySleepGuard(blocker);
  guard.start();
  guard.stop();
  guard.stop();
  assert.equal(blocker._running.size, 0);
});

test('start after stop opens a fresh blocker (reopen the Viewer)', () => {
  const blocker = fakeBlocker();
  const guard = createDisplaySleepGuard(blocker);
  guard.start();
  guard.stop();
  guard.start();
  assert.equal(blocker._starts.length, 2);
  assert.equal(blocker._running.size, 1);
});

test('isActive reflects whether a blocker is currently held', () => {
  const blocker = fakeBlocker();
  const guard = createDisplaySleepGuard(blocker);
  assert.equal(guard.isActive(), false);
  guard.start();
  assert.equal(guard.isActive(), true);
  guard.stop();
  assert.equal(guard.isActive(), false);
});
