# Per-scene DM View state remembered in localStorage

Type: feature
Status: resolved
Needs: 01, 04, 05

User request (2026-07-22): "Remember the state per-scene of worklight, snap
to grid, grid settings, etc." Decision in **ADR-0012**.

## Confirmed design

- Remembered per scene, keyed by scene id in localStorage: worklight,
  darkness preview, wall-lines toggle, Snap to Grid toggle + snap-size
  fraction, DM editor pan/zoom, Group collapse state, object-list type
  filter. (Grid settings are already per-scene in the scene doc — unchanged.)
- Client-side only: no server writes, no sync, nothing enters the scene
  document; the Viewer stays ignorant of all of it.
- Restore on `openForEditing`; write-through on change (cheap, coalesced).
- Prune keys for unknown scene ids on library load.
- Defaults when no key exists: today's boot values (snap off, worklight off,
  filter clear, …).
