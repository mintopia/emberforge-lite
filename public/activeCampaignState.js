// The pure reconcile/boot core of "One Active Campaign" (ADR-0018). No DOM, no
// network, no history/localStorage — a sibling in spirit to hashRoute.js and
// sceneViewState.js: app.js holds the live `activeCampaignId`/`editingSceneId`
// fields and all the wiring (history.replaceState, view teardown, render), and
// delegates the *decision* — which Campaign is active, which Scene is open — to
// these two functions so it can be unit-tested in isolation.
//
// Both return the same shape, `{ activeCampaignId, editingSceneId }`:
//   - resolveActive  → boot resolution, run exactly ONCE (behind app.js's
//     `bootResolved` flag). Order: surviving Presented Scene's Campaign → valid
//     hash route → remembered Active Campaign (persisted client-side, ADR-0018 §4)
//     → Landing. There is no first-Campaign fallback: nothing to resume lands on
//     Landing.
//   - reconcileActive → the steady-state keep-valid pass, run on every snapshot.
//     It NEVER scans into another Campaign: the Active Campaign is the whole world.
//
// `editingSceneId` is always constrained to belong to the Active Campaign or be
// null; a null `activeCampaignId` is the Landing state (no Scene, ever).

// The Campaign that owns a Scene id, or undefined. Scans the library — used only
// for the Presented-Scene boot tier, where we genuinely don't yet know which
// Campaign holds the survivor.
function campaignOfScene(campaigns, sceneId) {
  if (!sceneId) return undefined;
  return campaigns.find((c) => c.scenes.some((s) => s.id === sceneId));
}

// The first Scene id of a Campaign, or null for an empty Campaign. An empty
// Campaign is a legitimate active state (Landing is the *no Campaign* state, not
// the *no Scene* state), so null here means "active, nothing open".
function firstSceneOf(campaign) {
  return campaign?.scenes[0]?.id ?? null;
}

// Boot-time resolution of the Active Campaign, run exactly once. The order is
// presented → hash → remembered → Landing (ADR-0018 §4, PLAN §5). Presented wins
// so crash-recovery never flickers the Viewer; an explicit hash (deep link / menu
// start URL) beats the *remembered* implicit state; the remembered Active Campaign
// resumes the last one the DM was working in (persisted client-side, pruned against
// live ids — activeCampaignStore.js); else Landing. There is no first-Campaign
// fallback: launching with nothing to resume lands on Landing, not an arbitrary
// Campaign.
//
// @param {object} args
// @param {Array<{id:string, scenes:Array<{id:string}>}>} args.campaigns
// @param {string|null} args.presentedSceneId  the surviving server-side On-Air Scene
// @param {{campaignId:string, sceneId:string|null}|null} args.route  parsed hash
// @param {{activeCampaignId:string, editingSceneId:string|null}|null} args.remembered  the persisted record
// @returns {{activeCampaignId:string|null, editingSceneId:string|null}}
export function resolveActive({ campaigns, presentedSceneId, route, remembered }) {
  const list = campaigns ?? [];

  // 1. A surviving Presented Scene forces its own Campaign active — free
  //    crash-recovery, players' view never interrupted.
  const presenting = campaignOfScene(list, presentedSceneId);
  if (presenting) {
    return { activeCampaignId: presenting.id, editingSceneId: presentedSceneId };
  }

  // 2. A valid hash route — explicit intent beats the remembered/implicit tier.
  if (route) {
    const routed = list.find((c) => c.id === route.campaignId);
    if (routed) {
      const editingSceneId =
        route.sceneId && routed.scenes.some((s) => s.id === route.sceneId)
          ? route.sceneId
          : firstSceneOf(routed);
      return { activeCampaignId: routed.id, editingSceneId };
    }
  }

  // 3. The remembered Active Campaign, if it still exists (a Campaign deleted
  //    between launches falls through to Landing, not an error). Its remembered
  //    Scene is honoured only while it still belongs to that Campaign; otherwise
  //    the Campaign's first Scene, or null for an empty Campaign (still active).
  if (remembered) {
    const rememberedCampaign = list.find((c) => c.id === remembered.activeCampaignId);
    if (rememberedCampaign) {
      const editingSceneId =
        remembered.editingSceneId && rememberedCampaign.scenes.some((s) => s.id === remembered.editingSceneId)
          ? remembered.editingSceneId
          : firstSceneOf(rememberedCampaign);
      return { activeCampaignId: rememberedCampaign.id, editingSceneId };
    }
  }

  // 4. Nothing to resume — Landing.
  return { activeCampaignId: null, editingSceneId: null };
}

// Steady-state reconciliation: keep `editingSceneId` valid *within* the Active
// Campaign, and drop to Landing when the Active Campaign itself is gone. This is
// the boot-once guarantee's other half — it runs on every snapshot echo and, with
// a null `activeCampaignId`, deliberately stays on Landing rather than re-resuming
// a Campaign (that would undo an intentional Close). It never scans other
// Campaigns: the fallback is always the Active Campaign's own first Scene or null.
//
// @param {object} args
// @param {Array<{id:string, scenes:Array<{id:string}>}>} args.campaigns
// @param {string|null} args.activeCampaignId
// @param {string|null} args.editingSceneId
// @returns {{activeCampaignId:string|null, editingSceneId:string|null}}
export function reconcileActive({ campaigns, activeCampaignId, editingSceneId }) {
  const list = campaigns ?? [];

  // Landing stays Landing — no scan for a Campaign to resume.
  if (activeCampaignId == null) {
    return { activeCampaignId: null, editingSceneId: null };
  }

  // The Active Campaign was deleted (or the last one went) → Landing.
  const active = list.find((c) => c.id === activeCampaignId);
  if (!active) {
    return { activeCampaignId: null, editingSceneId: null };
  }

  // A Scene that still belongs to the Active Campaign is kept; anything missing or
  // foreign-to-active falls back to the Active Campaign's first Scene, or null for
  // an empty Campaign (which stays active).
  if (editingSceneId && active.scenes.some((s) => s.id === editingSceneId)) {
    return { activeCampaignId, editingSceneId };
  }
  return { activeCampaignId, editingSceneId: firstSceneOf(active) };
}

// The leave-stops-Present rule — the pure core of the ADR-0018 invariant: the
// Presented Scene always belongs to the Active Campaign, so leaving a Campaign that
// owns the Presented Scene must stop the presentation and blank the Viewer. Given
// the Campaign being left and the server's current `presentedSceneId`, returns the
// Scene id to stop (the "stale" id a pending-stop is then tracked against), or null
// when the leave does not touch the Viewer:
//   - nothing is presented, or
//   - the leave is *from* Landing (no Campaign to leave), or
//   - the Presented Scene belongs to a *different* Campaign — the invariant's
//     single-window scope: a foreign window's presentation from another Campaign is
//     never ours to stop, and a within-Campaign Scene switch never leaves at all.
//
// @param {object} args
// @param {Array<{id:string, scenes:Array<{id:string}>}>} args.campaigns
// @param {string|null} args.leavingCampaignId  the Active Campaign being left
// @param {string|null} args.presentedSceneId
// @returns {string|null}
export function presentStopForLeave({ campaigns, leavingCampaignId, presentedSceneId }) {
  if (!presentedSceneId || leavingCampaignId == null) return null;
  const leaving = (campaigns ?? []).find((c) => c.id === leavingCampaignId);
  if (!leaving) return null;
  return leaving.scenes.some((s) => s.id === presentedSceneId) ? presentedSceneId : null;
}

// Create/import activation, the check-then-pend decision (ADR-0018 §3.9). Creating
// or importing a Campaign makes it the Active Campaign, but activating an id the
// current `campaigns` snapshot doesn't yet hold would be bounced straight back to
// Landing by reconcileActive — and the state broadcast can arrive BEFORE the
// create/import response (an import commits and broadcasts before its HTTP response
// is read) or after it. So we never activate a not-yet-present id: given a target,
// if `campaigns` already holds it → activate now (pend nothing); else stash it as the
// pending activation and activate on the first snapshot that includes it. The caller
// clears the pending id the moment `activateNow` flips true, so it activates exactly
// once regardless of ordering.
//
// @param {object} args
// @param {Array<{id:string}>} args.campaigns
// @param {string|null|undefined} args.targetCampaignId  the freshly created/imported id
// @returns {{activateNow:boolean, pendingActivationCampaignId:string|null}}
export function activationForTarget({ campaigns, targetCampaignId }) {
  if (!targetCampaignId) return { activateNow: false, pendingActivationCampaignId: null };
  const present = (campaigns ?? []).some((c) => c.id === targetCampaignId);
  return present
    ? { activateNow: true, pendingActivationCampaignId: null }
    : { activateNow: false, pendingActivationCampaignId: targetCampaignId };
}

// The pending present-stop clear condition (ADR-0018 §3.8). `sync.send` drops
// silently while the DM socket is down, so an issued stop is best-effort: we keep a
// pending stop keyed by the stale Scene id and re-assert it on each state snapshot /
// reconnect *while the server still reports that Scene presented*. It clears the
// moment the Presented Scene is no longer the stale one — cleared to null, OR
// another window presented something else — never keyed on null alone (that would
// let us keep fighting a second window's fresh presentation). Returns true while the
// pending stop still applies (re-assert), false to clear it.
//
// @param {object} args
// @param {string|null} args.presentedSceneId  the server's current On-Air Scene
// @param {string} args.staleSceneId           the id the pending stop is tracking
// @returns {boolean}
export function pendingStopApplies({ presentedSceneId, staleSceneId }) {
  return presentedSceneId === staleSceneId;
}
