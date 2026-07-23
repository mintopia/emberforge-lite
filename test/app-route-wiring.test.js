// Regression guard for the shared hash-route handler wiring (ADR-0018, issue #89).
//
// app.js is the browser entry module — it has no exports and can't be imported
// under node (see app-load.test.js), so we assert the wiring by scanning source.
// The latent bug this slice fixes: the native menu navigates by assigning
// location.hash, which fires `hashchange`, but only `popstate` was wired — so
// menu-driven navigation was a silent no-op. The fix routes BOTH events through
// one `applyRoute`, and `applyRoute` decides via the pure `routeTargetScene`.
//
// These are static checks, but they go red on exactly the class of regression
// that reintroduces the bug (dropping the hashchange listener, or forking the two
// events onto separate handlers again).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');

test('app.js defines a single applyRoute handler', () => {
  const defs = src.match(/function\s+applyRoute\s*\(/g) ?? [];
  assert.equal(defs.length, 1, 'expected exactly one applyRoute function definition');
});

test('applyRoute is wired to hashchange (the native-menu navigation event)', () => {
  assert.match(
    src,
    /addEventListener\(\s*'hashchange'\s*,\s*\(\)\s*=>\s*applyRoute\(/,
    'hashchange must route through applyRoute — this is the menu-navigation bug fix',
  );
});

test('applyRoute is wired to popstate (back/forward)', () => {
  assert.match(
    src,
    /addEventListener\(\s*'popstate'\s*,\s*\(\)\s*=>\s*applyRoute\(/,
    'popstate must route through the same applyRoute handler',
  );
});

test('applyRoute resolves its target through the pure routeTargetScene decision', () => {
  const body = src.slice(src.indexOf('function applyRoute'));
  assert.match(
    body.slice(0, 400),
    /routeTargetScene\(/,
    'applyRoute should delegate the route decision to routeTargetScene',
  );
});

// The native File → Close Campaign item (issue #92) drives a renderer-owned close.
// It must NOT hash-diff: the hash is canonicalized to #/ on every active-state
// change, so it can already be #/ while a Campaign is active — assigning #/ would
// fire no hashchange and the Close would silently no-op. So the renderer exposes a
// close that runs applyRoute(null) (the Landing close handler, keyed off the live
// activeCampaignId, not the hash).
test('a renderer-owned Close handler runs applyRoute(null), not a hash assignment', () => {
  const m = src.match(/window\.emberforgeCloseCampaign\s*=\s*\(\)\s*=>\s*applyRoute\(\s*null\s*\)/);
  assert.ok(m, 'window.emberforgeCloseCampaign closes via applyRoute(null)');
});
