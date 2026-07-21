# 05 — Polish: presets, full-wheel colour-wave, statusbar preview, Lighting tab

Type: task
Status: resolved

User feedback after v1 shipped (2026-07-21):

- Preset light options for one-press rigs.
- Colour Wave should lap the whole hue wheel, not wobble ±60°.
- The darkness preview is a view mode → statusbar toggle, not a setting.
- Ambient Light moves out of the Scene tab into its own Lighting tab.

## Answer

`LIGHT_PRESETS` in light.js (Candle, Torch, Lamp, Lantern, Campfire,
Moonbeam — complete emission slices, rulebook radii) rendered as chips atop
the Light tool/selection panels; a chip lights up while the knobs match it
exactly. Colour-wave now cycles 360° (~9 s lap at half speed; achromatic
still holds). The ☾ Darkness toggle joined Grid in the status bar (hidden on
fully-lit scenes, view-local, never persisted). Config gained a third
Lighting tab holding the Ambient Light block. 329 tests green; verified live
against Jess's own on-air Phandalin night rig without mutating it.
