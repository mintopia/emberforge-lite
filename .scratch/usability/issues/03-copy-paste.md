# Copy/Paste: internal clipboard, paste at the cursor, cross-scene

Type: feature
Status: resolved

User request (2026-07-22): "Copy selected item, paste it where mouse cursor
currently is (if on the canvas)."

## Confirmed design

- **Internal in-memory clipboard** in the DM View — no navigator.clipboard,
  no permissions. Lost on page reload. Works **across scenes**: copy in one
  Scene, switch, paste — the cheap move-between-scenes tool.
- Ctrl+C copies the selection (any Object types, including Walls/Doors/
  Lights and whole Groups). Ctrl+V pastes. No Ctrl+X.
- Paste anchor: the cursor's Scene Space point when over the canvas;
  otherwise the centre of the DM's current visible area. Multi-object
  payloads keep relative layout, anchored by the selection bounding-box
  centre.
- Copies keep all state (visible/shared/hidden, Light On/Off, Door
  Open/Closed) **except lock — pastes always arrive unlocked** (a Group
  pastes unlocked at group level; members keep their own per-item state).
- Pasted Objects land on top of the main stack and become the new selection.
  Fresh ids throughout.
