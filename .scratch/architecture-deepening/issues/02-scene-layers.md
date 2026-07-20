# 02 — Grill: one `sceneLayers` module, DM + Viewer as thin adapters

**Type:** grilling
**Status:** CLOSED — declined/deferred (2026-07-20). Reason in `map.md`: renderers differ by
primitive/coordinate/crop, not audience rules; ~two clean shared render rules; no forcing
consumer. Revisit on a DM-only-content-leak bug or a third audience.
**Strength:** Strong (as rated) — grilling found the true shared surface far thinner.

**Files:** `public/app.js` (`renderStage` + the `*Layer` builders) · `public/viewer.html` (inline `render`).

## The candidate

DESIGN.md's "the stage is a stack of layers" (map → overlays → grid → fog → measure →
ping → camera frame) is implemented twice, from the same cores, once per client. A new
layer means editing two files in the right order, and the DM/Viewer rules already differ
by hand per layer:

- overlays — DM shows hidden ones faded while editing; Viewer omits hidden entirely.
- grid — DM always shows (muted if DM-only); Viewer shows only if `showOnViewer`.
- fog — DM translucent tint; Viewer solid black.
- measure — DM shows all; Viewer shows shared only.
- camera frame — DM only; Viewer has none (it *is* the crop, via `viewBox`).

Deepen into one `sceneLayers(scene, ephemeral, audience)` module that builds the ordered
stack, taking an `audience` flag for the DM-vs-Viewer differences. Two adapters justify
the seam: DM and Viewer.

## Grilling decision tree

- **Output type.** Does the module return an SVG/HTML string, or a layer descriptor
  list the adapters render? The DM uses `%`-positioned HTML + per-layer SVG at Scene-Space
  `viewBox`; the Viewer uses one SVG at the Camera `viewBox`. Can one module serve both,
  or does the crop difference (per-layer full-scene vs. one cropped SVG) break the seam?
- **`audience` vs. two adapters.** Is `audience: 'dm' | 'viewer'` the right knob, or do
  the differences (DM edit-surface layers, faded-hidden overlays, muted DM-only grid)
  leak enough that adapters should own their extras and the module only own *order + shared
  rules*?
- **Ephemeral state stays out.** Measurements, pings, and the live fog mask live in the
  client (see ticket 03). The module takes them as inputs — confirm it never owns them.
- **Interaction layers.** The DM's `overlayEditLayer` and camera frame are edit chrome,
  not player-visible. Do they belong in `sceneLayers` at all, or stay DM-adapter-only?
- **Naming.** Add `Layer stack` (and/or `Audience`) to `CONTEXT.md`? DESIGN.md names the
  concept; the code has no module for it.
- **What tests become possible.** Snapshot the layer output for a given scene + audience
  headlessly — currently untested in both clients. Worth it?
- **YAGNI / ordering.** Grill after 01: with gestures behind a seam, the layer stack is
  the other half of the untested client. Does 02 depend on 01, or are they independent?

## Definition of done for this grilling

A decision in `map.md`: proceed (interface + whether it's one module or module+adapters)
or decline (load-bearing reason → offer an ADR). If proceed, update `CONTEXT.md` with any
new term and spin out a task ticket.
