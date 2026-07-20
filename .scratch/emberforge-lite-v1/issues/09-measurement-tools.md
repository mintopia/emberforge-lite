# 09 — Measurement tools

**What to build:** The DM draws ruler, cone, circle, and square Measurements, each sized in feet via the Grid scale (a 30 ft cone is really 30 ft on this map). As each is drawn the DM chooses DM-only or shared; shared Measurements render on the Viewer live, DM-only ones never leave the DM View. All Measurements are ephemeral — never persisted, dismissable, and cleared on scene change. Shape geometry and size-in-feet live in the pure domain core (Seam A). Adopt the look-and-feel from ticket 01 where available.

**Blocked by:** 06.

**Status:** done

- [x] Ruler, cone, circle, and square tools, each showing its size in feet using the Grid scale.
- [x] Per-instance DM-only vs shared chosen as drawn; DM-only never reaches the Viewer.
- [x] Shared Measurements render on the Viewer live.
- [x] Measurements are ephemeral, dismissable, and cleared on scene change.
- [x] Seam A tests cover each shape's size-in-feet computation.
