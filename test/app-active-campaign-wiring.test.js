// Regression guard for the Active Campaign wiring in app.js (ADR-0018, issue #90).
//
// app.js is the browser entry module — it has no exports and can't be imported
// under node (see app-load.test.js) — so, like app-route-wiring.test.js, we assert
// the wiring by scanning source. The pure decision core (resolveActive /
// reconcileActive) is unit-tested directly in activeCampaignState.test.js; these
// checks guard the *wiring* that the pure core hangs off, especially the subtle
// boot-once invariant (a state echo must not re-run boot and undo an intentional
// Close).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');

test('app.js imports the pure reconcile/boot core', () => {
  assert.match(src, /import\s*\{[\s\S]*resolveActive[\s\S]*reconcileActive[\s\S]*\}\s*from\s*'\.\/activeCampaignState\.js'/);
});

test('reconcileEditing gates boot resolution behind bootResolved, running it once', () => {
  const body = src.slice(src.indexOf('function reconcileEditing'), src.indexOf('function reconcileEditing') + 900);
  // Boot runs only while !bootResolved, and sets the flag so an echo can't re-run.
  assert.match(body, /if\s*\(\s*!bootResolved\s*\)/, 'boot must be gated by !bootResolved');
  assert.match(body, /bootResolved\s*=\s*true/, 'boot must set bootResolved so it runs once');
  assert.match(body, /resolveActive\(/, 'the boot branch delegates to resolveActive');
  assert.match(body, /reconcileActive\(/, 'the steady-state branch delegates to reconcileActive');
});

test('bootResolved is not derived from editingSceneId (Landing/empty legitimately have no Scene)', () => {
  // The whole point of the flag: gating on "editingSceneId === null" would let an
  // echo re-run boot and re-resume a just-Closed Campaign. Guard against a
  // regression back to that shape inside reconcileEditing.
  const body = src.slice(src.indexOf('function reconcileEditing'), src.indexOf('function reconcileEditing') + 900);
  assert.doesNotMatch(body, /editingSceneId\s*===\s*null/);
});

test('activateCampaign is the single switch primitive: teardown + canonicalize', () => {
  const idx = src.indexOf('function activateCampaign');
  assert.notEqual(idx, -1, 'activateCampaign must exist');
  const body = src.slice(idx, idx + 1800);
  // The same view-local teardown the Scene-switch path performs.
  assert.match(body, /commitTextEdit\(\)/);
  assert.match(body, /commitTokenLabel\(true\)/);
  assert.match(body, /clearSelection\(\)/);
  assert.match(body, /activeTool\s*=\s*'select'/);
  assert.match(body, /drawPass\s*=\s*null/);
  assert.match(body, /cancelGestures\(\)/);
  // Sets the live fields and canonicalizes the hash so it mirrors active state.
  assert.match(body, /activeCampaignId\s*=\s*nextCampaignId/);
  assert.match(body, /canonicalizeHash\(\)/);
});

test('canonicalizeHash mirrors active state via replaceState (Landing → #/)', () => {
  const idx = src.indexOf('function canonicalizeHash');
  assert.notEqual(idx, -1, 'canonicalizeHash must exist');
  const body = src.slice(idx, idx + 400);
  assert.match(body, /formatHash\(activeCampaignId,\s*editingSceneId\)/);
  assert.match(body, /'#\/'/, 'Landing canonicalizes to the #/ hash');
  assert.match(body, /replaceState/, 'canonicalization replaces, it does not push');
});

test('openForEditing routes a foreign Scene through activateCampaign', () => {
  const idx = src.indexOf('function openForEditing');
  const body = src.slice(idx, idx + 600);
  assert.match(body, /campaign\.id\s*!==\s*activeCampaignId/);
  assert.match(body, /activateCampaign\(/);
});

test('activateCampaign enforces the leave-stops-Present invariant', () => {
  const idx = src.indexOf('function activateCampaign');
  const body = src.slice(idx, idx + 1600);
  // It consults the pure rule with the Campaign being left (the current active id).
  assert.match(body, /presentStopForLeave\(\{[\s\S]*leavingCampaignId:\s*activeCampaignId/);
  // A Viewer-blanking leave is blocked while disconnected — no local blank without a
  // delivered stop — and reverts the hash the aborted navigation may have moved.
  assert.match(body, /if\s*\(\s*!isConnected\(\)\s*\)/);
  assert.match(body, /can.?t switch campaigns while reconnecting/i);
  assert.match(body, /canonicalizeHash\(\)/);
  // When connected it issues the stop, shows the transient status, and logs a
  // diagnostic — no confirmation modal.
  assert.match(body, /stopPresent\(/);
  assert.match(body, /Viewer blanked/);
  assert.match(body, /console\.(debug|log)/);
});

test('the block path guards on connection, not just the disconnect banner', () => {
  // isConnected keys off the live link status onStatus mirrors, since sync.send
  // drops silently unless the socket is OPEN (ADR-0018 §3.8).
  assert.match(src, /function isConnected\(\)/);
  assert.match(src, /linkStatus\s*=\s*link/);
});

test('the pending present-stop re-asserts on snapshot and reconnect, and clears on !==', () => {
  // The pending stop is best-effort: re-asserted against each fresh snapshot and on
  // reconnect, cleared via the pure pendingStopApplies (which keys on !==, never null).
  const idx = src.indexOf('function reassertPendingPresentStop');
  assert.notEqual(idx, -1, 'reassertPendingPresentStop must exist');
  const body = src.slice(idx, idx + 700);
  assert.match(body, /pendingStopApplies\(/);
  assert.match(body, /pendingPresentStop\s*=\s*null/, 'clears the pending stop when it no longer applies');
  // Wired to both the state snapshot and the reconnect edge.
  const onState = src.slice(src.indexOf('onState(next)'), src.indexOf('onState(next)') + 700);
  assert.match(onState, /reassertPendingPresentStop\(\)/);
  const onStatus = src.slice(src.indexOf('onStatus(link)'), src.indexOf('onStatus(link)') + 1000);
  assert.match(onStatus, /reassertPendingPresentStop\(\)/);
});

test('stopPresent tracks the stale id and sends a present-stop (present with no Scene)', () => {
  const idx = src.indexOf('function stopPresent');
  const body = src.slice(idx, idx + 400);
  assert.match(body, /pendingPresentStop\s*=\s*\{\s*staleSceneId\s*\}/);
  assert.match(body, /sendPresentStop\(\)/);
  // The stop itself is a `present` naming no Scene, which the store nulls on.
  const stop = src.slice(src.indexOf('function sendPresentStop'), src.indexOf('function sendPresentStop') + 300);
  assert.match(stop, /sync\.send\(\{\s*type:\s*'present',\s*sceneId:\s*null\s*\}\)/);
});

test('the library-level per-Campaign collapse Set is retired', () => {
  // ADR-0018: one Campaign, nothing to collapse between. The old module-level
  // `collapsed` Set and its toggle listener must be gone (collapsedGroups, the
  // in-Scene object-list state, is a different concern and stays).
  assert.doesNotMatch(src, /const\s+collapsed\s*=\s*new Set\(\)/);
});
