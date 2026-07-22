# 06 — Lighting defaults + object-list group indent + toggle rename

Status: resolved

Three fixes from Jess (2026-07-22), given live while the usability round ships.

## 1. Group row chevron indent

The collapse/expand arrow on a Group row pushes the rest of the row out too
much — the folder row ends up indented more than its child rows. Fix the
object-list layout so the Group (folder) row does not sit deeper than its
contents; the chevron must not shove the row content rightward.

## 2. Rename 'Darkness' → 'Apply Lighting'

The statusbar toggle currently labelled 'Darkness' (the darkness/lighting
preview) is renamed to 'Apply Lighting'. Label/tooltip only where it is DM
chrome; keep the persisted per-scene view-state key working (ADR-0012) —
do not break existing saved state.

## 3. DM default lighting state

- Default state for a scene in DM View: **uniform white lighting** (no
  darkness/lighting computation) **with Fog shown semi-transparent** — the DM
  sees the whole map plus where fog lies.
- When the DM turns on 'Apply Lighting', OR **has a Light selected**, the full
  lighting model is applied (exactly today's darkness preview render).
- When the Light is deselected: if 'Apply Lighting' was not enabled before the
  selection, lighting turns back off (return to uniform white + semi-transparent
  fog). If it was already enabled, it stays on.
- Viewer is unaffected — this is DM View presentation only.
- The light-selected override is transient and never persisted; the
  'Apply Lighting' toggle remains the ADR-0012 persisted bit.

## 4. Work Light becomes a Fog toggle (Jess's revision, supersedes "keep Work Light as-is")

The Work Light toggle is replaced by a **Fog** toggle: it just turns the DM's
fog display on and off. Combined with 'Apply Lighting' this covers all
scenarios:

- Apply Lighting **off** + Fog **on** (the new scene default): uniform white
  light, fog shown semi-transparent.
- Apply Lighting **off** + Fog **off**: uniform white, no fog — the old Work
  Light look.
- Apply Lighting **on**: full lighting model; Fog toggle still controls whether
  the DM sees the fog layer.
- Both toggles stay DM-only and per-scene persisted (ADR-0012); keep existing
  saved view-state loading working (migrate/rename the worklight bit sensibly).
