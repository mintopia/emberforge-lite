// Regression guard for "Escape returns to the Select pointer" (follow-up to #97).
//
// app.js is the browser entry module and can't be imported under node (see
// app-load.test.js), so — the app-*-wiring idiom — these static checks assert the
// wiring: the global keyboard Escape handler, once a live pick has been dropped,
// puts a non-Select tool away by switching to Select, but only when the editor is
// idle (no in-flight gesture, wall/door trace, or open variant dropdown consuming
// Escape through its own handler first).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');

// The Delete/Escape selection handler — its comment anchors the block.
const handler = src.slice(src.indexOf('Delete/Backspace removes the whole selection'));
const block = handler.slice(0, 1800);

test('Escape drops a live pick before anything else', () => {
  assert.match(
    block,
    /if \(selection\.size \|\| cameraSelected\) \{\s*clearSelection\(\);/,
    'a live selection/Camera pick is cleared first',
  );
});

test('with nothing picked, Escape puts a non-Select tool away', () => {
  assert.match(
    block,
    /!isSelectTool\(\)[\s\S]*?setActiveTool\('select'\)/,
    "Escape must switch a non-Select tool back to the Select pointer",
  );
});

test('the tool only clears when the editor is idle', () => {
  // In-progress gestures / traces / an open dropdown each consume Escape via
  // their own handler, so the return-to-Select is gated behind them.
  assert.match(block, /!pointerGestureInFlight\(\)/, 'no in-flight pointer gesture');
  assert.match(block, /!wallDraw/, 'no wall trace in progress');
  assert.match(block, /!doorDraw/, 'no door placement in progress');
  assert.match(block, /!openToolMenu/, 'no variant dropdown open');
});
