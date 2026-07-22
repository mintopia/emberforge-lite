# 02 — Vision, Player Vision setting, three-state fog

Type: task
Status: resolved

The payoff slice: flip Player Vision on and the Viewer shows only what the
party can see — live sight clear, explored memory under semi-opaque fog,
the unknown solid black — while exploration stamps permanently into the
painted Fog mask.

- **Scene setting**: `playerVision` boolean, default `false`, persisted with
  the Scene and synced (extend the lighting message or add
  `scene/set-player-vision` — keep the store reducer pure either way).
  UI: toggle in the Lighting tab, plus the ambient hint line ("ambient
  counts as lit at ≥ 50%") showing which side of the line the scene is on.
- **Vision core** (pure module, Seam-A; `public/vision.js` or extend
  `token.js`): a visible Token's Vision =
  `visibilityPolygon(chip centre, blockingSegments)` ∩ (lit ∪ darkvision
  disc). Lit (geometric, ADR-0013): union of every emitting Light's
  wall-clipped radius — placed Lights AND Token lights, full radius — or the
  whole Scene when `lighting.level ≥ 0.5`. Darkvision disc: radius
  `vision.darkvision` feet → pixels via grid scale; 0 = none. Currently
  visible = union over all visible Tokens; no visible Token ⇒ empty.
- **Rendering — Player Vision ON**:
  - Viewer: unexplored (mask FOGGED) → solid black (unchanged); Explored
    (mask REVEALED) but outside current Vision → semi-opaque black;
    inside current Vision → clear. Style values follow DESIGN.md's fog
    tokens; no new visual language.
  - DM View: existing translucent tint for unexplored; same tint at
    noticeably reduced opacity for Explored-but-unseen; clear inside
    Vision. The existing view-local fog toggle hides all of it; no new
    toggle.
  - Player Vision OFF: byte-for-byte today's rendering on both views.
- **Explored stamping** (ADR-0013): while Player Vision is on, the DM client
  — sole mask author — stamps reveal into the Fog mask wherever current
  Vision covers still-FOGGED cells: continuously (throttled) during token
  drags via the existing ephemeral fog-stroke streaming, and on every vision
  recompute (door open/close, light lit/moved/edited, ambient crossing 0.5,
  darkvision edit, token show/hide). The hide brush keeps working and always
  wins over history. Player Vision off ⇒ zero stamping.
- **Derived, never stored**: currently-visible is computed locally by each
  client (DM View and Viewer both receive full state incl. DM-only objects);
  nothing new persists beyond the mask and the `playerVision` flag.
- **Performance**: reuse the per-source visibility-polygon cache keyed by
  `(id, x, y, seg-fingerprint)`; drag must stay smooth (coalesced sync path
  from the drag-lag work). Vision recompute must not re-solve when only
  light animation phase changes.

Blocked by: 01 — Token Object core.

Done when:

- [x] Sandbox (:4599) walkthrough: torch-lit Token dragged down a walled
      corridor — corridor clears live, rooms behind stay black, the space
      behind the party dims to semi-opaque on the Viewer; opening a Door
      extends sight without touching the token
- [x] Darkvision 60 Token with no light in an unlit scene sees exactly its
      60 ft disc (wall-clipped); Normal-vision Token with no light sees
      nothing; ambient at 50% flips the whole scene visible
- [x] Player Vision off: rendering identical to pre-feature on both views;
      no stamping while a Token wanders
- [x] Hide brush re-hides an Explored area and it stays hidden until Vision
      touches it again; reload preserves Explored (mask PNG round-trip)
- [x] Pure-core vision math covered by `node --test`; DM View smoke-load
      passes before commit
