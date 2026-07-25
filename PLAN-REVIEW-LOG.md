# Plan Review Log: Tiled backgrounds
Act 1 (grill-with-docs) complete — plan locked, CONTEXT.md updated (Tile, Tile Pyramid, Pyramid Level), ADR-0017 written (amends ADR-0015 and ADR-0016). MAX_ROUNDS=5.

## Round 1 — Codex
VERDICT: REVISE. ~25 findings. Verified against code the four highest-stakes structural claims — all real:
- store.js:413 set-background reducer reconstructs {file,w,h,mime} and DROPS a `tiles` field (blocker).
- /assets + persistence.resolve() is 3-segment only; tile paths (tiles/<baseId>/<level>/<col>_<row>.webp) won't resolve — 'serving unchanged' was false.
- IMAGE_EXT accepts gif AND webp → animated-input edge is real.
- transfer.js collectAssetRefs/export serialize the library subtree verbatim → would ship a `tiles` descriptor pointing at omitted files.

Full critique (verbatim):
> **Findings**
> 
> - `PLAN.md` step 5 renders every tile at `x=col*size`, `width=size`; that ignores the 1px overlap and will either hide the overlapped source pixels or stretch/squash them with `preserveAspectRatio="none"`, producing seams or drift. Fix: define each tile’s source crop rect and render rect explicitly, e.g. `x=cropX/levelScale`, `width=cropW/levelScale`, with overlap included in rendered overlap, not squeezed into the logical tile.
> - Edge tiles are assumed to be `512x512`; right/bottom edge tiles on non-multiple dimensions will be stretched to full size and misalign Scene Space. Fix: store or compute per-tile `cropW/cropH` and render edge tiles at their actual Scene-Space size.
> - Pyramid-level dimensions are underspecified for odd image sizes; repeated `half` without a rounding rule can make client tile math disagree with sharp output. Fix: mandate `levelW=Math.ceil(nativeW/2^level)`, `levelH=Math.ceil(nativeH/2^level)` and use the same formula in generator, descriptor, tests, and renderer.
> - Level selection phrase “resolution ≥ on-screen pixel density” is ambiguous and easy to invert. Fix: define `screenPxPerScenePx = displayedCssPxPerScenePx * devicePixelRatio` and choose the coarsest level with `levelScale >= screenPxPerScenePx`, clamped to native.
> - Viewer level selection ignores camera rotation in the plan; for 90/270 the effective displayed width/height are transposed by `.viewer-layer.rot-*`, so density can be wrong. Fix: compute density from the actual rendered `.viewer-layer` bounding box after rotation, not just Camera rect versus `window.innerWidth/Height`.
> - DM View level selection cannot rely on `applyView` zoom alone because the unzoomed canvas is aspect-fit inside `.stage-scene`; zoom 1 means different screen densities for different stage sizes. Fix: derive density from `getBoundingClientRect()` of `[data-canvas]` plus `view.zoom` and `background.w/h`.
> - The gap-filler “always paint the lowest Level underneath” can decode a whole lowest-level image if the top level is one giant `<=512` tile and still be blurry/incorrect when detail tiles are pending at high zoom. Fix: cull the gap-filler too, and consider using the selected level’s parent rather than always the single-tile root.
> - “Presenting a never-tiled Scene ensures Tiles first” contradicts “ensure-tiles endpoint called by DM View when opened for editing” and “prep-time only, never on live present”; a Viewer can receive a legacy Presented Scene from saved state before any DM edit-open. Fix: add a server-side present gate that refuses or prepares before broadcasting, or run migration at startup/import for any currently Presented Scene.
> - The ensure-tiles endpoint has a race with background replacement: it can generate tiles from an old original, then write a descriptor onto a Scene whose background has changed. Fix: pass and verify `background.file` or a background revision/base id in the request and apply only if it still matches.
> - Upload generation order is unsafe if it writes original, generates tiles, then `store.apply` fails; the plan only mentions retiring previous assets, not cleaning the newly-created tile dir. Fix: treat upload as a staged transaction and delete both new original and new `tiles/<baseId>/` on any later failure.
> - Import “generation runs in-transaction” is misleading with the current architecture: assets are written before reducer commit, and `library.json` autosave is debounced after `commit`, so generation failure handling must cover temp folders, replace-target folder removal, and save failure separately. Fix: implement import into a temp campaign dir, generate there, apply+flush, then atomically promote/retire dirs.
> - Export currently serializes the campaign subtree verbatim; if `background.tiles` remains in `campaign.json` while tile files are omitted, import validation will not require tiles but the imported descriptor may point at non-existent tile paths until regeneration overwrites it. Fix: strip `background.tiles` from the export envelope or make import explicitly discard all incoming tile descriptors before validation/remap.
> - `collectAssetRefs()` will start exporting tile files if the descriptor stores tile filenames as `.file`-like object fields under scene structures or if future traversal broadens. Fix: add an explicit `collectOriginalAssetRefs()` for Campaign Export and test that `tiles/` never appears in the zip.
> - The plan removes the whole-image path but leaves thumbnails and rotate-background using `bgUrl(background.file)` in `public/app.js`; scene list thumbnails, inspector header, and rotation will still decode the full original. Fix: replace thumbnail/preview URLs with low-level tile-derived previews and move rotation server-side or explicitly accept full decode only for rotate.
> - Sharp/libvips “won’t block the event loop” is overstated: `metadata()`, zip entry extraction, large buffers, and `toBuffer()`/filesystem bursts can still cause memory spikes, and libuv threadpool contention can starve other async work. Fix: stream from files, use sharp file-to-file pipelines, set bounded concurrency, tune `sharp.concurrency()`/`UV_THREADPOOL_SIZE`, and expose progress/backpressure.
> - Multi-scene import inside the HTTP request can exceed client/proxy patience and gives no resumable state; current `readBody` buffers up to 1GB before work begins. Fix: add progress over WS or a job endpoint, cap imported scene count/pixels, and reject oversized decompressed assets before generation.
> - `IMAGE_EXT` accepts GIF today, but sharp tiled WebP generation from animated GIF is ambiguous and may use only the first frame while existing browser rendering may animate. Fix: reject animated GIF backgrounds or explicitly flatten first frame and document the behavior.
> - `validBackground()` only validates `{file,w,h}` and currently drops unknown fields by reconstructing `{ file, w, h, mime }`; without reducer/schema changes the `tiles` descriptor will be discarded. Fix: extend `validBackground` and `scene/set-background` to validate and preserve `tiles`, with migration tests.
> - `/assets/:campaignId/:sceneId/:filename` only accepts four path segments, but planned tile URLs live under `tiles/<baseId>/<level>/<col>_<row>.webp`, so static serving is not “unchanged.” Fix: either flatten tile filenames into one segment or add a safe multi-segment asset resolver rooted under the Scene dir.
> - Multi-segment asset serving opens a security hole if implemented casually because current safety is per filename segment. Fix: normalize the full relative path, reject absolute paths, `..`, empty segments, and symlinks, then verify the resolved path stays under `sceneDir`.
> - Current cache headers are `immutable`; if `baseId` is reused after failed or partial generation, clients can pin broken tiles for a year. Fix: make `baseId` content-addressed or freshly random per generation attempt and only publish descriptor after all tile files exist.
> - electron-builder currently says “nothing to unpack”; the plan notes `asarUnpack` risk but does not specify exact package globs for `sharp`, `@img/sharp-*`, and `@img/sharp-libvips-*`. Fix: add explicit `asarUnpack` patterns and CI smoke tests that `import('sharp')` and `sharp().metadata()` work on linux x64, win x64, mac x64, mac arm64.
> - The dependency plan ignores npm optional dependency pruning across cross-platform builds; building on one OS may not install the other `@img` packages needed for the matrix. Fix: run `npm ci` on each target OS/arch runner and assert packaged `node_modules/@img` contains that runner’s sharp and libvips packages.
> - Observability is too thin: “Preparing background…” and clear error are UX states, not diagnostics for import failures, generation duration, tile counts, or libvips memory. Fix: log per-scene generation start/end, dimensions, level count, tile count, duration, peak/concurrency settings, and failure cause.
> - Simpler alternative not evaluated: server-side downscaled single preview plus native full-res tiles only may solve initial stall with less schema/render complexity for v1. Fix: add a short benchmark gate comparing full pyramid versus preview+native tiles on the target 35-47MP maps before locking multi-level complexity.
> 
> VERDICT: REVISE
### Claude's response
Accepted essentially all findings and revised PLAN.md accordingly:
- Tile geometry: added explicit level-dim formula (ceil(nativeW/2^L)), per-tile crop-rect vs render-rect, edge tiles at true Scene-Space size, overlap rendered as outward bleed via one shared formula (generator+renderer single source of truth).
- Level selection: defined screenPxPerScenePx = cssPxPerScenePx*devicePixelRatio; pick coarsest level with levelScale>=density, clamped to native. DM View from [data-canvas] getBoundingClientRect+view.zoom; Viewer from rotated .viewer-layer bbox (handles 90/270 transpose).
- Added server-side PRESENT/STARTUP gate: ensure the Presented Scene has tiles at startup and after import, not just on DM edit-open (closes the legacy-Presented-Scene-reaches-Viewer hole).
- ensure-tiles carries expected background baseId/file; applies only if still current (replace race).
- Upload = staged transaction: clean new original AND new tiles/<baseId>/ on any later failure.
- Import: temp campaign dir → generate there → apply+flush → atomically promote/retire; caps on scene count/total pixels; reject oversized decompressed assets pre-generation; WS progress.
- Export: strip background.tiles from the envelope; import discards incoming tile descriptors before validate/remap; collectAssetRefs stays originals-only + test that tiles/ never appears in the zip.
- Reducer: extend validBackground + scene/set-background to validate & PRESERVE tiles (+ migration test).
- /assets: safe multi-segment resolver rooted under sceneDir (normalize full rel path; reject abs, .., empty, symlink; verify under sceneDir).
- baseId fresh per generation attempt; publish descriptor only after all tiles written (immutable-cache safety).
- Thumbnails/previews (app.js:1695/1971/2173/2571) switch to a low Pyramid-Level tile; background rotation (app.js:4831) handled explicitly server-side rather than a full-original decode.
- Softened sharp non-blocking claim: file-to-file pipelines, bounded per-scene concurrency, sharp.concurrency()/UV_THREADPOOL_SIZE tuning, progress/backpressure.
- Animated GIF/WebP: reject animated (or flatten first frame) + document.
- Gap-filler: culled too; use the selected level's parent, not always the single-tile root.
- Observability: per-scene generation logging (dims, level/tile counts, duration, concurrency, failure cause).
- asarUnpack: explicit globs for sharp, @img/sharp-*, @img/sharp-libvips-* + per-runner (linux x64, win x64, mac x64, mac arm64) npm ci + import('sharp')/metadata() smoke tests.
REJECTED (partial): 'reconsider multi-level vs preview+native for v1' — the 2-level scheme was evaluated and rejected in Act 1 (continuous zoom forces a many-native-tile decode at mid-zoom, reintroducing the stall). Kept multi-level; added a benchmark checkpoint on the 35-47MP target maps as validation, not a reopen.

## Round 2 — Codex
VERDICT: REVISE. Confirmed most round-1 findings resolved; 10 remaining precision/consistency findings. Verified two code claims: reducer message is `case 'present'` (store.js:1040, pure reducer — gate async gen in index.js before apply); object thumbs at app.js:1971/2173 are Overlay thumbs (out of scope).

Full critique (verbatim):
> **Resolved From Round 1**
> 
> Most prior findings are addressed in `PLAN.md`: overlap/edge tile math is now explicit, level selection is defined, present/startup gating was added, export/import strips tile descriptors, `/assets` multi-segment serving is acknowledged, reducer preservation is called out, thumbnails/rotation are covered, sharp packaging smoke tests are specified, and observability is no longer just a spinner.
> 
> **Remaining / New Findings**
> 
> - [PLAN.md:8-11](/Users/mintopia/Projects/emberforge-lite/PLAN.md:8) defines only `levelScale = wL / w0` and uses it for both axes; with independently-ceiled odd dimensions, `hL / h0` can differ, causing vertical placement drift. Fix: use `scaleX = wL / w0` and `scaleY = hL / h0` everywhere, including overlap rects and level selection.
> 
> - [PLAN.md:37-39](/Users/mintopia/Projects/emberforge-lite/PLAN.md:37) level selection collapses density to one scalar; non-square display scaling, odd-dimension levels, and rotated Viewer cases need axis-aware selection. Fix: compute `screenPxPerScenePxX/Y` and choose the coarsest level whose `scaleX >= xDensity` and `scaleY >= yDensity`.
> 
> - [PLAN.md:22](/Users/mintopia/Projects/emberforge-lite/PLAN.md:22) import says `apply + flush` happens before atomically promoting the temp dir; if promote fails after flush, `library.json` can point at missing assets. Fix: promote staged assets to their final campaign id before `store.apply`, then remove the promoted dir on apply/flush failure.
> 
> - [PLAN.md:24](/Users/mintopia/Projects/emberforge-lite/PLAN.md:24) names `scene/set-presented`, but the current reducer message is `present` at [server/store.js:1040](/Users/mintopia/Projects/emberforge-lite/server/store.js:1040), and async tile generation cannot live in the reducer. Fix: gate the existing `present` socket message in `server/index.js` before `store.apply`.
> 
> - [PLAN.md:23](/Users/mintopia/Projects/emberforge-lite/PLAN.md:23) ensure-tiles asks clients to carry expected `background.file/baseId`, but legacy scenes have no `baseId`; the race guard is underspecified for the exact legacy case. Fix: require `expectedFile` and, when `tiles` already exists, `expectedBaseId`; apply only if both current values still match.
> 
> - [PLAN.md:18](/Users/mintopia/Projects/emberforge-lite/PLAN.md:18) descriptor schema `levels` is not defined: count, array, dimensions, or tile counts are all plausible, and renderer/tests need one meaning. Fix: specify `levels` exactly, e.g. array of `{ index, w, h, cols, rows }` or a numeric `count` plus formula-only reconstruction.
> 
> - [PLAN.md:41](/Users/mintopia/Projects/emberforge-lite/PLAN.md:41) “selected Level’s parent” is ambiguous because level 0 is native and higher indices are coarser. Fix: state “coarser fallback level `L + 1`, if it exists; otherwise no fallback.”
> 
> - [PLAN.md:43](/Users/mintopia/Projects/emberforge-lite/PLAN.md:43) says “object thumbs” switch to low Pyramid-Level tiles, but object thumbs at `app.js:1971`/`:2173` are Overlay thumbnails, not background thumbnails, and overlays are out of scope. Fix: limit this item to Scene background thumbnails, or explicitly tile Overlay assets too.
> 
> - [PLAN.md:45](/Users/mintopia/Projects/emberforge-lite/PLAN.md:45) “old whole-image path is removed” conflicts with needing the original for export and server-side rotation; the real requirement is no renderer consumer decodes it. Fix: rephrase to “remove all browser-rendered whole-background consumers; keep original as server/export source.”
> 
> - [docs/adr/0017-tiled-backgrounds-server-generated-pyramid.md:8](/Users/mintopia/Projects/emberforge-lite/docs/adr/0017-tiled-backgrounds-server-generated-pyramid.md:8) ADR-0017 is still the old version and directly contradicts the revised plan on `/assets` unchanged, three triggers, lowest-level gap-filler, and sharp event-loop claims. Fix: update ADR-0017 to match the revised plan before implementation, or implementers will follow the wrong architectural source.
> 
> VERDICT: REVISE
### Claude's response
Accepted all 10. Revised PLAN.md and updated ADR-0017:
- Axis-independent scaleX/scaleY throughout geometry + level selection (odd dims ceil independently).
- Level selection now axis-aware: coarsest L with scaleX>=xDensity AND scaleY>=yDensity.
- Import: promote staged assets to final campaign id BEFORE store.apply+flush; remove promoted dir on apply/flush failure (committed library can never reference missing assets).
- Present gate corrected to the real `present` socket message, gated in index.js before store.apply (async gen can't live in the reducer).
- ensure-tiles: expectedFile always + expectedBaseId only when tiles exists (legacy scenes have no baseId).
- Descriptor `levels` defined as integer Level count; per-Level dims/cols/rows reconstructed from the shared formula (+ generator test).
- Gap-filler: coarser fallback Level L+1 if it exists, else none.
- Thumbnails limited to background thumbs (app.js:1695, 2571); Overlay thumbs (1971/2173) noted out of scope.
- 'whole-image removed' rephrased to 'all browser-rendered whole-background consumers removed; original kept as server/export source'.
- ADR-0017 synced to the revised design: /assets multi-segment resolver (not 'unchanged'), four triggers (added present/startup gate), coarser-parent culled gap-filler (not lowest-level), sharp 'reduces not eliminates' blocking + mitigations; added the shared-geometry-module note.

## Round 3 — Codex
VERDICT: APPROVED. All 10 round-2 findings confirmed resolved in PLAN.md; ADR-0017 confirmed no longer contradicting the plan (nested /assets, four prep triggers, L+1 fallback, axis-aware geometry, sharp blocking caveats). No new blocking flaws. Remaining items are the validation gates the plan already names (seam tests, benchmark checkpoint, import progress/concurrency, packaged sharp smoke tests, rAF culling perf).

## Resolution: CONVERGED (APPROVED round 3 of 5). Plan locked pending human sign-off.
