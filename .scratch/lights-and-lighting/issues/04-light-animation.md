# 04 — Flicker + animations on a local clock

Type: task
Status: open
Blocked by: 03

Movement, last — the compositor gains a clock.

- `light.js` grows pure per-frame evaluators: `lightAtTime(light, t)` →
  effective intensity/radius/colour for flicker (seeded per-light random
  jitter — smooth noise, not strobe) and animation (pulse = breathing
  intensity/radius; ripple = radial brightness rings; wave = directional
  sweep; colour-wave = hue cycle around base colour). `speed` 0–1 scales the
  clock for both. Deterministic given (light, t) — unit-testable.
- rAF loop in DM View + Viewer repaints the lighting buffer only when any
  contributing light animates (idle scenes must not burn a rAF loop).
  Clocks are local per window, never synced.
- `prefers-reduced-motion`: skip the clock, render static at base values —
  both windows.
- Perf guard: buffer is reduced-resolution; verify a scene with ~10 animated
  lights holds 60fps on the DM laptop profile before calling it done.

Done when a flickering torch reads as fire on the TV, `node --test` covers
the evaluators, and a static scene costs zero per-frame work.
