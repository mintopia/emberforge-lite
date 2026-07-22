# Light On/Off becomes a header chip, Door-style

Type: feature
Status: resolved

User request (2026-07-22): "Move light on/off to a button top right like the
other interaction types." Confirmed reading: the Door Open/Close idiom — an
action chip top-right of the selection panel.

## Confirmed design

- The Light's On/Off becomes an action chip at the top right of its selection
  panel, same position and idiom as the Door's Open/Close chip. The buried
  `objectSwitch('lit', …)` row goes away.
- Double-press on the Light marker toggles On/Off, for full Door parity (the
  hand-rolled double-press idiom — native dblclick dies to mid-double
  re-renders).
- Works on locked Lights too (ticket 10; locking pins geometry, not state).
