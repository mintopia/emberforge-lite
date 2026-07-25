# Plan Review Log: One Active Campaign

Act 1 (grill-with-docs) complete — plan locked in `PLAN-active-campaign.md`, CONTEXT.md updated (Presented Scene amended; Active Campaign + Landing added), ADR-0018 written. MAX_ROUNDS=5.

## Round 1 — Codex

VERDICT: REVISE. 14 findings. Verified the highest-stakes code claims — all real:
- Only `popstate` is wired (app.js:8432), never `hashchange`; the menu navigates by `location.hash =` (app-menu.js:107), which fires **hashchange**, so menu→render is a latent gap the plan would inherit.
- `campaign/create` mints the id server-side (`this.#newId()`, store.js:287) and the client sends only `{type,name}` (app.js:4623) → "activate the created campaign" had no id to key on.
- `/api/import` returns `{ok, campaignId}` (index.js:547) but `runCampaignImport` discards the body ("nothing to do here", ~app.js:4685) → activate-after-import had nothing to route to.
- `clickExportCampaign` regex is full-route-only (app-menu.js:54) and `hashForCampaign` skips empty campaigns (app-menu.js:72) → both break under Campaign-only routes.

### Claude's response
Accepted 13 of 14, rejected 1 in part. Changes folded into `PLAN-active-campaign.md` and ADR-0018:
1. **Close Campaign menu item + command + handler** — added (was referenced but never wired). §Approach 6, 3.
2. **`bootResolved` flag** — added; boot resolution runs exactly once (Landing/empty-campaign legitimately have `editingSceneId=null`, so the old first-frame test would re-fire). §Approach 5.
3. **Boot order corrected** to `presented → valid hash → remembered → Landing` (hash, an explicit intent, now beats remembered; presented still wins for no-flicker crash-recovery). §Approach 5, ADR-0018.
4. **Offline present-stop** — added a `pendingPresentStop` that re-asserts on reconnect until the state echo confirms `presentedSceneId` cleared; switches are best-effort and the existing disconnect banner already signals sync loss. §Approach 3.
5. **Multi-window** — *rejected the aggressive auto-reconcile* (forcing/stopping present per-snapshot on a foreign campaign makes two windows fight). Instead **scoped the invariant to the single-window model** (the supported one, ADR-0001/0012) and narrowed the reconnect reconciliation to only this window's own requested stop. ADR-0018 consequences.
6. **Shared `applyRoute(parseHash(location.hash))`** wired to both `hashchange` and `popstate` — fixes the latent menu-nav gap. §Approach 7.
7. **Client-mint the campaign id** and send it in `campaign/create` (server honours a valid provided id, else mints), so the creator activates the exact campaign. §Approach 3.
8. **Parse `/api/import` response** and activate `campaignId` (new and replace modes). §Approach 3.
9. **Menu rebuild on Store change** — expose a commit/`onChange` hook from `server/index.js` so the Open Campaign… list tracks create/delete/rename, not just navigation. §Approach 6.
10. **`clickExportCampaign` → `parseHash`**, accepts `{sceneId:null}`. §Approach 7.
11. **`hashForCampaign` returns `formatHash(id, null)`** for any live campaign. §Approach 7.
12. **Centralized activation/close cleanup** — route close/switch through the same teardown as `openForEditing` (`commitTextEdit`, `commitTokenLabel`, `clearSelection`, neutral tool, cancel in-flight gestures, `drawPass=null`, ping scene). §Approach 3.
13. **Landing "Open…" contradiction resolved** — "no switcher" scoped to the *campaign-open* UI; Landing may host a picker. On desktop, Landing's Open… invokes the native **Open Campaign…** menu; a modal all-campaigns list is the browser-only fallback. §Approach 5, ADR-0018.
14. **Extract pure `public/activeCampaignState.js`** (reconciliation + boot resolution) so it's unit-testable, matching the hashRoute.js/sceneViewState.js/recents.js pattern. §Approach 1, 8.
15. **Observability** — *no confirmation modal* (the DM explicitly rejected a confirm prompt in Act 1), but added a **transient status** ("Viewer blanked — switched away from <campaign>") and a dev-diagnostic log on stop-present. §Approach 3.

## Round 2 — Codex

VERDICT: REVISE. Explicitly confirmed **10 of the 14 Round-1 findings resolved** (Close, `bootResolved`, hash-beats-remembered, hashchange/popstate, import activation, export/hashForCampaign, pure `activeCampaignState.js`, teardown, observability-without-prompt). 9 new/refinement findings on the revised areas — verified the two server claims: `createServer` already has a single `onChange` used for autosave (index.js:190/711); `sync.send` drops silently while disconnected (sync.js:43).

### Claude's response
Accepted all 9 (all mechanical correctness, none overturns the design):
1. **Offline** — the Viewer can stay connected while only the DM socket drops, so a local blank without a delivered stop desyncs players. Changed from "optimistic + reassert" to **block a Viewer-blanking leave while disconnected** ("Can't switch while reconnecting"); reassert only applies once connected. §3.8.
2. **`pendingPresentStop` stuck** — clear as soon as `presentedSceneId !== staleSceneId` (null *or* another window presented), not only on null. §3.8.
3. **Client-minted id race** — server **rejects** an invalid/colliding provided id (never silently mints a different one); client activates via echo. §3.9.
4. **Create/import activation echo-order** — `pendingActivationCampaignId`; activate only when the snapshot contains the id, so `reconcileActive` can't bounce it to Landing. §3.9.
5/7. **Export/Close hash drift** — canonicalize `location.hash` via `history.replaceState` on every active-state change (incl. a remembered campaign that booted at `#/`); Close drives the route/close handler directly rather than hash-diffing. §3.6, §6.16.
6. **Desktop Landing "Open…"** — a renderer button can't open a native submenu; **hide it on desktop** (app menu Open Campaign… + Landing Recent cover it); modal is browser-only. §5.14.
8. **Store `onChange` already used for autosave** — **compose** menu-rebuild with autosave at the `createServer` wiring site; do not add a second slot or replace persistence. §6.16.
9. **`leaveActiveCampaign` too coarse** — generalized to `activateCampaign(nextCampaignId, targetSceneId = firstSceneOrNull)` so `openForEditing(foreignScene)` lands on the requested Scene. §3.6.
10. **CONTEXT vs ADR** — scoped the CONTEXT.md invariant phrasing to "From the DM View…" so the glossary and ADR-0018's single-window note agree.

## Round 3 — Codex

VERDICT: REVISE. Confirmed **8 more addressed** (offline block, pendingPresentStop clear, id-reject, activate-on-echo, canonicalization, desktop-Landing-Open hidden, `activateCampaign(id, sceneId)`, CONTEXT scoping). 3 new sequencing findings — verified: `/api/import` commits+broadcasts before its response is read (index.js:539); `createServer` boots before the DM window/menu (main.js:34); `sync.js` routes non-state messages via `onMessage`.

### Claude's response
Accepted all 3 (final-mile sequencing):
1. **Import activation race** — the WS snapshot can beat the HTTP response, so switched to **check-then-pend**: activate immediately if `state.campaigns` already holds the id, else set `pendingActivationCampaignId`. Applies to create and import. §3.9.
2. **Menu-rebuild composition ordering** — `createServer` boots before the menu exists, so a compile-time `compose` is impossible. Expose a **post-boot `subscribeCommit(fn)` observer** on the server handle (multi-subscriber fan-out beside autosave); `installAppMenu` subscribes `rebuild` after boot. §6.16.
3. **Create-rejection client path** — defined the message `{ type:'campaign/create-rejected', id, reason }` routed via `sync.onMessage`, clearing `pendingActivationCampaignId` and surfacing failure through the existing OK-only modal. §3.9.

## Round 4 — Codex

VERDICT: APPROVED. All three Round-3 blockers confirmed addressed (check-then-pend incl. the import broadcast-before-response race; `subscribeCommit(fn)` post-boot observer; concrete `campaign/create-rejected` shape + cleanup + feedback). No remaining blocker. Non-blocking guardrail suggestion — add tests for the import race, `campaign/create-rejected`, and `subscribeCommit` fan-out — folded into §8.20.

## Resolution — CONVERGED (4 rounds)

Plan approved. CONTEXT.md (Presented Scene / Active Campaign / Landing) and ADR-0018 updated during Act 1 + revised for Codex consistency. Awaiting DM sign-off before any code.
