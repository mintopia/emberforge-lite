# Darkvision renders as grey light in the illumination buffer, with a Viewer-only saturation drain

Date: 2026-07-22

## Status

Accepted

## Context

Vision (ADR-0013) counts ground inside a Token's darkvision disc as currently
visible, so the three-state fog clears it — but the lighting layer (ADR-0009)
kept multiplying it toward black, because nothing emitted there. In a dark
Scene the party's own surroundings rendered as a pitch-black hole inside their
otherwise-dimmed Explored memory: darkvision read as "not working" even though
the fog solve was right. The user ruling (2026-07-22): darkvision should work
like light, but greyscale — and actual light wins in brightness and colour.

## Decision

Darkvision ground is made visible by the same pipeline that makes lit ground
visible, in two halves:

- **Brightness — shared by both windows.** Each visible Token's wall-clipped
  darkvision disc (vision.js `darkvisionRegions`, derived from the same
  visionContext the fog solve uses, so the two can never disagree) is painted
  into the illumination buffer as a neutral grey radial glow (plateau 0.62,
  short rim fade), additively like any Light. Grey never tints; where a real
  Light overlaps, its glow sums on top and the clamp resolves — light wins.
  The DM View gets the same grey (Player Vision on), so prep shows what
  players can see.
- **Colour — Viewer only.** A saturation layer (`paintDarkvisionDesat`,
  composited with `mix-blend-mode:saturation`) drains colour where darkvision
  alone reaches: grey has zero saturation, so the map beneath keeps luminosity
  and loses hue. Every emitting Light erases the drain by its own gradient,
  and the Ambient Level erases it linearly up to the lit threshold (50%), so
  colour returns exactly where colour vision does. The DM View skips the
  drain: the DM's map stays in colour for prep legibility, matching the
  DM-tint fog split (ADR-0003).

Both halves are empty when the Scene is fully lit for vision (ambient at or
over the threshold) and when Player Vision is off — darkvision is a Vision
feature and renders only where Vision governs the screen.

## Alternatives considered

- **Desaturating in the shared buffer** — impossible: the buffer multiplies,
  and multiplication can darken or tint but never remove saturation.
- **Counting darkvision ground as "lit" in the vision core** — rejected;
  it would let *other* Tokens see into one Token's darkvision, breaking the
  geometric "lit" definition (ADR-0013).
- **A per-frame animated drain** — rejected; the drain uses each Light's base
  gradient, not the flicker frame, keeping the animation loop's per-frame
  cost in the one existing buffer.

## Consequences

Darkvision ground reads as bright-enough greyscale on the Viewer, in-colour
grey-lit ground in the DM View, and torch pools stay warm and coloured inside
it. The saturation image re-encodes only on state renders (not animation
frames), so a flickering torch's colour-restore edge holds still while its
glow flickers — imperceptible in practice since the drain's erase uses the
same envelope the glow averages around.
