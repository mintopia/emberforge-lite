# 01 — Light core + store: schema, messages, migration

Type: task
Status: resolved

## Answer

`public/light.js` (normalize gates, feet→px radius, `lightEmits`,
`lightGradientStops`); `type:'light'` in the objects.js registry; `litBy` on
Text/Drawing gates; store: `scene.lighting` on create + lazy migration in
`migrateSceneObjects`, `scene/set-lighting`, light add/update branches.
317 tests green; lights born Lit+Shared verified round-trip.

The DOM-free foundation. No pixels, no UI.

- `public/light.js` (Seam-A core): `normalizeLight`, `defaultLight`,
  `normalizeLighting` (Ambient Light `{ level, color }`), `DEFAULT_LIGHTING`
  (level 1, `#ffffff`), radius feet→Scene-Space px via the Grid scale
  (`feetToPixels(grid, feet)`), and the illumination gradient stops for a
  light (`lightGradientStops(light)` — falloff softness → inner plateau +
  fade). Light fields: `x, y` (Scene Space), `color` (#rrggbb), `intensity`
  0–1, `radius` ft > 0, `falloff` 0–1, `lit` bool, `flicker` bool,
  `animation` none|pulse|ripple|wave|colour-wave, `speed` 0–1.
- `server/store.js`: `scene.lighting` (default on create + lazy-migrate on
  load), `scene/set-lighting` message; `object/add` + `object/update` accept
  `type:'light'` (no background requirement? — lights need Scene Space, so
  same background gate as other objects); `litBy` accepted on text/drawing
  updates (default false).
- Defaults: new Light born `lit:true, shared:true, visible:true`, white,
  intensity 1, radius 20 ft, falloff 0.5, flicker off, animation none,
  speed 0.5.
- Tests: `test/light.test.js` + store cases in `test/store.test.js`
  (set-lighting, add/update light, litBy, migration of a lighting-less scene).

Done when `node --test` is green and a light round-trips through the store.
