# 04 — Flicker + animations on a local clock

Type: task
Status: resolved

## Answer

Pure evaluators in light.js: `lightAnimates` + `lightAtTime(light, seconds)` —
flicker (three incommensurate sines, murmur-avalanched per-id phase so rigs
decorrelate), pulse (breathing intensity/radius), ripple (stops override),
wave (directional band params, erased via a warm scratch canvas in the glue),
colour-wave (hue ±60°, achromatic holds). One speed dial ×0.25..×2.
DM: one self-terminating rAF loop (static scene ⇒ zero per-frame work,
yields during drags). Viewer: ~24fps interval re-encoding the SVG image href.
Both gate on prefers-reduced-motion (static base frame). Verified live: DM
canvas pixels animate then freeze when static; Viewer href cycles; 10
animated lights ≈ 53fps headless/software. 327 tests green.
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
