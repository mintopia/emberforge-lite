# 05 — Camera framing

**What to build:** The DM frames a Camera rectangle over the whole-scene DM View, and the Viewer renders exactly that region scaled to fill the screen. Pan moves the Camera, resize zooms it; it stays locked to the Viewer's 16:9 aspect ratio and is clamped within Scene Space so players never see distortion, letterboxing, or off-map space. The Camera position is saved per Scene and restored on present; live changes on the Presented Scene update the Viewer. This ticket builds the Viewer scene→screen transform that all later visual features render through. Camera math lives in the pure domain core (Seam A). Adopt the look-and-feel from ticket 01 where available.

**Blocked by:** 04.

**Status:** ready-for-agent

- [ ] The DM can move and resize the Camera on the DM View; it stays 16:9 and clamps within Scene Space.
- [ ] The Viewer shows exactly the framed region scaled to fill, with no distortion or letterboxing.
- [ ] Camera position persists per Scene and restores when the Scene is presented.
- [ ] Live Camera changes on the Presented Scene update the Viewer.
- [ ] Seam A tests cover 16:9 clamping on pan and resize and the scene→viewer transform.
