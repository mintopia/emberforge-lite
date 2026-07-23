// Seam — the Viewer display resolution (issue #72). Pure logic over an array of
// Electron `Display` records: how many displays branch single vs picker, which
// display a remembered choice resolves to (id first, then a bounds/label fallback
// because Electron display.id is not stable across reboots), and how a chosen
// display is captured for next time. No `electron` import — the caller passes the
// displays array from screen.getAllDisplays(), so this is fully unit-testable.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  needsPicker,
  rememberedIdentity,
  resolveRemembered,
  preselectIndex,
  isViewerUrl,
  displayForRenderer,
  viewerOpenPlan,
} from '../electron/displays.js';

// Minimal stand-ins for Electron Display records — only the fields the resolver
// reads: id, bounds, label.
function display(id, bounds, label) {
  return { id, bounds, label: label ?? '' };
}

const A = display(11, { x: 0, y: 0, width: 1920, height: 1080 }, 'Built-in');
const B = display(22, { x: 1920, y: 0, width: 2560, height: 1440 }, 'DELL U2720Q');
const C = display(33, { x: -1080, y: 0, width: 1080, height: 1920 }, 'Portrait');

// --- branch on count -------------------------------------------------------

test('needsPicker is false for a single display', () => {
  assert.equal(needsPicker([A]), false);
});

test('needsPicker is true for two or more displays', () => {
  assert.equal(needsPicker([A, B]), true);
  assert.equal(needsPicker([A, B, C]), true);
});

test('needsPicker is false for an empty list (defensive)', () => {
  assert.equal(needsPicker([]), false);
});

// --- capturing a choice ----------------------------------------------------

test('rememberedIdentity captures a stable-ish identity for the chosen display', () => {
  const id = rememberedIdentity(B);
  assert.equal(id.id, 22);
  assert.equal(id.label, 'DELL U2720Q');
  assert.deepEqual(id.bounds, { x: 1920, y: 0, width: 2560, height: 1440 });
});

// --- resolving a remembered choice -----------------------------------------

test('resolveRemembered matches on id when the display is still present', () => {
  const remembered = rememberedIdentity(B);
  assert.equal(resolveRemembered([A, B, C], remembered), B);
});

test('resolveRemembered falls back to bounds+label when the id changed', () => {
  // Same monitor after a reboot: Electron reassigned the id, but bounds+label
  // still identify it.
  const remembered = { id: 999, label: 'DELL U2720Q', bounds: { x: 1920, y: 0, width: 2560, height: 1440 } };
  assert.equal(resolveRemembered([A, B, C], remembered), B);
});

test('resolveRemembered falls back to bounds alone when the label is blank', () => {
  const remembered = { id: 999, label: '', bounds: { x: 1920, y: 0, width: 2560, height: 1440 } };
  assert.equal(resolveRemembered([A, B, C], remembered), B);
});

test('resolveRemembered returns null when the remembered display is gone', () => {
  const remembered = { id: 999, label: 'Unplugged', bounds: { x: 5000, y: 0, width: 800, height: 600 } };
  assert.equal(resolveRemembered([A, B, C], remembered), null);
});

test('resolveRemembered returns null when there is nothing remembered', () => {
  assert.equal(resolveRemembered([A, B, C], null), null);
  assert.equal(resolveRemembered([A, B, C], undefined), null);
});

// --- pre-selecting in the picker -------------------------------------------

test('preselectIndex points at the remembered display', () => {
  const remembered = rememberedIdentity(C);
  assert.equal(preselectIndex([A, B, C], remembered), 2);
});

test('preselectIndex defaults to the first display when nothing is remembered', () => {
  assert.equal(preselectIndex([A, B, C], null), 0);
});

test('preselectIndex defaults to the first display when the remembered one is gone', () => {
  const remembered = { id: 999, label: 'Unplugged', bounds: { x: 5000, y: 0, width: 800, height: 600 } };
  assert.equal(preselectIndex([A, B, C], remembered), 0);
});

// --- recognising the Viewer popup (the interception) -----------------------

test('isViewerUrl matches the Viewer page on the loopback origin', () => {
  assert.equal(isViewerUrl('http://127.0.0.1:51234/viewer.html'), true);
});

test('isViewerUrl matches regardless of the ephemeral port', () => {
  assert.equal(isViewerUrl('http://127.0.0.1:60001/viewer.html'), true);
  assert.equal(isViewerUrl('http://127.0.0.1:9/viewer.html'), true);
});

test('isViewerUrl does not match the DM route or other pages', () => {
  assert.equal(isViewerUrl('http://127.0.0.1:51234/'), false);
  assert.equal(isViewerUrl('http://127.0.0.1:51234/index.html'), false);
  assert.equal(isViewerUrl('http://127.0.0.1:51234/assets/x/viewer.html.png'), false);
});

test('isViewerUrl tolerates a non-URL string (a page could open anything)', () => {
  assert.equal(isViewerUrl('about:blank'), false);
  assert.equal(isViewerUrl('not a url'), false);
  assert.equal(isViewerUrl(''), false);
});

// --- serialising a display for the picker renderer -------------------------

test('displayForRenderer projects the fields the picker needs', () => {
  const r = displayForRenderer(B, 1);
  assert.deepEqual(r, {
    index: 1,
    label: 'DELL U2720Q',
    width: 2560,
    height: 1440,
    x: 1920,
    y: 0,
    primary: false,
  });
});

test('displayForRenderer falls back to a numbered label when unlabelled', () => {
  const unlabelled = { id: 5, bounds: { x: 0, y: 0, width: 800, height: 600 }, label: '' };
  assert.equal(displayForRenderer(unlabelled, 2).label, 'Display 3');
});

test('displayForRenderer flags the internal panel as primary', () => {
  const internal = { id: 5, bounds: { x: 0, y: 0, width: 1, height: 1 }, label: 'x', internal: true };
  assert.equal(displayForRenderer(internal, 0).primary, true);
});

// --- the open plan (single vs picker branch) -------------------------------

test('viewerOpenPlan chooses a single window for one display', () => {
  assert.deepEqual(viewerOpenPlan([A], null), { mode: 'single' });
});

test('viewerOpenPlan chooses the picker for two-or-more displays', () => {
  const plan = viewerOpenPlan([A, B], null);
  assert.equal(plan.mode, 'picker');
  assert.equal(plan.preselect, 0); // nothing remembered → first
  assert.equal(plan.remembered, null);
});

test('viewerOpenPlan pre-selects and carries a remembered display that is present', () => {
  const remembered = rememberedIdentity(B);
  const plan = viewerOpenPlan([A, B, C], remembered);
  assert.equal(plan.mode, 'picker');
  assert.equal(plan.preselect, 1);
  assert.equal(plan.remembered, remembered);
});

test('viewerOpenPlan drops a stale remembered display (gone since last open)', () => {
  const remembered = { id: 999, label: 'Unplugged', bounds: { x: 5000, y: 0, width: 800, height: 600 } };
  const plan = viewerOpenPlan([A, B, C], remembered);
  assert.equal(plan.preselect, 0); // falls back to first
  assert.equal(plan.remembered, null); // not carried into the picker
});

test('viewerOpenPlan is single even with a remembered display when only one is present', () => {
  // Down to one monitor: no picker regardless of history.
  assert.deepEqual(viewerOpenPlan([A], rememberedIdentity(B)), { mode: 'single' });
});
