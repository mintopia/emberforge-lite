# Hidden Lights and Doors ghost in every tool

Type: feature
Status: resolved

User request (2026-07-22): "Hidden doors and lights should just show an
opaque version of their symbol (light, door)." Confirmed reading: "opaque" =
the faded/translucent ghost idiom.

## Confirmed design

- A hidden Light or Door always shows its faded ghost marker in the DM View,
  regardless of the active tool (today they ghost only under Select or their
  own tool and vanish elsewhere).
- Hidden Door ghosts still obey the Walls statusbar toggle (off hides all
  wall/door chrome).
- Hidden Walls stay unrendered — no change (ruling stands from ticket 01 of
  walls-and-doors).
- DM View only; hidden means hidden on the Viewer, always.
