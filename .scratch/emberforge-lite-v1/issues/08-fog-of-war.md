# 08 — Fog of war

**What to build:** A Scene starts fully covered by Fog. The DM paints it away with a reveal brush and paints it back with a hide brush, at adjustable brush sizes and with a short soft falloff at the edges. The DM sees hidden areas as a translucent tint (so they can prep through it); the Viewer renders hidden areas as solid black. Live reveals on the Presented Scene appear on the Viewer immediately. The Fog mask persists per Scene as a reduced-resolution PNG (ADR-0003) and restores on restart. Brush stamping into the mask buffer lives in the pure domain core (Seam A). Fog is manual-only for v1 (ADR-0004). Adopt the look-and-feel from ticket 01 where available.

**Blocked by:** 05.

**Status:** ready-for-agent

- [ ] A new Scene is fully fogged.
- [ ] Reveal and hide brushes with adjustable size and soft-falloff edges.
- [ ] The DM sees hidden areas as a translucent tint; the Viewer sees solid black.
- [ ] Live reveals on the Presented Scene broadcast to the Viewer; the mask persists and restores across restart.
- [ ] Seam A tests cover reveal-then-hide round-trips and edge falloff on the mask buffer.
