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

// The whole `onState(next)` handler of the sync callbacks, bounded by the next
// callback rather than a character count — the handler grows as new per-snapshot
// work joins it, and a fixed window would silently slide off the end.
const onStateBody = src.slice(src.indexOf('onState(next)'), src.indexOf('onStatus(link)'));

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
  assert.match(onStateBody, /reassertPendingPresentStop\(\)/);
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

// --- Create/import activation: client-minted id + check-then-pend (§3.9) -------

test('New Campaign mints the id client-side and check-then-pends its activation', () => {
  // The header New Campaign click handler (the DOM control the menu bridge drives):
  // mint a UUID, send it with the create, then activate the fresh Campaign once the
  // broadcast carries it.
  const idx = src.indexOf("document.querySelector('[data-action=\"new-campaign\"]').addEventListener");
  assert.notEqual(idx, -1, 'the New Campaign header handler must exist');
  const body = src.slice(idx, idx + 1200);
  assert.match(body, /crypto\.randomUUID\(\)/, 'the client mints the Campaign id');
  assert.match(body, /sync\.send\(\{\s*type:\s*'campaign\/create',\s*id,\s*name\s*\}\)/, 'the id is sent with the create');
  assert.match(body, /activateOnceAvailable\(id\)/, 'creating a Campaign activates it (check-then-pend)');
});

test('import reads the created campaignId and check-then-pends its activation', () => {
  // The /api/import response carries { ok, campaignId } (new and replace); the client
  // reads it and activates the resulting Campaign, race-free against the broadcast.
  const idx = src.indexOf('async function runCampaignImport');
  const body = src.slice(idx, idx + 3200);
  assert.match(body, /campaignId\s*\}\s*=\s*commit\.json\(\)/, 'reads campaignId from the import response');
  assert.match(body, /activateOnceAvailable\(campaignId\)/, 'importing a Campaign activates it');
});

test('activateOnceAvailable is the check-then-pend entry, reusing activateCampaign', () => {
  const idx = src.indexOf('function activateOnceAvailable');
  assert.notEqual(idx, -1, 'activateOnceAvailable must exist');
  const body = src.slice(idx, idx + 700);
  // Consults the pure decision, activates now when present, else stashes the pending id.
  assert.match(body, /activationForTarget\(/);
  assert.match(body, /activateCampaign\(targetCampaignId\)/);
  assert.match(body, /pendingActivationCampaignId\s*=/);
});

test('a pending activation resolves on the snapshot that includes it, exactly once', () => {
  // resolvePendingActivation runs on each state frame; it clears the pending id before
  // activating so it can never fire twice, and is wired into onState.
  const idx = src.indexOf('function resolvePendingActivation');
  assert.notEqual(idx, -1, 'resolvePendingActivation must exist');
  const body = src.slice(idx, idx + 700);
  assert.match(body, /activationForTarget\(/);
  assert.match(body, /pendingActivationCampaignId\s*=\s*null/, 'clears the pending id before activating');
  assert.match(body, /activateCampaign\(/);
  assert.match(onStateBody, /resolvePendingActivation\(\)/, 'onState resolves any pending activation');
});

test('campaign/create-rejected clears the pending activation and shows the OK-only modal', () => {
  // A refused client-minted id never broadcasts, so it is routed through the non-state
  // channel (onMessage), where it clears the stranded pending id and surfaces failure.
  const onMessage = src.slice(src.indexOf('onMessage(msg)'), src.indexOf('onMessage(msg)') + 900);
  assert.match(onMessage, /campaign\/create-rejected/, 'routed through the non-state message channel');
  assert.match(onMessage, /onCreateRejected\(/);
  const idx = src.indexOf('function onCreateRejected');
  assert.notEqual(idx, -1, 'onCreateRejected must exist');
  const body = src.slice(idx, idx + 500);
  assert.match(body, /pendingActivationCampaignId\s*===\s*id/, 'clears the pending id only when it matches');
  assert.match(body, /pendingActivationCampaignId\s*=\s*null/);
  assert.match(body, /createFailed\(/, 'surfaces the failure via the OK-only modal');
  // The modal reuses importFailed's confirm-dialog OK-only pattern.
  const modal = src.slice(src.indexOf('function createFailed'), src.indexOf('function createFailed') + 300);
  assert.match(modal, /confirmLabel:\s*'OK'/);
});

test('the library-level per-Campaign collapse Set is retired', () => {
  // ADR-0018: one Campaign, nothing to collapse between. The old module-level
  // `collapsed` Set and its toggle listener must be gone (collapsedGroups, the
  // in-Scene object-list state, is a different concern and stays).
  assert.doesNotMatch(src, /const\s+collapsed\s*=\s*new Set\(\)/);
});
