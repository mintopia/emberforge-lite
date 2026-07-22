# 01 — Token Object core: schema, chip chrome, embedded light

Type: task
Status: resolved

The foundation slice: a Token placed with the new tool shows as a labelled
circular chip in the DM View, never on the Viewer — but its torch lights both
views. No vision code in this ticket (schema carries the field, nothing reads
it yet).

- New Object type `token`: `{ id, type:'token', visible, locked, name,
  x, y, label, color, light, vision:{ darkvision } }` in Scene Space.
  **No `shared` field** — normalizer strips one if sent (like Wall/Door), and
  no Shared/DM-only control renders for a Token anywhere.
- Pure core module `public/token.js` (Seam-A, DOM-free): `normalizeToken`
  (clamp junk field-by-field; `label` → max 2 chars, default `"P"`; `color`
  → hex, distinct default from the Light marker colour; `vision.darkvision`
  → non-negative feet, default 0), plus vision presets data
  (Normal 0 / Darkvision 60 / Darkvision 120 / Devil's Sight 120) for
  ticket 02's UI.
- **Embedded light**: `light: null` means **None** (the default). Otherwise
  the exact Light field slice — `{ color, intensity, radius, falloff, lit,
  flicker, animation, speed }` — normalized by reusing `normalizeLight`'s
  field logic, never a diverging copy. Inspector offers **None + the existing
  Light presets** (Candle/Torch/Lamp/Lantern/Campfire/Moonbeam) and the same
  controls a Light gets, plus On/Off.
- **Token light illuminates BOTH views**: `partitionForLighting` /
  `lightEmits` must pick up an emitting Token exactly like a *Shared* Light
  (wall/door clipping, caching by `(id, x, y, seg-fingerprint)`, deterministic
  `lightPhase(id)` animation) even though the Token itself has no `shared`.
  Off (`lit:false`) or `light:null` or Hidden ⇒ emits nothing anywhere.
- **Chip (DM View only)**: circular, sized to one grid cell, fill = `color`,
  centered `label` text. Hidden Token keeps a faded ghost chip whatever tool
  is active (Light/Door precedent). The Viewer DOM/canvas contains no trace
  of the chip under any circumstances.
- **Tool + interaction**: new Token tool in the tool rail; click places at
  the cursor (snap mode honoured — grid centre). Select/drag/delete like a
  Light marker (register with the select dispatcher; measure rects after
  render()). Locked: not draggable, but clicking the chip still reaches its
  On/Off control. Buttons blur on pointer clicks (`detail > 0`).
- **Inspector**: label field is a transient editor — opens on mousedown,
  commits at explicit points (pointerdown-capture outside, Esc, tool/scene
  switch), never on blur. Colour uses the existing swatch machinery.
  Vision preset picker may land here or in 02 — schema must carry it now.
- Store reducer accepts tokens through the existing `object/*` messages —
  no new message types. Groups: restrictive-side overrides apply as to any
  Object.
- Object list row: name/rename, Visible, Lock, delete, drag-reorder; no
  Shared affordance.

Blocked by: None — can start immediately.

Done when:

- [x] `object/add` with a token payload renders the chip + list row in the
      DM View; the Viewer shows no chip but IS illuminated by the Token's
      torch (preset Torch, walls clip it) — verified in the sandbox on :4599
- [x] Default Token has `light: null` (None) and emits nothing; presets fill
      the slice; On/Off works from the chip even when Locked
- [x] Hidden Token: ghost chip in DM View, zero light on both views
- [x] A token payload carrying `shared` comes out of the normalizer without
      it; junk label/color/vision clamped; `node --test` coverage green
- [x] DM View smoke-load passes (app.js module-load check) before commit
