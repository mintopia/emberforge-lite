# 06 — Grid + scale

**What to build:** The DM configures a Scene's Grid — square or hex, with cell size, offset, and (for hex) orientation — and the feet-per-cell scale (default 5 ft). The Grid renders on both the DM View and the Viewer through the Camera transform. A per-Scene toggle hides the Grid from the Viewer while it stays visible on the DM View for alignment. Grid geometry and px↔feet conversion live in the pure domain core (Seam A). Adopt the look-and-feel from ticket 01 where available.

**Blocked by:** 05.

**Status:** ready-for-agent

- [ ] Choose square or hex; set cell size, offset, and hex orientation; persists per Scene.
- [ ] Set feet-per-cell (default 5).
- [ ] Grid renders on the DM View and the Viewer; a per-Scene toggle hides it on the Viewer only while keeping it on the DM View.
- [ ] Seam A tests cover square and hex px↔feet conversions.
