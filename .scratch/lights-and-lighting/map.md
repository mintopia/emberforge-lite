# Lights & Lighting — Ambient Light + placed Light Objects

Scene-wide **Ambient Light** (Light Level + Colour) in Scene settings, plus a
**Light** Object placed from a new toolbar tool. Grilled with the user
(`/grill-with-docs`, 2026-07-21); this map is the confirmed design and phasing.
Decisions live in **ADR-0009**; vocabulary in `CONTEXT.md` (Ambient Light,
Light). Occlusion (walls/doors) is explicitly future scope.

## The model (confirmed with user)

- **Light = fifth Object type**: `{ id, type:'light', visible, shared, locked,
  lit, x, y, color, intensity, radius, falloff, flicker, animation, speed }`.
  Stack z-slot **inert for rendering**. Born **Lit + Shared** (deviation from
  the shared:false default — a light is stagecraft aimed at players).
- **Lit/Doused** ≠ Visible: Doused keeps the DM marker, emits nothing. Hidden
  removes marker + glow everywhere. DM-only light illuminates DM View only.
- **Ambient Light** per Scene: `lighting: { level 0–1, color }`. Illumination
  at a point = ambient + all lit Lights reaching it, per-channel sum,
  **clamped at 1**, then **multiplied** over the map. Never brightens past
  native pixels; red light paints red where there's channel headroom.
- **Radius in feet** via Grid scale (default 20 ft). **Falloff** = softness %
  (0 hard edge → 1 fade-from-centre, default 0.5). Intensity 0–1 (default 1).
- **Exemption matrix**: darkens background + Overlays only. Text/Drawings
  exempt by default, per-instance `litBy` opt-in ("Affected by lighting").
  Measurements + Pings never darkened. Fog above lighting, final authority.
- **Views**: Viewer full strength (0% = pitch black). DM View floors the
  darkness (map stays workable) + view-local full-strength preview toggle on
  the Scene tab. Light markers **always visible in DM View**, never on Viewer;
  marker states: normal / doused / DM-only violet.
- **Animation**: `flicker` (independent toggle) + `animation` one of
  none|pulse|ripple|wave|colour-wave + one `speed` knob. Local client clocks,
  never synced per frame; reduced-motion ⇒ static at base intensity.
- **UI**: Light tool, key **L**, own group before Ping. Tool panel = view-local
  defaults for the next Light. Click places; Select/row picks; drag marker to
  move, drag radius ring to resize. New/existing scenes read Level 100% +
  white ⇒ visually unchanged on upgrade.

## Tickets (sequential — each depends on the prior)

1. `01-light-core-and-store` — pure `light.js` core (normalize, defaults,
   feet→px, illumination helpers); store: `scene.lighting` +
   `scene/set-lighting`, `type:'light'` add/update, `litBy` on text/drawing;
   migration defaults; `node --test` coverage. Foundation, no UI.
2. `02-lighting-render` — the lighting layer canvas (multiply) on DM stage and
   Viewer; DM floor vs full-strength styles; exemption matrix in both DOMs.
3. `03-light-tool-and-ui` — toolbar tool, tool panel, click-place, DM markers,
   selection ring + radius resize, Light config panel, Scene-tab Ambient
   controls + preview toggle, "Affected by lighting" on Text/Drawing config.
4. `04-light-animation` — flicker + pulse/ripple/wave/colour-wave + speed on a
   rAF clock in both views; reduced-motion fallback.

## Notes

- Seam-A (ADR-0005): `light.js` stays DOM-free next to `overlays.js` etc.;
  canvas glue follows the `fog-canvas.js` pattern.
- Jess uses the live app while this ships: throwaway test objects only,
  restart the server after `server/*` or shared-core edits.
- Commit straight to `main`, one ticket per commit, tests green each ticket.

## Decisions-so-far

- 01 resolved: light core + store landed (`public/light.js`, registry, `scene/set-lighting`,
  lazy `lighting` migration in `migrateSceneObjects` — pre-lighting saves read as level 1 white).
  Gradient contract: `lightGradientStops` → plateau to (1−falloff)·radius, linear fade to rim.
- 02 resolved: compositor landed. Both windows paint [lit…, lighting, unlit…, fog, aboveFog…]
  with `partitionForLighting` (shared core); lighting multiplies inside an isolated group;
  `lightingIdle` skips everything at full-white ambient (upgrade guarantee verified).
  One accepted nuance beyond the ADR text: Objects above the Fog layer escape darkening
  (fog sits above lighting, so the lighting canvas cannot reach them without double-multiply).
- 03 resolved: full DM-facing UI (tool, markers, ring-resize, panels, Ambient block,
  litBy switches). Markers are `<button>`s so the select dispatcher's own-gesture guard
  skips them; `[data-light-grip]` added to that guard. Marker drags re-find the canvas
  after the select render (detached-rect NaN trap).
- 04 resolved: animation shipped — pure `lightAtTime` evaluators (deterministic per
  (light, t), per-id phase decorrelation), DM rAF loop + Viewer 24fps href loop, both
  self-terminating when static and gated on prefers-reduced-motion. Feature complete.
- 05 resolved (user feedback): LIGHT_PRESETS chips (Candle/Torch/Lamp/Lantern/Campfire/
  Moonbeam), colour-wave laps the full hue wheel, darkness preview is the ☾ statusbar
  toggle (hidden when lighting is idle), Ambient Light lives in its own Lighting tab.
