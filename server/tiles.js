// Server-side Tile Pyramid generation (ADR-0017). Turns a background original on
// disk into a stack of Pyramid Levels of WebP Tiles, using the ONE shared
// geometry module (public/tile-geometry.js) so the generator's cut and the
// renderers' placement can never drift.
//
// Runs on the main process only, via `sharp` (libvips) — the deliberate, scoped
// native dependency ADR-0017 accepts (amending ADR-0016). Generation is a
// file-to-file pipeline: sharp reads the original from its path and streams each
// Level and Tile to disk, so we never hold a whole 40 MP image as a JS buffer.
//
// Nothing here mutates the library or the asset index — the caller owns the
// staged transaction (write original → generate here → publish the descriptor
// only after every Tile exists → retire the old assets). A throw from any step
// leaves the caller to roll back the partial output.

import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import sharp from 'sharp';

import {
  TILE_SIZE,
  OVERLAP,
  levelCount,
  levelDimensions,
  tileGrid,
  tileCropBox,
} from '../public/tile-geometry.js';

// The Tiles are WebP (ADR-0017): lossy, format- and size-locked, a derived cache
// re-derivable from the retained original.
export const TILE_FORMAT = 'webp';

// libvips refuses very large inputs by default (~0x3FFF²) as a decompression-bomb
// guard. Battlemaps run to 35–47 MP, comfortably under a 512 MP ceiling that
// still refuses a genuinely absurd input. Applied on every sharp() open here.
const MAX_INPUT_PIXELS = 512 * 1024 * 1024;

function open(path) {
  return sharp(path, { limitInputPixels: MAX_INPUT_PIXELS, animated: false });
}

// Read a background original's native pixel dimensions and whether it is an
// animated (multi-frame) input. The server is the SOLE source of w/h (ADR-0017:
// the client-side probe is dropped), so this is where Scene Space is measured.
// Throws an Error tagged `code: 'UNREADABLE'` when sharp can't decode the bytes
// (a corrupt or non-image upload that slipped past the content-type check).
export async function readBackgroundMeta(srcPath) {
  let meta;
  try {
    meta = await open(srcPath).metadata();
  } catch (err) {
    const e = new Error('could not read image');
    e.code = 'UNREADABLE';
    e.cause = err;
    throw e;
  }
  const w = meta.width;
  const h = meta.height;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    const e = new Error('image has no readable dimensions');
    e.code = 'UNREADABLE';
    throw e;
  }
  // `pages` counts frames; an animated GIF/WebP has more than one. A still image
  // reports 1 (or undefined). ADR-0017: animated inputs are rejected.
  const animated = Number.isFinite(meta.pages) && meta.pages > 1;
  return { w, h, format: meta.format, animated };
}

// Generate the whole Tile Pyramid for a background original into `outDir`
// (a per-attempt `tiles/<baseId>` directory). Writes every Level's Tiles as
// `<level>/<col>_<row>.webp`, deriving each Level's dimensions, Tile grid and
// per-Tile crop box from the shared geometry — so the 1 px overlap and edge-Tile
// sizing match what the renderer expects, exactly.
//
// Returns `{ levels, tileCount }` for logging. The caller publishes the
// descriptor only after this resolves; if it throws, the caller removes `outDir`.
export async function generateTiles({ srcPath, outDir, native }) {
  const levels = levelCount(native);
  let tileCount = 0;

  for (let level = 0; level < levels; level += 1) {
    const dim = levelDimensions(native, level);
    const levelDir = join(outDir, String(level));
    await mkdir(levelDir, { recursive: true });

    // Materialise this Level at its own resolution once, to a lossless temp file,
    // then extract every Tile from it. Resizing straight from the original each
    // Level (rather than chaining halvings) keeps resample quality from
    // compounding across the ~7 Levels; the temp is PNG so the extract step reads
    // exact Level pixels and only the final Tile encode is lossy WebP.
    const levelTmp = join(outDir, `.level-${level}.png`);
    await open(srcPath).resize(dim.w, dim.h, { fit: 'fill' }).png().toFile(levelTmp);

    const { cols, rows } = tileGrid(native, level);
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const crop = tileCropBox(native, level, col, row);
        const tilePath = join(levelDir, `${col}_${row}.${TILE_FORMAT}`);
        await open(levelTmp)
          .extract({ left: crop.x, top: crop.y, width: crop.w, height: crop.h })
          .webp()
          .toFile(tilePath);
        tileCount += 1;
      }
    }

    await rm(levelTmp, { force: true });
  }

  return { levels, tileCount };
}

// Rotate a background original 90° on disk, file-to-file (issue #86, ADR-0017).
// The whole-original decode that this used to be in the browser is gone: the
// server turns the retained original and the caller regenerates the Tile Pyramid
// from the result, so no browser path ever decodes the whole background. `dir` is
// `'cw'` (clockwise) or `'ccw'` (counter-clockwise); a quarter-turn transposes
// Scene Space, which the caller reads back from the rotated file. Streams source
// to destination through libvips — never a whole-image JS buffer — under the same
// decompression-bomb guard as generation. Output format follows `outPath`'s
// extension, so the caller names it with the original's own extension to keep the
// background's type unchanged.
export async function rotateBackgroundFile({ srcPath, outPath, dir }) {
  const angle = dir === 'ccw' ? 270 : 90; // sharp .rotate() turns clockwise
  await open(srcPath).rotate(angle).toFile(outPath);
}

// The descriptor block published into `background.tiles` once every Tile exists.
// `size`/`overlap`/`format` are the fixed scheme (from the shared geometry);
// `levels` and `baseId` identify this Pyramid so the renderer can address its
// Tiles and the next upload can retire it.
export function tilesDescriptor({ levels, baseId }) {
  return { size: TILE_SIZE, overlap: OVERLAP, format: TILE_FORMAT, levels, baseId };
}
