# 02 — Lighting layer rendering on DM stage and Viewer

Type: task
Status: resolved

## Answer

`light-canvas.js` paints the illumination buffer (ambient fill + additive
radial gradients, 512-max reduced res); the stage multiplies it via CSS
`mix-blend-mode` inside an isolated group. `partitionForLighting` (pure,
shared) splits the stack lit / unlit / above-fog; both windows render
[lit…, light, unlit…, fog, aboveFog…]. `lightingIdle` skips the buffer at
full-white ambient — verified: idle scenes have no light canvas/image in
either window. Screenshots: blue-night + orange torch confirmed on DM
(floored) and Viewer (honest black), no console errors. 321 tests green.
Blocked by: 01

The illumination compositor — static (no animation yet).

- `public/light-canvas.js` (glue, `fog-canvas.js` pattern): paint the
  illumination buffer for a scene — fill with ambient (level × colour),
  additively draw each contributing light's radial gradient
  (`globalCompositeOperation:'lighter'`), then the buffer is composited over
  map content with CSS `mix-blend-mode: multiply`. Two styles like fog:
  `LIGHT_VIEWER_STYLE` (true ambient) vs `LIGHT_DM_STYLE` (ambient floored so
  the map stays readable), plus a full-strength override for the preview
  toggle (state plumbed here, control lands in ticket 03).
- Contributing lights: `visible && lit`, and on the Viewer `shared` too.
- Exemption matrix in both DOMs: the lighting canvas sits **above**
  background + overlays and any Text/Drawing with `litBy:true`, **below**
  Text/Drawings without it, Measurements, fog, pings, camera chrome.
  DOM/SVG layering, not per-pixel work: split the stack render around the
  lighting canvas slot.
- Viewer (`viewer.html` SVG): same buffer as a data-URL image or an
  overlaid `<canvas>` — pick whichever slots into the existing SVG stack
  cleanly (fog precedent).
- Reduced-resolution buffer like fog (ADR-0003) — gradients don't need
  native-res pixels; scale up with CSS.

Done when: blue moonlit scene + red torch reads red-on-blue on the Viewer,
DM View stays workable at level 0, measurements/text stay full-signal, and a
scene at level 1 + white is pixel-identical to today.
