# Plan: Tiled backgrounds
_Locked via grill-with-docs — by Claude + Jess. Revised after Codex round 1. Terms per CONTEXT.md (Tile, Tile Pyramid, Pyramid Level, Scene Space, Camera, Viewer, Campaign Export)._

## Goal
Neither the DM View nor the Viewer should ever decode a whole 35–47 MP background image. Each Scene's background is turned into a server-generated **Tile Pyramid** — a stack of **Pyramid Levels**, each half the resolution of the one below, cut into **Tiles** — and both surfaces render the background as culled SVG `<image>` tiles inside the existing Scene-Space `viewBox`, drawing only the Tiles intersecting the visible region at the Pyramid Level that matches the current Camera zoom. This removes the ~1.7 s baseline stall and the session-long decode/purge degradation while preserving full resolution on zoom-in and keeping Scene-Space coordinates exact for grid, Objects, Fog, and Camera.

## Tile geometry — the one shared formula (generator, descriptor, renderer, tests all use it)
- **Level dimensions (rounding rule):** level 0 = native `w0×h0`. For level `L`: `wL = ceil(w0 / 2^L)`, `hL = ceil(h0 / 2^L)`. Levels run from 0 up to the smallest `L` where `wL ≤ TILE && hL ≤ TILE` (the single-tile root). **Axis-independent scale:** `scaleX(L) = wL / w0`, `scaleY(L) = hL / h0` — with independently-ceiled odd dimensions these differ, so X and Y are kept separate everywhere (render rects, overlap, level selection); never a single `levelScale`.
- **Tiles per level:** `cols = ceil(wL / TILE)`, `rows = ceil(hL / TILE)` with `TILE = 512`.
- **Per-tile content box (level pixels):** tile `(c,r)` content = `x0=c·TILE, y0=r·TILE, cw=min(TILE, wL−x0), ch=min(TILE, hL−y0)`. **Edge tiles are smaller than 512** — never rendered at full size.
- **Overlap as outward bleed (`OVERLAP = 1`):** the *encoded* tile also carries `OVERLAP` px on each interior edge (none on outer boundary), matching sharp/libvips DZI. The renderer places the tile so its **content box** lands at the correct Scene-Space rect and the bleed extends outward: render rect in Scene Space = `((x0 − ovL)/scaleX, (y0 − ovT)/scaleY, (cw + ovL + ovR)/scaleX, (ch + ovT + ovB)/scaleY)`, where `ovL/ovR/ovT/ovB` are 0 on outer edges, `OVERLAP` on interior edges. This is what prevents seams under `preserveAspectRatio="none"`; the logical Tile is never squeezed.
- The generator and the client renderer import the **same** geometry module so their math can never drift; a unit test asserts generator output dims == the formula for a set of odd sizes.

## Approach

### Server — generation & storage
1. Add `sharp` as a dependency (main process only; renderers stay pure web content).
2. Write one shared `generateTilePyramid(originalPath, outDir)` in the asset/persistence layer: reads the original with a `sharp` **file-to-file pipeline** (no whole-image `toBuffer`), derives `w0/h0` from `metadata()`, emits WebP Tiles per the geometry formula to `outDir/<level>/<col>_<row>.webp`. Publishes the descriptor `tiles = { size:512, overlap:1, format:'webp', levels, baseId }` **only after every tile file is written**. `levels` is the **integer Level count**; per-Level `w/h/cols/rows` are reconstructed from the shared geometry formula (never stored), and a generator test asserts the emitted files match that reconstruction. Returns it. `baseId` is freshly random per generation attempt (never reused), so an `immutable`-cached client can never pin a half-written pyramid.
3. **Reject animated inputs**: `IMAGE_EXT` accepts `gif` and `webp`; refuse animated GIF/WebP backgrounds (or flatten to first frame) and document it, so a tiled still never disagrees with a previously-animating `<img>`.
4. Wire the generator into prep-time triggers, sharing that function — never lazily on a live present:
   - **Upload** (`uploadBackground`, `index.js:277`) as a **staged transaction**: client POSTs original bytes only; server reads `w/h` from the image (drop client `w/h` params and the `createImageBitmap` probe at `app.js:4779`), generates into `tiles/<baseId>/`, then `store.apply` set-background. On **any** later failure (apply/save), delete both the new original **and** `tiles/<baseId>/`. On success, retire the previous background's original **and** its `tiles/<oldBaseId>/` (extend `index.js:324`).
   - **Import** (`importCampaign`, `index.js:271`): unpack into a **temp campaign dir**, generate every Scene's Pyramid **there**, **promote the staged assets to their final campaign id first**, then `store.apply` + **flush the debounced save**; on apply/flush failure, remove the promoted dir. Any `sharp`/validation failure before promotion discards the temp dir and changes nothing (true all-or-nothing — assets are on disk under their final id before `library.json` ever references them, so a committed library can't point at missing assets). Caps: reject an import exceeding a max Scene count or total pixel budget, and reject oversized *decompressed* assets **before** generation (today `readBody` buffers up to 1 GB). Progress reported over WS.
   - **Ensure-tiles endpoint** (new, e.g. `POST /api/scene/:id/tiles`): generates from the on-disk original if the descriptor lacks `tiles`. The request carries `expectedFile` (always) and `expectedBaseId` (only when `tiles` already exists — legacy Scenes have no `baseId`); the server applies the resulting descriptor **only if both current values still match** (closes the replace race for both fresh and legacy Scenes).
   - **Present / startup gate**: at server startup and after import, ensure the **currently Presented Scene** has tiles before the Viewer can render it (a legacy Presented Scene arrives from saved state with no DM edit-open). The `present` socket message (reducer `store.js:1040`) is gated in `index.js` **before `store.apply`** — generation is async and cannot live in the reducer — ensuring-or-preparing tiles before the state change broadcasts. Never a whole-image fallback.

### Server — asset serving
5. Tile URLs are multi-segment (`tiles/<baseId>/<level>/<col>_<row>.webp`), so `/assets` is **not** unchanged: add a **safe multi-segment resolver** rooted under the Scene dir — normalize the full relative path, reject absolute paths, `..`, empty segments, and symlinks, and verify the resolved real path stays under `sceneDir` (the current per-segment `seg()` guard is insufficient for nested paths).

### Server — export/import contract
6. **Export ships originals only.** Strip `background.tiles` from the exported `campaign.json` envelope; keep `collectAssetRefs` originals-only and add a test asserting `tiles/` never appears in the zip. **Import discards any incoming `tiles` descriptor** before validation/remap, then regenerates (step 4). So a hand-tampered or older export can never leave a descriptor pointing at absent tiles.

### Server — reducer/schema
7. Extend `validBackground` and the `scene/set-background` reducer (`store.js:102`, `:406`) to **validate and preserve** the `tiles` block (today `store.js:413` reconstructs `{file,w,h,mime}` and would drop it). Add a migration test: a background with `tiles` round-trips through the reducer intact; a background without it stays valid (legacy).

### Client — tiled renderer
8. Replace the single `<img class="stage-bg">` (`app.js:1622`) and the Viewer's background `<image>` (`viewer.html:217` region) with a **culled SVG tile layer**: an SVG whose `viewBox` is Scene Space (DM View) or the Camera rect (Viewer), populated with one `<image>` per visible Tile at its computed Scene-Space render rect (step "Tile geometry").
9. **Level selection (precise, axis-aware):** compute `xDensity = displayedCssPxPerScenePxX × devicePixelRatio` and `yDensity` likewise; pick the **coarsest** Level `L` with `scaleX(L) ≥ xDensity` **and** `scaleY(L) ≥ yDensity`, clamped to native. (X/Y differ under non-square display scaling, odd-dimension levels, or a rotated Viewer.)
   - **DM View:** `displayedCssPxPerScenePx = [data-canvas].getBoundingClientRect().width / background.w × view.zoom` (not `applyView` zoom alone — the unzoomed canvas is aspect-fit, so zoom 1 differs by stage size).
   - **Viewer:** derive density from the rendered `.viewer-layer` **bounding box after rotation** vs the Camera rect — for 90°/270° the displayed w/h are transposed by `.viewer-layer.rot-*` (Camera rotation per CONTEXT.md), so density must use the post-rotation box.
10. **Culling** (mandatory — `overflow: clip` bounds rasterisation, not decode): insert only Tiles intersecting the visible region at the selected Level; remove Tiles that leave it.
11. **Gap-filler:** paint the **coarser fallback Level `L+1`** (if it exists; otherwise no fallback) underneath, **also culled** to the visible region — not the whole single-tile root. Swap detail Tiles in once decoded using the Viewer's `renderSeq` supersede pattern so transitions/fast pans never flash blank.
12. **DM View integration:** hook incremental Tile add/remove into `applyView`, throttled to rAF, reusing the gesture-coalescing from `05b0537`. **Viewer:** recompute Tiles per state-driven `render()`.
13. **Thumbnails & previews:** the **Scene background** thumbs — scene-list thumb (`app.js:1695`) and scene-head thumb (`:2571`) — switch from `bgUrl(original)` to a **low Pyramid-Level Tile** URL so they never decode the full original. (The object thumbs at `:1971`/`:2173` are **Overlay** images, not the background — out of scope here.)
14. **Background rotation** (`app.js:4831`, currently `loadImage(bgUrl(original))`): handle **server-side** — rotate the original and regenerate the Pyramid — rather than decoding the full original in the browser.
15. **Preparing / error states:** a Scene with no Tiles yet shows "Preparing background…"; a `sharp` failure shows a clear "couldn't prepare background". **All browser-rendered whole-background consumers are removed** (none left after 13–14); the original is kept purely as the server/export source (rotation, regeneration, export) and is never decoded in a renderer.

### Observability
16. Per-Scene generation logging: source dims, Level count, Tile count, duration, `sharp.concurrency()`/`UV_THREADPOOL_SIZE`/peak, and failure cause — so import failures and slow generation are diagnosable, not just a UX spinner.

### Packaging
17. electron-builder `asarUnpack` with **explicit globs** for `sharp`, `@img/sharp-*`, `@img/sharp-libvips-*`. Each release-matrix runner does its own `npm ci` and a **smoke test** (`import('sharp'); sharp().metadata()`) on **linux x64, win x64, mac x64, mac arm64**, asserting `node_modules/@img` holds that runner's native package.

## Key decisions & tradeoffs
- **Image-server with `sharp` server-side** (the browser doing image work was the workaround); `sharp` over `wasm-vips` for libuv-threadpool offload during multi-Scene import — **ADR-0017**, amends **ADR-0016**. Blocking is *reduced*, not eliminated: mitigated with file-to-file pipelines, bounded concurrency, and threadpool tuning.
- **Static DZI-style multi-Level pyramid**, described in the `background` descriptor (not `.dzi` XML), served by a hardened multi-segment `/assets` resolver — **ADR-0017**.
- **Original = source of truth, Pyramid = derived cache** that never travels; export ships originals only and strips the tile descriptor, import regenerates — **ADR-0017**, amends **ADR-0015**.
- **SVG `<image>` tiles in the Scene-Space `viewBox`** (not `<canvas>`) — reuses the crop mechanism so Scene-Space stays exact for free — **ADR-0017**.
- **Prep-time generation only** (upload, in-transaction import, edit-open, plus a present/startup gate for the Presented Scene) — **ADR-0017**.

## Risks / open questions
- **Seam-freeness** of the overlap-as-bleed formula under `preserveAspectRatio="none"` across all Levels and at fractional zoom — verify visually and with the Playwright perf harness on the 35–47 MP maps.
- **Multi-Level vs preview+native**: multi-Level is retained (2-Level stalls mid-zoom on a many-native-tile decode) but gated by a **benchmark checkpoint** on the target maps before the renderer is locked — measured, not assumed.
- **Import wall-clock** for a large Campaign (Dragon of Icespire Peak, multiple 40 MP Scenes) grows with per-Scene generation; needs the WS progress + concurrency bound to stay usable.
- **`sharp` native load** in the packaged app on every matrix target — the smoke tests (17) are the gate.
- **rAF-throttled DM-View culling** keeping up with fast pan/zoom without visible tile pop — validated with the perf harness (before/after frame times).

## Out of scope
- Fog (ADR-0003, reduced-res PNG) and the lighting buffer (512 px cap) — untouched; background-only.
- Progressive smallest-Level-first generation UX (future; v1 blocks with progress).
- The one-active-campaign sidebar rework (separate work item / grill).
- Code signing / auto-update (ADR-0016, unchanged).
