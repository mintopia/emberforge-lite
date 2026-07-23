// Server-side Tile Pyramid generation (server/tiles.js, ADR-0017).
//
// These drive the real `sharp` pipeline against small synthesised images in a
// temp dir: the generator must lay down exactly the Tiles the shared geometry
// predicts, at every Pyramid Level, and must read Scene Space (w/h) and reject
// animated inputs on the server — the client no longer probes dimensions.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, access, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';

import {
  generateTiles,
  readBackgroundMeta,
  tilesDescriptor,
  rotateBackgroundFile,
  TILE_FORMAT,
} from '../server/tiles.js';
import { levelCount, tileGrid, TILE_SIZE, OVERLAP } from '../public/tile-geometry.js';

// A solid still image of the given size — a real, decodable background original.
function still(w, h, type = 'png') {
  let img = sharp({ create: { width: w, height: h, channels: 3, background: { r: 30, g: 40, b: 50 } } });
  if (type === 'jpeg') img = img.jpeg();
  else if (type === 'webp') img = img.webp();
  else img = img.png();
  return img.toBuffer();
}

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ef-tiles-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

test('readBackgroundMeta reads native dimensions from the bytes on disk', async () => {
  await withTemp(async (dir) => {
    const src = join(dir, 'bg.png');
    await sharp(await still(1280, 720)).toFile(src);
    const meta = await readBackgroundMeta(src);
    assert.equal(meta.w, 1280);
    assert.equal(meta.h, 720);
    assert.equal(meta.animated, false);
  });
});

// A minimal but genuine 2-frame animated GIF (1×1, NETSCAPE2.0 loop). Synthesised
// animated output is unreliable across libvips builds, so the multi-frame bytes
// are spelled out here — what matters is that sharp reports pages > 1.
const ANIMATED_GIF = Buffer.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
  0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
  0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
  0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
  0x3b,
]);

test('readBackgroundMeta flags an animated GIF as animated', async () => {
  await withTemp(async (dir) => {
    const src = join(dir, 'anim.gif');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(src, ANIMATED_GIF);
    const meta = await readBackgroundMeta(src);
    assert.equal(meta.animated, true, 'multi-frame input is reported animated');
  });
});

test('readBackgroundMeta throws UNREADABLE on non-image bytes', async () => {
  await withTemp(async (dir) => {
    const src = join(dir, 'junk.png');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(src, Buffer.from('this is not an image'));
    await assert.rejects(() => readBackgroundMeta(src), (e) => e.code === 'UNREADABLE');
  });
});

test('generateTiles writes exactly the Tiles the shared geometry predicts', async () => {
  await withTemp(async (dir) => {
    const native = { w: 1600, h: 1000 };
    const src = join(dir, 'bg.png');
    await sharp(await still(native.w, native.h)).toFile(src);
    const outDir = join(dir, 'tiles', 'base1');

    const { levels, tileCount } = await generateTiles({ srcPath: src, outDir, native });

    assert.equal(levels, levelCount(native), 'one entry per Pyramid Level');

    // Every predicted Tile exists at <level>/<col>_<row>.webp, and nothing else.
    let expectedTotal = 0;
    for (let level = 0; level < levels; level += 1) {
      const { cols, rows } = tileGrid(native, level);
      expectedTotal += cols * rows;
      const levelDir = join(outDir, String(level));
      const files = (await readdir(levelDir)).sort();
      const want = [];
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          want.push(`${col}_${row}.${TILE_FORMAT}`);
          assert.ok(await exists(join(levelDir, `${col}_${row}.${TILE_FORMAT}`)), `tile ${level}/${col}_${row}`);
        }
      }
      assert.deepEqual(files, want.sort(), `level ${level} holds exactly its Tiles, no temp leftovers`);
    }
    assert.equal(tileCount, expectedTotal, 'reported tile count matches the geometry');

    // No temp Level files linger in the pyramid root.
    const rootLeftovers = (await readdir(outDir)).filter((f) => f.startsWith('.level-'));
    assert.deepEqual(rootLeftovers, [], 'level temp files are cleaned up');
  });
});

test('generated Tiles decode to the expected pixel sizes (interior + edge overlap)', async () => {
  await withTemp(async (dir) => {
    // A Level-0 grid with a partial edge column/row: 1200×700 → Level 0 is
    // 3 cols × 2 rows of 512 Tiles, the last of each partial.
    const native = { w: 1200, h: 700 };
    const src = join(dir, 'bg.png');
    await sharp(await still(native.w, native.h)).toFile(src);
    const outDir = join(dir, 'tiles', 'baseX');
    await generateTiles({ srcPath: src, outDir, native });

    // Interior Level-0 Tile (0,0): 512 content + 1 px right + 1 px bottom bleed.
    const t00 = await sharp(join(outDir, '0', '0_0.webp')).metadata();
    assert.equal(t00.width, TILE_SIZE + OVERLAP);
    assert.equal(t00.height, TILE_SIZE + OVERLAP);

    // Far edge Tile (2,1): partial width 1200-1024=176 (+1 left bleed) and
    // partial height 700-512=188 (+1 top bleed).
    const t21 = await sharp(join(outDir, '0', '2_1.webp')).metadata();
    assert.equal(t21.width, 176 + OVERLAP);
    assert.equal(t21.height, 188 + OVERLAP);
  });
});

test('the coarsest Level is a single Tile that fits in one 512 square', async () => {
  await withTemp(async (dir) => {
    const native = { w: 1600, h: 1000 };
    const src = join(dir, 'bg.png');
    await sharp(await still(native.w, native.h)).toFile(src);
    const outDir = join(dir, 'tiles', 'baseT');
    const { levels } = await generateTiles({ srcPath: src, outDir, native });

    const top = levels - 1;
    const { cols, rows } = tileGrid(native, top);
    assert.equal(cols, 1);
    assert.equal(rows, 1);
    const meta = await sharp(join(outDir, String(top), '0_0.webp')).metadata();
    assert.ok(meta.width <= TILE_SIZE && meta.height <= TILE_SIZE, 'top Level fits a single Tile');
  });
});

test('tilesDescriptor is the fixed scheme plus this Pyramid identity', () => {
  assert.deepEqual(tilesDescriptor({ levels: 4, baseId: 'abc123' }), {
    size: TILE_SIZE,
    overlap: OVERLAP,
    format: TILE_FORMAT,
    levels: 4,
    baseId: 'abc123',
  });
});

// --- Server-side background rotation (issue #86, ADR-0017) ------------------
//
// Rotating a background is now a server operation: the original is rotated 90° on
// disk and its Tile Pyramid regenerated, so the browser never decodes the whole
// original. rotateBackgroundFile is the pixel step — it must swap the dimensions
// and turn the pixels in the right direction for each quarter-turn.

// A 2×1 image whose left pixel is red and right pixel is blue — enough to pin the
// turn direction once the axes swap.
function redBluePair() {
  const raw = Buffer.from([255, 0, 0, 0, 0, 255]); // [red, blue], row-major RGB
  return sharp(raw, { raw: { width: 2, height: 1, channels: 3 } }).png().toBuffer();
}

async function pixelAt(path, x, y) {
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}

test('rotateBackgroundFile clockwise swaps the axes and turns the pixels right', async () => {
  await withTemp(async (dir) => {
    const src = join(dir, 'src.png');
    const out = join(dir, 'out.png');
    await sharp(await redBluePair()).toFile(src);

    await rotateBackgroundFile({ srcPath: src, outPath: out, dir: 'cw' });

    const meta = await sharp(out).metadata();
    assert.deepEqual([meta.width, meta.height], [1, 2], 'a 90° turn transposes 2×1 to 1×2');
    // Clockwise: the left (red) pixel swings to the top, the right (blue) to bottom.
    assert.deepEqual(await pixelAt(out, 0, 0), [255, 0, 0], 'top is the old left pixel');
    assert.deepEqual(await pixelAt(out, 0, 1), [0, 0, 255], 'bottom is the old right pixel');
  });
});

test('rotateBackgroundFile counter-clockwise turns the pixels the other way', async () => {
  await withTemp(async (dir) => {
    const src = join(dir, 'src.png');
    const out = join(dir, 'out.png');
    await sharp(await redBluePair()).toFile(src);

    await rotateBackgroundFile({ srcPath: src, outPath: out, dir: 'ccw' });

    const meta = await sharp(out).metadata();
    assert.deepEqual([meta.width, meta.height], [1, 2], 'a 90° turn transposes 2×1 to 1×2');
    // Counter-clockwise: the right (blue) pixel swings to the top instead.
    assert.deepEqual(await pixelAt(out, 0, 0), [0, 0, 255], 'top is the old right pixel');
    assert.deepEqual(await pixelAt(out, 0, 1), [255, 0, 0], 'bottom is the old left pixel');
  });
});
