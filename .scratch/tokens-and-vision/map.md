# Tokens & Vision — party markers with light, 5E vision, and three-state fog

**Token** Objects that stand where the party stands, emit light, and (when a
Scene opts in) drive automatic fog reveal from what the party can see. Grilled
with the user (`/grill-with-docs`, 2026-07-22); this map is the confirmed
design and phasing. Decisions live in **ADR-0013**; vocabulary in `CONTEXT.md`
(Token, Vision, Player Vision, Explored, amended Object and Fog entries).

## The model (confirmed with user)

- **Token = Object**: `{ id, type:'token', visible, locked, name, x, y,
  label, color, light, vision:{ darkvision } }`. Full stack member (z-ordered,
  listed, groupable). **No `shared` field** — like Wall/Door, the normalizer
  strips one; players never see the chip.
- **Chip**: DM View only — circular, grid-cell-sized, configurable colour and
  1–2 character label (default `"P"`). Placed with a new Token tool; drags
  with the existing snap mode (grid centre). Vision and light emanate from
  the chip centre.
- **Hidden** stops everything (no light, no Vision, ghost chip like a hidden
  Light). **Locked** pins position; marker controls stay clickable (light
  On/Off), per the Light/Door "lock pins geometry, not state" rule.
- **Embedded light**: same field slice, presets, and On/Off as a Light
  Object, default **None**. Illuminates **both** views (chip is DM-only, the
  light is not) and is wall/door-blocked like any placed Light.
- **Vision**: `darkvision` in feet is the only stored field (0 = none).
  Presets: Normal 0 / Darkvision 60 / Darkvision 120 / Devil's Sight 120 (no
  distinct flag — ADR-0013). A Token sees a point iff it has line of sight
  (Walls + closed Doors block, reuse `visibilityPolygon`) AND (the point is
  lit OR within darkvision distance). Sight into lit areas is unlimited.
- **"Lit" is geometric** (ADR-0013): inside any emitting Light's wall-clipped
  radius (placed or another Token's, full radius incl. falloff rim), or
  everywhere when **Ambient Light Level ≥ 50%** (fixed threshold, hinted in
  the Lighting tab). Never photometric sampling.
- **Player Vision**: per-Scene toggle, **default off**, lives in the Lighting
  tab. Off = today's behaviour exactly (Tokens still shine, nothing gates,
  nothing stamps). On = three-state fog:
  - unexplored → solid black on Viewer (existing),
  - **Explored** but outside every visible Token's current Vision →
    **semi-opaque** fog on Viewer, reduced-strength tint in DM View,
  - currently visible → clear.
  No visible Token ⇒ nothing is currently visible.
- **Explored = the painted Fog mask** (ADR-0013): vision stamps reveal into
  the same persistent mask the DM paints, the moment Vision reaches an area
  (drag — continuous/throttled, door opening, light change, ambient crossing
  50%, darkvision edit). DM client is the sole mask author (ADR-0006); the
  hide brush always wins over history. Currently-visible is derived live on
  each client from synced state, never stored.

## Phasing

1. **01 — Token Object, embedded light, chrome.** Independently useful:
   a draggable party chip whose torch lights both views. No vision code.
2. **02 — Vision, Player Vision, three-state fog.** The geometry, the scene
   setting, the stamping, and both views' rendering.
