# Tiled backgrounds: a server-generated static Tile Pyramid, rendered as culled Scene-Space SVG tiles

A Scene's background is no longer loaded as a single image. On the server, each
background is turned into a **Tile Pyramid** (CONTEXT.md): a stack of **Pyramid
Levels**, each half the resolution of the one below down to the Level that fits a
single Tile, every Level cut into 512&nbsp;px **Tiles** with 1&nbsp;px overlap,
encoded as WebP. Tiles are written next to the original under
`data/campaigns/<c>/scenes/<s>/tiles/<baseId>/<level>/<col>_<row>.webp` and served
by the `/assets/...` route — which gains a **safe multi-segment resolver** (tile
paths are nested, so the current per-filename-segment guard is extended, not reused
as-is: normalise the full relative path, reject `..`/absolute/empty/symlink, verify
the resolved path stays under the Scene dir). The `background` descriptor
in `library.json` gains a `tiles: { size, overlap, format, levels, baseId }` block
alongside the existing `{ file, w, h, mime }`; the original stays on disk as the
source of truth and the Pyramid is a purely-local derived cache.

Generation runs **server-side with `sharp` (libvips)** through one shared
generate-tiles function, invoked at four prep-time triggers — never lazily during
a live present: (1) on background **upload** (the client POSTs the original bytes;
the server reads `w`/`h` itself, so the client-side `createImageBitmap` dimension
probe is dropped); (2) synchronously per Scene **inside the all-or-nothing import
transaction** (ADR-0015), so a `sharp` failure rolls the whole import back; (3) the
first time a **pre-tiling Scene is opened for editing** in the DM View, via an
`ensure-tiles` endpoint; and (4) a **present/startup gate** — the currently
Presented Scene is ensured-or-prepared before the Viewer renders it (a legacy
Presented Scene arrives from saved state with no edit-open), gated on the `present`
message before the state change broadcasts. Replacing a background mints a fresh
`baseId` and
retires the old Tiles, exactly as the current background-replace path retires the
old file — so cache invalidation is just "new background, new Pyramid."

Both surfaces render the background from the Pyramid as **culled SVG `<image>`
tiles inside the existing Scene-Space `viewBox`** (DM View) or Camera-rect `viewBox`
(Viewer), identical to how Overlays and the Viewer already draw — so Scene-Space
coordinates for grid, Objects, Fog, and Camera stay exact for free. Only the Tiles
intersecting the visible region at the display-matched Pyramid Level are inserted
into the DOM (explicit culling, because `overflow: clip` bounds rasterisation but
not decode); a coarser fallback Level (`L+1`, if it exists) is painted underneath —
itself culled to the visible region — as a gap-filler, and new detail Tiles swap in
once decoded using the Viewer's existing `renderSeq` supersede pattern. The per-Tile
render geometry (level dims `ceil(w0/2^L)`, per-Tile crop box with edge Tiles at
their true size, 1 px overlap rendered as outward bleed, axis-independent `scaleX`/
`scaleY`) comes from one geometry module shared by the generator and renderer so
their math cannot drift. In the DM View, pan/zoom hooks incremental Tile add/remove into
`applyView`, throttled to rAF and reusing the gesture-coalescing shipped in
`05b0537`; the Viewer recomputes Tiles per state-driven `render()`.

Why: 35–47&nbsp;MP battlemaps make any whole-map operation a ~1.7&nbsp;s
main-thread stall, and `overflow: clip` (shipped in `05b0537`) bounds rasterisation
but does nothing for decode/memory. A pyramid of independently-decoded Tiles means
neither surface ever decodes more than roughly one screen of pixels at any zoom,
which is the only thing that removes both the baseline stall and the
session-long decode/purge degradation (prototype "A", retained `ImageBitmap`, fixed
degradation but left the ~1.7&nbsp;s baseline and was reverted). A real multi-Level
pyramid — not a 2-Level overview+native scheme — is required because Camera zoom is
continuous: 2 Levels force either an upscaled-blurry overview or a many-native-tile
decode at mid-zoom, reintroducing the stall. Static pre-generated Tiles (DZI's
structure, described in our own descriptor rather than a `.dzi` XML) reuse the
`/assets` static-serving route (hardened for nested paths, no *new* route) and map
onto ADR-0001's portable folder tree. The Pyramid is a derived cache so it can stay
re-derivable: Tiles are lossy, format- and size-locked WebP, and keeping the
original is the hedge that lets the tile scheme itself evolve (overlap fix, AVIF,
different Tile size) without lossy-on-lossy rebuilds.

This **amends ADR-0016**: its native-dependency-free aspiration does not survive
this domain. Image processing belongs on the server — pushing it to the browser was
the workaround, not the principle — so `sharp` is accepted as a deliberate, scoped
native dependency in the **main process only** (renderers stay pure web content).
`sharp` over `wasm-vips` because the same process serves assets and runs ws-sync
while generating Tiles for multiple 40&nbsp;MP Scenes during an import: `sharp`
offloads to libuv's threadpool, so it *reduces* — not eliminates — event-loop
blocking (metadata reads, buffers and filesystem bursts still cost, so generation
uses file-to-file pipelines, bounded per-Scene concurrency, and threadpool tuning),
whereas single-threaded WASM would block outright, forcing a `worker_thread` for
similar total complexity and worse throughput. It also **amends ADR-0015**: a Campaign Export ships background
originals only (smaller zips — better for image-heavy campaigns than bundling
Tiles), and import regenerates the Pyramid rather than carrying it.

Consequences: each platform build gains `sharp`'s native libvips prebuild
(`@img/sharp-<platform>-<arch>`, ~10–30&nbsp;MB, marginal against the Chromium
floor ADR-0016 already accepts), which electron-builder must `asarUnpack` and the
4-target release matrix must install per-arch. Import of a large Campaign is now
slower — generation runs per Scene inside the transaction — and is reported with a
progress state; a generation failure fails the whole import cleanly. Opening a
pre-tiling Scene to edit incurs a one-time "Preparing background…" wait (or a clear
"couldn't prepare background" error if `sharp` fails); the old whole-image
`<img>`/`<image>` path is **removed**, not kept as a fallback, because the heavy
legacy Scenes are exactly the ones that must never decode whole. Fog (ADR-0003,
reduced-res PNG) and the lighting buffer (512&nbsp;px cap) are untouched — this is
background-only.
