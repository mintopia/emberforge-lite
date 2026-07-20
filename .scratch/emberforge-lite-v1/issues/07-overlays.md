# 07 — Overlays

**What to build:** The DM adds Overlay images to a Scene and positions, scales, and z-orders them at edit time. During play the DM toggles each Overlay's visibility, which broadcasts to the Viewer immediately. Overlays are never dragged or repositioned live. Placement and visibility persist per Scene. Adopt the look-and-feel from ticket 01 where available.

**Blocked by:** 05.

**Status:** ready-for-agent

- [ ] Add Overlay images; files are copied into the Scene's storage and persist.
- [ ] Position, scale, and z-order each Overlay at edit time; persists per Scene.
- [ ] Toggle an Overlay's visibility during play; the Viewer updates live.
- [ ] Overlays cannot be repositioned during play (edit-time placement only).
