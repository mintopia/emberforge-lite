// Unit tests for public/fog-undo.js — the snapshot-command core that puts a Fog
// stroke on the unified Undo History (issue #106, ADR-0021). Pure: a mask in, a
// mask out, no DOM, no network, no clock.
//
// The Fog mask is the one thing on the rail with no message to invert — a stroke
// is a raster edit, not a patch — so its entry carries the cells it changed and
// the values on each side of the change. These pin what that record is, that it
// restores exactly, and that it touches nothing it didn't paint.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { maskDiff, applyMaskDiff, fogStrokeLabel } from '../public/fog-undo.js';
import { createFogMask, stampFog, FOGGED, REVEALED } from '../public/fog.js';
import { createUndoHistory } from '../public/undo.js';

// A mask of (w, h) with every cell set to `fill` — a fully-fogged Scene by
// default, the state a fresh Scene starts in.
function mask(w, h, fill = FOGGED) {
  const m = createFogMask(w, h);
  m.data.fill(fill);
  return m;
}

const copy = (m) => ({ w: m.w, h: m.h, data: m.data.slice() });

// --- what a diff records ------------------------------------------------------

test('a mask that did not change records nothing', () => {
  const before = mask(4, 4);
  assert.equal(maskDiff(before, copy(before)), null);
});

test('a diff records only the cells that moved, with the value on each side', () => {
  const before = mask(3, 2);
  const after = copy(before);
  after.data[1] = REVEALED;
  after.data[4] = 100;

  const diff = maskDiff(before, after);
  assert.equal(diff.w, 3);
  assert.equal(diff.h, 2);
  assert.deepEqual([...diff.at], [1, 4]);
  assert.deepEqual([...diff.from], [FOGGED, FOGGED]);
  assert.deepEqual([...diff.to], [REVEALED, 100]);
  assert.equal(diff.at.length, 2, 'the record is exactly as long as the change');
});

test('masks of different sizes have no diff — a background swap is not an undo step', () => {
  assert.equal(maskDiff(mask(4, 4), mask(4, 5)), null);
  assert.equal(maskDiff(mask(4, 4), mask(5, 4)), null);
  assert.equal(maskDiff(null, mask(4, 4)), null);
  assert.equal(maskDiff(mask(4, 4), null), null);
});

// --- restoring ----------------------------------------------------------------

test('undo puts the changed cells back, redo puts them forward again', () => {
  const before = mask(4, 4);
  const live = copy(before);
  live.data[5] = REVEALED;
  live.data[6] = 40;
  const after = copy(live);

  const diff = maskDiff(before, live);
  assert.equal(applyMaskDiff(live, diff, 'undo'), true);
  assert.deepEqual([...live.data], [...before.data], 'byte-for-byte the pre-stroke mask');

  assert.equal(applyMaskDiff(live, diff, 'redo'), true);
  assert.deepEqual([...live.data], [...after.data], 'byte-for-byte the post-stroke mask');
});

test('a step can be walked back and forward repeatedly', () => {
  const before = mask(4, 4);
  const live = copy(before);
  live.data[0] = REVEALED;
  const diff = maskDiff(before, live);
  for (let i = 0; i < 3; i++) {
    applyMaskDiff(live, diff, 'undo');
    assert.equal(live.data[0], FOGGED);
    applyMaskDiff(live, diff, 'redo');
    assert.equal(live.data[0], REVEALED);
  }
});

test('a diff leaves every cell it did not record alone', () => {
  // The mask has one author but two writers: the DM's brush, and the Explored a
  // Token's Vision stamps (ADR-0013). Undoing a stroke must not roll back what
  // landed elsewhere in the mask after it — which is exactly why the entry
  // carries the cells it painted rather than two whole masks.
  const before = mask(4, 4);
  const live = copy(before);
  live.data[2] = REVEALED; // the stroke
  const diff = maskDiff(before, live);

  live.data[9] = REVEALED; // something else, afterwards
  applyMaskDiff(live, diff, 'undo');
  assert.equal(live.data[2], FOGGED, 'the stroke is reversed');
  assert.equal(live.data[9], REVEALED, 'the later reveal survives');
});

test('a mask of the wrong size is refused, and left untouched', () => {
  const before = mask(4, 4);
  const live = copy(before);
  live.data[3] = REVEALED;
  const diff = maskDiff(before, live);

  const other = mask(8, 8, REVEALED);
  assert.equal(applyMaskDiff(other, diff, 'undo'), false);
  assert.ok(
    [...other.data].every((v) => v === REVEALED),
    'a mask the diff was not taken against is never half-written',
  );
  assert.equal(applyMaskDiff(null, diff, 'undo'), false);
  assert.equal(applyMaskDiff(live, null, 'undo'), false);
});

// --- through real brush strokes ------------------------------------------------

test('a real reveal stroke undoes to the exact pre-stroke mask and redoes back', () => {
  const live = mask(64, 64);
  const before = copy(live);

  stampFog(live, { x: 20, y: 20, radius: 8, mode: 'reveal', hardness: 0.5 });
  stampFog(live, { x: 24, y: 20, radius: 8, mode: 'reveal', hardness: 0.5 });
  const after = copy(live);
  assert.notDeepEqual([...after.data], [...before.data], 'the stroke painted something');

  const diff = maskDiff(before, live);
  assert.ok(diff.at.length > 0 && diff.at.length < live.data.length, 'only the painted region is recorded');

  applyMaskDiff(live, diff, 'undo');
  assert.deepEqual([...live.data], [...before.data]);
  applyMaskDiff(live, diff, 'redo');
  assert.deepEqual([...live.data], [...after.data]);
});

test('a hide stroke over a revealed area round-trips too', () => {
  const live = mask(32, 32, REVEALED);
  const before = copy(live);
  stampFog(live, { x: 16, y: 16, radius: 6, mode: 'hide', hardness: 1 });
  const after = copy(live);

  const diff = maskDiff(before, live);
  applyMaskDiff(live, diff, 'undo');
  assert.deepEqual([...live.data], [...before.data]);
  applyMaskDiff(live, diff, 'redo');
  assert.deepEqual([...live.data], [...after.data]);
});

// --- the menu label -----------------------------------------------------------

test('the Edit menu names the brush the DM painted with', () => {
  assert.equal(fogStrokeLabel('reveal'), 'Reveal Fog');
  assert.equal(fogStrokeLabel('hide'), 'Hide Fog');
  assert.equal(fogStrokeLabel(undefined), 'Reveal Fog', 'anything that is not hide reveals (stampFog’s rule)');
});

// --- one interleaved timeline --------------------------------------------------

test('Fog strokes and other edits undo in the exact order they happened', () => {
  // The acceptance criterion #106 exists for: one stack, walked back in true
  // chronological order, with a raster snapshot and a message replay sitting
  // side by side as ordinary entries. The stack (undo.js) is the real one; the
  // "object edit" here is a stand-in for a replayed message, since what is
  // being proven is the ordering, not the reducer.
  const history = createUndoHistory();
  const live = mask(16, 16);
  let tokenX = 0;
  const log = [];

  const fogEntry = (label, paint) => {
    const before = copy(live);
    paint();
    const diff = maskDiff(before, live);
    return {
      label,
      undo: () => {
        applyMaskDiff(live, diff, 'undo');
        log.push(`undo ${label}`);
      },
      redo: () => {
        applyMaskDiff(live, diff, 'redo');
        log.push(`redo ${label}`);
      },
    };
  };
  const moveEntry = (label, from, to) => ({
    label,
    undo: () => {
      tokenX = from;
      log.push(`undo ${label}`);
    },
    redo: () => {
      tokenX = to;
      log.push(`redo ${label}`);
    },
  });

  // stroke, move, stroke — in that order, on one Scene.
  history.push('s1', fogEntry('Reveal Fog', () => stampFog(live, { x: 4, y: 4, radius: 3, mode: 'reveal', hardness: 1 })));
  const afterFirstStroke = copy(live);
  tokenX = 7;
  history.push('s1', moveEntry('Move Token', 0, 7));
  history.push('s1', fogEntry('Hide Fog', () => stampFog(live, { x: 4, y: 4, radius: 3, mode: 'hide', hardness: 1 })));

  assert.deepEqual(history.state('s1'), {
    canUndo: true,
    canRedo: false,
    undoLabel: 'Hide Fog',
    redoLabel: null,
  });

  history.undo('s1').undo();
  assert.deepEqual([...live.data], [...afterFirstStroke.data], 'the newest step is the fog stroke, not the move');
  assert.equal(tokenX, 7, 'the move is still in place');

  history.undo('s1').undo();
  assert.equal(tokenX, 0, 'then the move');

  history.undo('s1').undo();
  assert.ok(
    [...live.data].every((v) => v === FOGGED),
    'and finally the first stroke — a fully fogged Scene again',
  );
  assert.deepEqual(log, ['undo Hide Fog', 'undo Move Token', 'undo Reveal Fog']);

  // Forward again, in the mirror order.
  history.redo('s1').redo();
  history.redo('s1').redo();
  history.redo('s1').redo();
  assert.equal(tokenX, 7);
  assert.deepEqual(log.slice(3), ['redo Reveal Fog', 'redo Move Token', 'redo Hide Fog']);
  assert.equal(history.state('s1').canRedo, false);
});
