# Locked Lights and Doors stay clickable on the canvas

Type: feature
Status: resolved

User request (2026-07-22): "Locked doors and lights should allow the symbol
to be selected. Still can't move, but can click on the symbol for easy access
in inspector to the controls to turn on/off."

## Confirmed design

- Clicking a locked Light or Door marker on the canvas selects it (inspector
  opens with On/Off / Open/Closed at hand); drag/resize stays refused.
- **Only Lights and Doors** — every other locked type stays click-transparent
  (a big locked scenery Overlay must keep letting clicks pass through).
- Extends the existing ruling "locking pins geometry, not the hinge" (a
  locked Door already toggles via its chip) to selection itself. Double-press
  toggle on a locked marker keeps working.
- CONTEXT.md's Locked bullet already amended for this.
