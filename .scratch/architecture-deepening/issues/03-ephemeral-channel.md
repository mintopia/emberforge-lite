# 03 — Grill: name the ephemeral relay channel

**Type:** grilling
**Status:** CLOSED — declined/deferred (2026-07-20). Reason in `map.md`: three ephemeral kinds
with different payload shapes (accumulate / replace / append+timer) → leaky abstraction risk;
small test win; no fourth kind expected. Revisit when a fourth ephemeral kind arrives.
**Strength:** Worth exploring

**Files:** `server/index.js` (3 relay blocks) · `public/app.js` (send + clear-on-scene) · `public/viewer.html` (receive + expire).

## The candidate

Fog strokes, shared Measurements, and Pings are all the same *kind* of thing: ephemeral,
never in the store, relayed to other clients, keyed by the presented Scene, cleared on
scene change, replayed on receipt. The rules are re-derived in five places:

- Server: three copy-paste blocks — `if (message.type === X) { if (valid) broadcast(...); return; }`.
- DM (`app.js`): send + `syncMeasureScene`/`syncPingScene`/`onRelayedFogStroke` + expiry timers.
- Viewer (`viewer.html`): `onMeasureSet`/`onPingDrop`/`onFogStroke` + `expirePing` + clear-on-state.

The "clear stale ephemeral state when the presented Scene switches" logic is exactly where
a subtle bug hides (a ping/measurement showing over the wrong Scene).

Deepen into: a server relay table (`{ type → validate }` → broadcast), and a client
`ephemeralChannel(sceneId)` owning the scene-keyed list, clear-on-change, and timers.

## Grilling decision tree

- **Server side scope.** Is a data-driven relay table worth it for three entries, or is
  it just moving three `if`s into a map? What does it buy beyond removing copy-paste —
  and does the fog/measure/ping *validation* differ enough that the table needs per-type
  validators anyway?
- **Client channel — one or per-kind?** The payloads differ: fog = accumulating stamps
  into a mask, measure = replace-the-whole-set, ping = append + per-item timer. Is the
  shared part (scene-key + clear-on-change + expiry) enough to justify one `ephemeralChannel`,
  or do we get a leaky abstraction? Keep the *cores* (`fog`, `measure`, `ping`) where they are.
- **DM vs. Viewer symmetry.** The DM authors + clears; the Viewer receives + expires. Is
  it one channel abstraction used both sides, or two (a sender and a receiver)?
- **Where clear-on-scene lives.** Today it's split (`app.js` `syncMeasureScene`, Viewer's
  `onState`). Can the channel own it entirely, driven by one "presented scene changed" event?
- **Naming.** Add `Ephemeral channel` to `CONTEXT.md`? The domain already names Measurement
  and Ping as ephemeral; the shared trait is unnamed. ADR-worthy? (Cross-refs ADR-0002 on
  what the socket carries, ADR-0006 on fog's stroke-relay-plus-refetch.)
- **What tests become possible.** The clear-on-scene-switch and expiry logic is untested
  and bug-prone — a pure channel with an injected clock is testable. Is that the main win?
- **YAGNI check.** Three kinds exist. Do we expect a fourth ephemeral kind soon enough to
  pay for the abstraction now?

## Definition of done for this grilling

A decision in `map.md`: proceed (server table? client channel? both? one or two client
abstractions?) or decline (load-bearing reason → offer an ADR). If proceed, update
`CONTEXT.md`/ADRs and spin out a task ticket.
