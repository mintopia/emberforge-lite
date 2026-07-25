// Seam A — the pure Fog core (public/fog.js).
//
// Fog is a single-channel 8-bit mask over a Scene's Scene Space at reduced
// resolution (ADR-0003): 255 is fully hidden, 0 fully revealed. These assert the
// things that can be wrong — the reduced-res sizing, and reveal/hide brush stamps
// with a short soft falloff at the edges, including the reveal→hide round-trip the
// ticket calls out. Pure functions, no DOM (spec, Seam A: "fog reveal-then-hide
// round-trips and falloff at stamp edges").

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FOGGED,
  REVEALED,
  fogMaskSize,
  createFogMask,
  brushWeight,
  stampFog,
  sceneStampToMask,
  fogToRGBA,
  stampVisionReveal,
  visionLightExemption,
} from '../public/fog.js';

const SCENE = { w: 1600, h: 1000 };

// Read a mask pixel by (x, y) — a small helper so tests read as coordinates.
function at(mask, x, y) {
  return mask.data[y * mask.w + x];
}

// --- Sizing (reduced resolution, ADR-0003) ----------------------------------

test('the mask is a fraction of the Scene per axis, preserving aspect', () => {
  const size = fogMaskSize(SCENE);
  assert.ok(size.w < SCENE.w && size.h < SCENE.h, 'smaller than Scene Space');
  // Same fraction on both axes, so the mask keeps the Scene's shape.
  assert.ok(Math.abs(size.w / SCENE.w - size.h / SCENE.h) < 1e-9, 'aspect preserved');
  assert.ok(Number.isInteger(size.w) && Number.isInteger(size.h), 'integer dimensions');
});

test('a huge Scene is capped so the mask stays cheap', () => {
  const size = fogMaskSize({ w: 16000, h: 12000 });
  assert.ok(Math.max(size.w, size.h) <= 1024, 'longest axis capped');
});

test('a degenerate Scene still yields at least a 1x1 mask', () => {
  const size = fogMaskSize({ w: 0, h: 0 });
  assert.ok(size.w >= 1 && size.h >= 1);
});

// --- A fresh mask is fully fogged (ticket criterion 1) ----------------------

test('a new mask is fully fogged everywhere', () => {
  const mask = createFogMask(8, 5);
  assert.equal(mask.w, 8);
  assert.equal(mask.h, 5);
  assert.equal(mask.data.length, 40);
  assert.ok([...mask.data].every((v) => v === FOGGED), 'every cell hidden');
});

// --- Brush falloff ----------------------------------------------------------

test('brushWeight is full at the centre, zero past the radius, soft between', () => {
  assert.equal(brushWeight(0, 10, 0.5), 1, 'centre is full strength');
  assert.equal(brushWeight(10, 10, 0.5), 0, 'the edge is zero');
  assert.equal(brushWeight(11, 10, 0.5), 0, 'outside the radius is zero');
  const mid = brushWeight(7.5, 10, 0.5);
  assert.ok(mid > 0 && mid < 1, 'a short soft falloff between the hard core and the edge');
});

test('a harder brush keeps full strength further out before falling off', () => {
  // Same distance, harder brush (larger solid core) → a stronger stamp there.
  assert.ok(brushWeight(6, 10, 0.9) >= brushWeight(6, 10, 0.2));
  assert.equal(brushWeight(6, 10, 1), 1, 'a fully hard brush has no falloff inside the radius');
});

// --- Reveal / hide stamps ---------------------------------------------------

test('a reveal stamp clears the centre and softens toward the edge', () => {
  const mask = createFogMask(21, 21);
  stampFog(mask, { x: 10, y: 10, radius: 8, mode: 'reveal', hardness: 0.4 });

  assert.equal(at(mask, 10, 10), REVEALED, 'the centre is fully revealed');
  const edge = at(mask, 17, 10); // ~7px out, inside the soft ring
  assert.ok(edge > REVEALED && edge < FOGGED, 'the edge is partially revealed (soft falloff)');
  assert.equal(at(mask, 19, 10), FOGGED, 'well past the radius is untouched');
  assert.equal(at(mask, 0, 0), FOGGED, 'a far corner is untouched');
});

test('a hide stamp re-fogs a revealed area', () => {
  const mask = createFogMask(21, 21);
  stampFog(mask, { x: 10, y: 10, radius: 8, mode: 'reveal', hardness: 0.4 });
  assert.equal(at(mask, 10, 10), REVEALED);

  stampFog(mask, { x: 10, y: 10, radius: 8, mode: 'hide', hardness: 0.4 });
  assert.equal(at(mask, 10, 10), FOGGED, 'the centre is hidden again');
});

test('reveal then hide over the same spot round-trips back to fully fogged', () => {
  const mask = createFogMask(31, 31);
  const stamp = (mode) => stampFog(mask, { x: 15, y: 15, radius: 12, mode, hardness: 0.5 });
  stamp('reveal');
  assert.ok(at(mask, 15, 15) < FOGGED, 'reveal opened it');
  // A hide with the same brush must fully re-cover what the reveal cleared at the
  // core (both hit weight 1 there), so the mask is fully fogged again there.
  stamp('hide');
  assert.equal(at(mask, 15, 15), FOGGED, 'hide restored the fog at the core');
});

test('repeated reveals deepen the clearing toward fully revealed', () => {
  const mask = createFogMask(21, 21);
  const s = () => stampFog(mask, { x: 10, y: 10, radius: 8, mode: 'reveal', hardness: 0.2 });
  s();
  const once = at(mask, 14, 10);
  s();
  const twice = at(mask, 14, 10);
  assert.ok(twice < once, 'a second pass clears more of the soft ring');
});

test('stamping clips to the mask bounds without throwing', () => {
  const mask = createFogMask(10, 10);
  stampFog(mask, { x: 0, y: 0, radius: 6, mode: 'reveal', hardness: 0.5 });
  assert.equal(at(mask, 0, 0), REVEALED, 'a stamp at the corner still clears it');
});

// --- Scene-space → mask-space conversion ------------------------------------

test('a scene-space stamp scales into mask space by the mask fraction', () => {
  const mask = createFogMask(400, 250); // the mask for the 1600x1000 SCENE (¼)
  const m = sceneStampToMask({ x: 800, y: 500, radius: 200, mode: 'reveal' }, SCENE, mask);
  assert.ok(Math.abs(m.x - 200) < 1e-9, 'x scaled to mask space');
  assert.ok(Math.abs(m.y - 125) < 1e-9, 'y scaled to mask space');
  assert.ok(Math.abs(m.radius - 50) < 1e-9, 'radius scaled by the same fraction');
  assert.equal(m.mode, 'reveal', 'mode carried through');
});

// --- Mask → RGBA (the two renderings of one mask) ---------------------------

test('fogToRGBA maps fog to alpha so hidden is opaque and revealed is clear', () => {
  const mask = createFogMask(2, 1);
  mask.data[0] = FOGGED; // hidden
  mask.data[1] = REVEALED; // clear
  const rgba = fogToRGBA(mask, { r: 0, g: 0, b: 0, maxAlpha: 255 });
  assert.equal(rgba[3], 255, 'hidden is fully opaque (solid on the Viewer)');
  assert.equal(rgba[7], 0, 'revealed is fully transparent');
});

test('fogToRGBA honours a partial max alpha (the DM sees a translucent tint)', () => {
  const mask = createFogMask(1, 1); // fully fogged
  const rgba = fogToRGBA(mask, { r: 40, g: 45, b: 64, maxAlpha: 173 });
  assert.deepEqual([rgba[0], rgba[1], rgba[2], rgba[3]], [40, 45, 64, 173]);
});

// --- three-state fog (ADR-0013, Player Vision on) ----------------------------

test('fogToRGBA with a visibility buffer renders the three states from one mask', () => {
  // Three cells: unexplored (FOGGED), Explored-and-visible, Explored-unseen.
  const mask = createFogMask(3, 1);
  mask.data[0] = FOGGED; // unexplored
  mask.data[1] = REVEALED; // explored
  mask.data[2] = REVEALED; // explored
  const vis = createFogMask(3, 1); // reuse the buffer shape: 0 = not visible
  vis.data[0] = 0;
  vis.data[1] = 255; // cell 1 is currently visible
  vis.data[2] = 0; // cell 2 explored but not currently visible
  const rgba = fogToRGBA(mask, { r: 0, g: 0, b: 0, maxAlpha: 255, exploredAlpha: 153 }, vis);
  assert.equal(rgba[3], 255, 'unexplored → full black (unchanged)');
  assert.equal(rgba[7], 0, 'explored + currently visible → clear');
  assert.equal(rgba[11], 153, 'explored + unseen → semi-opaque');
});

test('fogToRGBA with an all-zero buffer (no visible Token) shows Explored everywhere, never clear', () => {
  const mask = createFogMask(2, 1);
  mask.data[0] = REVEALED;
  mask.data[1] = REVEALED;
  const vis = createFogMask(2, 1);
  vis.data.fill(0); // no cell currently visible — the "no visible Token" buffer
  const rgba = fogToRGBA(mask, { r: 0, g: 0, b: 0, maxAlpha: 255, exploredAlpha: 153 }, vis);
  assert.equal(rgba[3], 153, 'nothing currently visible → every Explored cell is semi-opaque');
  assert.equal(rgba[7], 153);
});

test('visionLightExemption is white over the Explored band only', () => {
  // Four cells: unexplored, Explored-and-visible, Explored-unseen, half-fogged-unseen.
  const mask = createFogMask(4, 1);
  mask.data[0] = FOGGED;
  mask.data[1] = REVEALED;
  mask.data[2] = REVEALED;
  mask.data[3] = FOGGED / 2 + 0.5; // a soft brush edge
  const vis = createFogMask(4, 1);
  vis.data[0] = 0;
  vis.data[1] = 255; // currently visible — live lighting IS the view there
  vis.data[2] = 0;
  vis.data[3] = 0;
  const rgba = visionLightExemption(mask, vis);
  assert.equal(rgba[3], 0, 'unexplored → no exemption (solid fog covers it)');
  assert.equal(rgba[11], 255, 'Explored-unseen → full exemption (native pixels under the semi-opaque fog)');
  assert.equal(rgba[15], 127, 'soft edge → interpolated, mirroring fogToRGBA');
  assert.deepEqual([rgba[8], rgba[9], rgba[10]], [255, 255, 255], 'exemption is white (max identity)');
  // With no Explored band declared the floor is 0, so the 'lighten' composite
  // leaves currently-visible ground exactly as the lighting painted it.
  assert.deepEqual(
    [rgba[4], rgba[5], rgba[6], rgba[7]],
    [0, 0, 0, 255],
    'currently visible, no exploredAlpha → a zero floor (max leaves live lighting alone)',
  );
});

test('visionLightExemption floors currently-visible ground at the Explored brightness', () => {
  // The dark-ring regression: Vision counts a Light's full radius as lit, so the
  // rim of every pool of light is currently-visible ground with almost no
  // illumination on it. Composited with 'lighten', the floor stops that rim
  // rendering darker than the Explored band it borders.
  const mask = createFogMask(2, 1);
  mask.data[0] = REVEALED; // visible
  mask.data[1] = REVEALED; // Explored-unseen
  const vis = createFogMask(2, 1);
  vis.data[0] = 255;
  vis.data[1] = 0;
  const exploredAlpha = 130; // FOG_VIEWER_VISION_STYLE
  const rgba = visionLightExemption(mask, vis, { exploredAlpha });
  const floor = 255 - exploredAlpha;
  assert.deepEqual([rgba[0], rgba[1], rgba[2], rgba[3]], [floor, floor, floor, 255], 'visible → opaque grey floor');
  assert.deepEqual([rgba[4], rgba[5], rgba[6], rgba[7]], [255, 255, 255, 255], 'Explored-unseen → white, unchanged');
  // The two bands are dimmed by different layers; the floor is what makes them
  // meet. Visible: illumination floored, no fog. Explored: identity
  // illumination, semi-opaque fog. Both land on the same fraction of the map.
  const visibleBrightness = (floor / 255) * 1;
  const exploredBrightness = 1 * (1 - exploredAlpha / 255);
  assert.ok(
    Math.abs(visibleBrightness - exploredBrightness) < 1 / 255,
    `no cliff across the boundary (${visibleBrightness} vs ${exploredBrightness})`,
  );
});

test('visionLightExemption with no buffer reads unseen everywhere (the no-visible-Token rule)', () => {
  const mask = createFogMask(2, 1);
  mask.data[0] = REVEALED;
  mask.data[1] = FOGGED;
  const rgba = visionLightExemption(mask, null);
  assert.equal(rgba[3], 255);
  assert.equal(rgba[7], 0);
});

test('fogToRGBA with no buffer degenerates to the classic single-tint rendering', () => {
  // Player Vision off: no visMask passed. A REVEALED cell is clear, a FOGGED one
  // full — the exact pre-feature behaviour, and exploredAlpha in the style is ignored.
  const mask = createFogMask(2, 1);
  mask.data[0] = FOGGED;
  mask.data[1] = REVEALED;
  const withExplored = fogToRGBA(mask, { r: 0, g: 0, b: 0, maxAlpha: 255, exploredAlpha: 153 });
  const plain = fogToRGBA(mask, { r: 0, g: 0, b: 0, maxAlpha: 255 });
  assert.equal(withExplored[3], 255, 'FOGGED → full');
  assert.equal(withExplored[7], 0, 'REVEALED → clear (no Explored band without a buffer)');
  assert.deepEqual([...withExplored], [...plain], 'exploredAlpha is inert with no visibility buffer');
});

test('fogToRGBA feathers a soft fog edge between the Explored floor and the ceiling', () => {
  const mask = createFogMask(1, 1);
  mask.data[0] = Math.round(FOGGED / 2); // a half-strength (soft-ring) fog value
  const vis = createFogMask(1, 1);
  vis.data[0] = 0; // Explored but not currently visible → the exploredAlpha floor
  const rgba = fogToRGBA(mask, { r: 0, g: 0, b: 0, maxAlpha: 255, exploredAlpha: 100 }, vis);
  // Half-way between the Explored floor (100) and the full ceiling (255).
  assert.ok(Math.abs(rgba[3] - (100 + (255 - 100) * 0.5)) <= 1, 'partial fog interpolates');
});

test('stampVisionReveal reveals visible cells permanently and reports change', () => {
  const mask = createFogMask(3, 1); // fully fogged
  const vis = createFogMask(3, 1);
  vis.data[0] = 255; // visible
  vis.data[1] = 0; // not visible
  vis.data[2] = 255; // visible
  const changed = stampVisionReveal(mask, vis);
  assert.equal(changed, true);
  assert.equal(mask.data[0], REVEALED, 'a visible cell is revealed');
  assert.equal(mask.data[1], FOGGED, 'an unseen cell stays fogged');
  assert.equal(mask.data[2], REVEALED);
  // A second pass over the same visibility reveals nothing new.
  assert.equal(stampVisionReveal(mask, vis), false, 'no change when nothing new is visible');
});

test('stampVisionReveal ignores a mismatched buffer and reveals nothing', () => {
  const mask = createFogMask(3, 1);
  assert.equal(stampVisionReveal(mask, createFogMask(2, 1)), false);
  assert.equal(stampVisionReveal(mask, null), false);
  assert.ok([...mask.data].every((v) => v === FOGGED), 'the mask is untouched');
});

test('a hide brush wins after a vision reveal (manual paint beats history)', () => {
  // Reveal a cell by vision, then the DM hides it: the hide takes, and a later
  // vision pass only re-reveals it if it is *currently* visible again.
  const mask = createFogMask(1, 1);
  stampVisionReveal(mask, (() => { const v = createFogMask(1, 1); v.data[0] = 255; return v; })());
  assert.equal(mask.data[0], REVEALED);
  stampFog(mask, { x: 0, y: 0, radius: 2, mode: 'hide', hardness: 1 });
  assert.equal(mask.data[0], FOGGED, 'the hide brush re-fogs the explored cell');
});
