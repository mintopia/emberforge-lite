# 01 — Unified object model

**What to build:** Replace a Scene's `overlays[]` with one ordered `objects[]` array of
typed Objects `{ id, type, visible, shared, locked, …typeSpecific }` (ADR-0007), array
order = z-order. Generalise the `overlay/*` reducer messages to `object/*`
(add/update/set-visible/**set-shared**/set-lock/reorder/remove). Migrate existing overlays
in place as `type:'overlay', shared:true`; new Objects default `shared:false`. Give every
Object the two axes (visible + shared) with the confirmed rendering: hidden ⇒ gone on both
surfaces; visible+shared ⇒ normal on both; visible+DM-only ⇒ semi-opaque on the DM View,
absent on the Viewer, *except* Measurements which recolour to `--dm` violet. Promote
Measurements to persisted Objects (no longer cleared on scene change; keep `highlight`).
Store Fog's z-position within the stack as a movable, non-Object layer (ADR-0008). Add the
`--dm` violet token family to the client stylesheet. Parity release — no new user-facing
tool yet; overlays/measurements keep working, now over the new spine.

**Blocked by:** none (docs already landed: ADR-0007, ADR-0008, CONTEXT.md, DESIGN.md).

**Status:** done

- [x] `Scene.objects[]` replaces `overlays[]`; one-time migration of persisted `library.json`.
- [x] A shared list-core owns common fields (`visible`/`shared`/`locked`) + reorder; per-type
      cores normalise their own geometry behind Seam A (ADR-0005).
- [x] `object/*` reducer family; old `overlay/*` messages either aliased or migrated in the client.
- [x] Measurements persist as Objects (server store), default not-shared, retain `highlight`;
      ephemeral `measure/set` relay retired.
- [x] Fog's stack position persisted; render honours below-fog occlusion on the Viewer, above-fog float.
- [x] Two-axis rendering on DM View + Viewer (semi-opaque DM-only; `--dm` recolour for Measurements).
- [x] `--dm` / `--dm-tint` / `--dm-glow` tokens added.
- [x] Seam-A tests: Object normalisation per type, reorder, measurement-as-Object size-in-feet.
- [x] `node --test` green; existing overlay + measurement behaviour preserved through migration.

## Comments

Implemented 2026-07-21. Notes on the shape it landed with:

- The stack's Fog slot is a single non-Object marker row `{ id: 'fog', type: 'fog' }` inside
  `objects[]` (ADR-0008's "the ordering must carry a non-Object marker"); `object/reorder`
  moves it, everything else refuses it. No fog-drag UI yet — that's ticket 02's list.
- Migration runs in the Store constructor (`migrateLibrary`, idempotent), so the persisted
  `library.json` migrates on first load and re-saves migrated on the next change.
- Insertion keeps each type's pre-migration band: new overlays splice in just below the Fog
  marker, new measurements land on top of the stack.
- Old `overlay/*` messages were migrated in the client (no server aliases kept); the client is
  the only producer and ships in lockstep.
- Verified live: legacy library migrated over WS, ruler drawn → persisted → violet DM-only on
  the DM View, absent on the Viewer until `object/set-shared` → azure. 213 tests green.
