// Unit tests for public/activeCampaignState.js — the pure reconcile/boot core of
// the One Active Campaign feature (ADR-0018). No DOM, no network, no history API:
// just the branching that decides which Campaign is active and which Scene is
// open, given the live library plus the current active/editing/boot inputs. The
// live fields and the history/localStorage wiring live in app.js; this is the
// unit-testable decision behind them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveActive,
  reconcileActive,
  presentStopForLeave,
  pendingStopApplies,
} from '../public/activeCampaignState.js';

// A small three-Campaign library: one with two Scenes, one with one, one empty.
const campaigns = [
  { id: 'c1', name: 'One', scenes: [{ id: 's1' }, { id: 's2' }] },
  { id: 'c2', name: 'Two', scenes: [{ id: 's3' }] },
  { id: 'c3', name: 'Empty', scenes: [] },
];

// --- resolveActive: boot resolution order (presented → hash → first) ---------

test('resolveActive: a surviving Presented Scene forces its Campaign active', () => {
  // Even with a hash pointing elsewhere, the Presented Scene wins (crash-recovery
  // never flickers the Viewer — ADR-0018).
  const out = resolveActive({
    campaigns,
    presentedSceneId: 's3',
    route: { campaignId: 'c1', sceneId: 's1' },
  });
  assert.deepEqual(out, { activeCampaignId: 'c2', editingSceneId: 's3' });
});

test('resolveActive: a stale Presented Scene id falls through to the hash tier', () => {
  const out = resolveActive({
    campaigns,
    presentedSceneId: 'gone',
    route: { campaignId: 'c1', sceneId: 's2' },
  });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's2' });
});

test('resolveActive: a full hash route opens its Campaign and Scene', () => {
  const out = resolveActive({
    campaigns,
    presentedSceneId: null,
    route: { campaignId: 'c1', sceneId: 's2' },
  });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's2' });
});

test('resolveActive: a Scene-less hash route opens the Campaign first Scene', () => {
  const out = resolveActive({
    campaigns,
    presentedSceneId: null,
    route: { campaignId: 'c2', sceneId: null },
  });
  assert.deepEqual(out, { activeCampaignId: 'c2', editingSceneId: 's3' });
});

test('resolveActive: a hash route to an empty Campaign activates it with no Scene', () => {
  const out = resolveActive({
    campaigns,
    presentedSceneId: null,
    route: { campaignId: 'c3', sceneId: null },
  });
  assert.deepEqual(out, { activeCampaignId: 'c3', editingSceneId: null });
});

test('resolveActive: a hash route with a foreign Scene id falls to the Campaign first Scene', () => {
  // The Campaign exists but the Scene does not belong to it (stale deep link).
  const out = resolveActive({
    campaigns,
    presentedSceneId: null,
    route: { campaignId: 'c1', sceneId: 's3' },
  });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's1' });
});

test('resolveActive: a hash route to an unknown Campaign falls to the first-Campaign tier', () => {
  const out = resolveActive({
    campaigns,
    presentedSceneId: null,
    route: { campaignId: 'nope', sceneId: null },
  });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's1' });
});

test('resolveActive: with no Presented Scene and no hash, the first Campaign is active', () => {
  const out = resolveActive({ campaigns, presentedSceneId: null, route: null });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's1' });
});

test('resolveActive: the first-Campaign fallback stays active even when it is empty', () => {
  const emptyFirst = [{ id: 'c3', name: 'Empty', scenes: [] }, ...campaigns.slice(0, 1)];
  const out = resolveActive({ campaigns: emptyFirst, presentedSceneId: null, route: null });
  assert.deepEqual(out, { activeCampaignId: 'c3', editingSceneId: null });
});

test('resolveActive: an empty library resolves to Landing', () => {
  const out = resolveActive({ campaigns: [], presentedSceneId: null, route: null });
  assert.deepEqual(out, { activeCampaignId: null, editingSceneId: null });
});

test('resolveActive: a Presented Scene into an empty library is ignored → Landing', () => {
  const out = resolveActive({ campaigns: [], presentedSceneId: 's1', route: { campaignId: 'c1', sceneId: 's1' } });
  assert.deepEqual(out, { activeCampaignId: null, editingSceneId: null });
});

// --- reconcileActive: keep editing valid within the Active Campaign ----------

test('reconcileActive: a valid Scene in the Active Campaign is left untouched', () => {
  const out = reconcileActive({ campaigns, activeCampaignId: 'c1', editingSceneId: 's2' });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's2' });
});

test('reconcileActive: a null Active Campaign stays Landing (never scans for one)', () => {
  // This is the boot-once guarantee expressed purely: after an intentional Close
  // (activeCampaignId=null), a later state echo runs reconcileActive — not boot —
  // and must NOT resume a Campaign, even though the library is full.
  const out = reconcileActive({ campaigns, activeCampaignId: null, editingSceneId: null });
  assert.deepEqual(out, { activeCampaignId: null, editingSceneId: null });
});

test('reconcileActive: a deleted Active Campaign lands on Landing, not another Campaign', () => {
  const out = reconcileActive({ campaigns, activeCampaignId: 'gone', editingSceneId: 's1' });
  assert.deepEqual(out, { activeCampaignId: null, editingSceneId: null });
});

test('reconcileActive: deleting the last Campaign lands on Landing', () => {
  const out = reconcileActive({ campaigns: [], activeCampaignId: 'c1', editingSceneId: 's1' });
  assert.deepEqual(out, { activeCampaignId: null, editingSceneId: null });
});

test('reconcileActive: a missing editing Scene falls to the Active Campaign first Scene', () => {
  const out = reconcileActive({ campaigns, activeCampaignId: 'c1', editingSceneId: 'deleted' });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's1' });
});

test('reconcileActive: a null editing Scene opens the Active Campaign first Scene', () => {
  const out = reconcileActive({ campaigns, activeCampaignId: 'c1', editingSceneId: null });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's1' });
});

test('reconcileActive: a foreign editing Scene (in another Campaign) is not kept', () => {
  // s3 belongs to c2, not the Active Campaign c1 — reconcile must not follow it
  // into c2; it falls back to c1's own first Scene.
  const out = reconcileActive({ campaigns, activeCampaignId: 'c1', editingSceneId: 's3' });
  assert.deepEqual(out, { activeCampaignId: 'c1', editingSceneId: 's1' });
});

test('reconcileActive: an empty Active Campaign stays active with no Scene open', () => {
  const out = reconcileActive({ campaigns, activeCampaignId: 'c3', editingSceneId: null });
  assert.deepEqual(out, { activeCampaignId: 'c3', editingSceneId: null });
});

test('reconcileActive: an empty Active Campaign drops a stale editing Scene but stays active', () => {
  const out = reconcileActive({ campaigns, activeCampaignId: 'c3', editingSceneId: 's1' });
  assert.deepEqual(out, { activeCampaignId: 'c3', editingSceneId: null });
});

// --- presentStopForLeave: the leave-stops-Present rule (ADR-0018 invariant) ----
// A stop is issued iff the Presented Scene belongs to the Campaign being left; the
// returned id is the "stale" id a pending-stop is then tracked against.

test('presentStopForLeave: the Presented Scene belongs to the left Campaign → stop it', () => {
  const stale = presentStopForLeave({ campaigns, leavingCampaignId: 'c1', presentedSceneId: 's2' });
  assert.equal(stale, 's2');
});

test('presentStopForLeave: the Presented Scene is in ANOTHER Campaign → no stop', () => {
  // s3 belongs to c2; leaving c1 must not stop a presentation it does not own.
  const stale = presentStopForLeave({ campaigns, leavingCampaignId: 'c1', presentedSceneId: 's3' });
  assert.equal(stale, null);
});

test('presentStopForLeave: nothing presented → no stop', () => {
  const stale = presentStopForLeave({ campaigns, leavingCampaignId: 'c1', presentedSceneId: null });
  assert.equal(stale, null);
});

test('presentStopForLeave: leaving from Landing (null Campaign) → no stop', () => {
  // Opening a Campaign from Landing has no Campaign to leave, so it never stops
  // a presentation (which, by the invariant, could only belong to the one you left).
  const stale = presentStopForLeave({ campaigns, leavingCampaignId: null, presentedSceneId: 's2' });
  assert.equal(stale, null);
});

test('presentStopForLeave: a within-Campaign Scene switch never stops Present', () => {
  // The Presented Scene (s1) stays in the Active Campaign (c1) while another of its
  // Scenes is opened; the rule is keyed on the *left* Campaign, and here you are not
  // leaving c1 at all — but even asking "does leaving c1 stop s1?" is a stop, so the
  // structural guard is that a within-Campaign switch never reaches this function.
  // Sanity: presented s1 in c1, and c1 is NOT the campaign being left → no stop.
  const stale = presentStopForLeave({ campaigns, leavingCampaignId: 'c2', presentedSceneId: 's1' });
  assert.equal(stale, null);
});

test('presentStopForLeave: a vanished left Campaign yields no stop', () => {
  const stale = presentStopForLeave({ campaigns, leavingCampaignId: 'gone', presentedSceneId: 's1' });
  assert.equal(stale, null);
});

// --- pendingStopApplies: the pending present-stop clear condition (§3.8) --------
// Re-assert while the server still reports the stale Scene presented; clear as soon
// as the Presented Scene differs from the stale id — NOT only on null.

test('pendingStopApplies: re-asserts while the server still reports the stale Scene', () => {
  assert.equal(pendingStopApplies({ presentedSceneId: 's2', staleSceneId: 's2' }), true);
});

test('pendingStopApplies: clears when the Viewer is now blank (presented → null)', () => {
  assert.equal(pendingStopApplies({ presentedSceneId: null, staleSceneId: 's2' }), false);
});

test('pendingStopApplies: clears when another window presented something else (not only on null)', () => {
  // The clear condition must be "presented !== stale", not "presented === null":
  // a second DM window presenting s5 must also retire our pending stop, or we would
  // keep fighting it and blank their Scene.
  assert.equal(pendingStopApplies({ presentedSceneId: 's5', staleSceneId: 's2' }), false);
});
