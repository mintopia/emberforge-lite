# 02 — Walls block light in both views

Type: task
Status: ready-for-agent

The payoff slice: a Light inside a walled room stops at the walls. Place a
torch, surround it with an injected rectangle Wall, and the glow is clipped
to the room on the DM View *and* the Viewer — light spills only through gaps.

- Per-Light visibility polygon: from the Light's position, cast against every
  blocking segment (visible Walls; visible Closed Doors join in ticket 05),
  and clip that Light's radial gradient to the polygon inside the existing
  reduced-resolution illumination buffer. Hard shadow edges.
- Pure geometry core (Seam-A, DOM-free) with `node --test` coverage: rays to
  segment endpoints ± epsilon, nearest-intersection, polygon assembly.
- **Ambient Light is never occluded** — a sealed room under blue moonlight
  stays blue (ADR-0010). The DM darkness floor and the exemption matrix of
  ADR-0009 are untouched.
- Both views clip identically: walls have no Shared axis, so the occluder set
  is simply every visible Wall. Hidden Walls block nothing.
- Recompute only when lights or blocking geometry change; light animations
  must not re-run the visibility solve per frame.
- A scene with no Walls renders pixel-identical to today (upgrade guarantee).

Blocked by: 01 — Wall Object core.

Done when:

- [ ] Torch inside an injected closed-rectangle Wall: glow clipped to the room
      in the DM View and (via the sandbox Viewer) the Viewer; a gap in the
      wall leaks a light wedge through it
- [ ] Ambient level/colour unaffected inside the sealed room
- [ ] Hiding the Wall restores the full glow without a reload
- [ ] Visibility-polygon core unit-tested; wall-free scenes byte-identical
      lighting output; light animation still smooth with walls present
