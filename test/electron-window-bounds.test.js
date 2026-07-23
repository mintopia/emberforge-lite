// Seam — DM window bounds memory (issue #73). Pure logic over a saved rectangle
// and the displays present now: honour a rect that still overlaps a display,
// fall back to a centred default when it is missing, malformed, or off-screen,
// and carry the maximized flag through. No `electron` import — the caller passes
// the displays array from screen.getAllDisplays(), so this is fully unit-testable.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  restoreBounds,
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  VIEWER_DEFAULT_WIDTH,
  VIEWER_DEFAULT_HEIGHT,
} from '../electron/window-bounds.js';

// Minimal stand-ins for Electron Display records — the resolver reads workArea
// (falling back to bounds), and `internal` to pick the primary for centring.
function display(bounds, { internal = false, workArea = null } = {}) {
  return { bounds, workArea: workArea ?? bounds, internal };
}

const PRIMARY = display({ x: 0, y: 0, width: 1920, height: 1080 }, { internal: true });
const SECOND = display({ x: 1920, y: 0, width: 2560, height: 1440 });

test('restoreBounds honours a saved rect that overlaps a display', () => {
  const saved = { x: 100, y: 120, width: 1000, height: 700 };
  assert.deepEqual(restoreBounds(saved, [PRIMARY]), {
    x: 100,
    y: 120,
    width: 1000,
    height: 700,
    isMaximized: false,
  });
});

test('restoreBounds honours a rect on a secondary display', () => {
  const saved = { x: 2000, y: 100, width: 1200, height: 800 };
  const r = restoreBounds(saved, [PRIMARY, SECOND]);
  assert.equal(r.x, 2000);
  assert.equal(r.y, 100);
});

test('restoreBounds falls back to a centred default when nothing is saved', () => {
  const r = restoreBounds(null, [PRIMARY]);
  assert.equal(r.width, DEFAULT_WIDTH);
  assert.equal(r.height, DEFAULT_HEIGHT);
  // Centred on the 1920×1080 primary work area.
  assert.equal(r.x, Math.round((1920 - DEFAULT_WIDTH) / 2));
  assert.equal(r.y, Math.round((1080 - DEFAULT_HEIGHT) / 2));
  assert.equal(r.isMaximized, false);
});

test('restoreBounds falls back when the saved rect is fully off-screen', () => {
  // The monitor it lived on is gone; the rect no longer overlaps any display.
  const saved = { x: 5000, y: 0, width: 1000, height: 700 };
  const r = restoreBounds(saved, [PRIMARY]);
  assert.equal(r.width, DEFAULT_WIDTH);
  assert.equal(r.x, Math.round((1920 - DEFAULT_WIDTH) / 2));
});

test('restoreBounds falls back on a malformed saved rect', () => {
  for (const bad of [
    { x: 0, y: 0, width: 0, height: 700 }, // zero size
    { x: 0, y: 0, width: 1000 }, // missing height
    { x: 'a', y: 0, width: 1000, height: 700 }, // non-finite
    {},
  ]) {
    const r = restoreBounds(bad, [PRIMARY]);
    assert.equal(r.width, DEFAULT_WIDTH, `expected default for ${JSON.stringify(bad)}`);
  }
});

test('restoreBounds carries the maximized flag through with a valid rect', () => {
  const saved = { x: 100, y: 120, width: 1000, height: 700, isMaximized: true };
  const r = restoreBounds(saved, [PRIMARY]);
  assert.equal(r.isMaximized, true);
  // The pre-maximize rect is preserved so an un-maximize restores to it.
  assert.equal(r.x, 100);
  assert.equal(r.width, 1000);
});

test('restoreBounds carries the maximized flag through even when the rect falls back', () => {
  // Maximized on a now-missing monitor: still open maximized, but on the default rect.
  const saved = { x: 5000, y: 0, width: 1000, height: 700, isMaximized: true };
  const r = restoreBounds(saved, [PRIMARY]);
  assert.equal(r.isMaximized, true);
  assert.equal(r.width, DEFAULT_WIDTH);
});

test('restoreBounds treats a rect that only just overlaps as reachable', () => {
  // One pixel of the window pokes onto the primary's top-left — still grabbable.
  const saved = { x: -990, y: -690, width: 1000, height: 700 };
  const r = restoreBounds(saved, [PRIMARY]);
  assert.equal(r.x, -990);
  assert.equal(r.y, -690);
});

test('restoreBounds uses bounds when a display has no workArea', () => {
  const noWorkArea = { bounds: { x: 0, y: 0, width: 800, height: 600 }, internal: true };
  const saved = { x: 10, y: 10, width: 400, height: 300 };
  assert.equal(restoreBounds(saved, [noWorkArea]).x, 10);
});

test('restoreBounds centres on the origin when there are no displays at all', () => {
  const r = restoreBounds(null, []);
  assert.deepEqual(r, { x: 0, y: 0, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, isMaximized: false });
});

// Issue #79: the Viewer's default window size, named to match the DM window's
// DEFAULT_WIDTH/DEFAULT_HEIGHT pattern instead of bare literals in windows.js.
test('VIEWER_DEFAULT_WIDTH/HEIGHT are named constants matching the Viewer default 1280x720', () => {
  assert.equal(VIEWER_DEFAULT_WIDTH, 1280);
  assert.equal(VIEWER_DEFAULT_HEIGHT, 720);
});
