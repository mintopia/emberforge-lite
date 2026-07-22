// Seam A — the pure Vision core: what the party currently sees. A visible
// Token's Vision is line of sight (walls + closed Doors block, wall.js
// visibilityPolygon) intersected with lit ground (any emitting Light's
// wall-clipped radius, or the whole Scene at ambient >= 50%) or its darkvision
// disc (feet -> pixels via the Grid scale). The union over visible Tokens is
// what's currently visible; no visible Token means nothing is (ADR-0013).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AMBIENT_LIT_THRESHOLD,
  sceneFullyLit,
  darkvisionRadiusPixels,
  visionSources,
  litRegions,
  pointInPolygon,
  pointLit,
  visionContext,
  pointVisibleFrom,
  pointCurrentlyVisible,
  visionRegions,
  darkvisionRegions,
} from '../public/vision.js';
import { defaultGrid } from '../public/grid.js';

// A 1000x1000 Scene on the default 5 ft / 70 px square grid: 14 px per foot, so
// darkvision 60 ft is 840 px and a torch (20 ft radius) reaches 280 px.
const BG = { w: 1000, h: 1000 };
const GRID = defaultGrid(); // cell 70, 5 ft/cell
const PX_PER_FT = 70 / 5;

const token = (over = {}) => ({
  id: 'tok',
  type: 'token',
  visible: true,
  x: 500,
  y: 500,
  label: 'P',
  color: '#e08a3c',
  light: null,
  vision: { darkvision: 0 },
  ...over,
});

const light = (over = {}) => ({
  id: 'lit',
  type: 'light',
  visible: true,
  shared: true,
  lit: true,
  x: 500,
  y: 500,
  color: '#ffffff',
  intensity: 1,
  radius: 20, // feet
  falloff: 0.5,
  flicker: false,
  animation: 'none',
  speed: 0.5,
  ...over,
});

// A closed room: a wall box from (300,300) to (700,700), split by a Door in the
// north wall (a gap the Door plugs when Closed, opens when Open).
const wallBox = (over = {}) => ({
  id: 'wall',
  type: 'wall',
  visible: true,
  points: [
    { x: 300, y: 300 },
    { x: 700, y: 300 },
    { x: 700, y: 700 },
    { x: 300, y: 700 },
  ],
  closed: true,
  ...over,
});

const DARK = { level: 0, color: '#ffffff' };
const LIT = { level: 1, color: '#ffffff' };

// --- ambient threshold -------------------------------------------------------

test('the ambient-lit threshold is exactly 50%, boundary inclusive', () => {
  assert.equal(AMBIENT_LIT_THRESHOLD, 0.5);
  assert.equal(sceneFullyLit({ level: 0.5 }), true, 'exactly 0.5 counts as lit');
  assert.equal(sceneFullyLit({ level: 0.49 }), false);
  assert.equal(sceneFullyLit({ level: 0.51 }), true);
  assert.equal(sceneFullyLit({ level: 0 }), false);
  assert.equal(sceneFullyLit({ level: 1 }), true);
});

test('sceneFullyLit reads junk lighting as the default (fully lit)', () => {
  assert.equal(sceneFullyLit(null), true); // default ambient is level 1
  assert.equal(sceneFullyLit(undefined), true);
});

// --- darkvision feet -> pixels ----------------------------------------------

test('darkvision converts feet to pixels through the Grid scale', () => {
  assert.equal(darkvisionRadiusPixels(GRID, 60), 60 * PX_PER_FT);
  assert.equal(darkvisionRadiusPixels(GRID, 120), 120 * PX_PER_FT);
});

test('darkvision 0 (Normal vision) yields no disc', () => {
  assert.equal(darkvisionRadiusPixels(GRID, 0), 0);
  assert.equal(darkvisionRadiusPixels(GRID, -5), 0, 'junk negatives read as none');
  assert.equal(darkvisionRadiusPixels(GRID, NaN), 0);
});

// --- vision sources ----------------------------------------------------------

test('visionSources are the visible Tokens only', () => {
  const objects = [
    token({ id: 'a' }),
    token({ id: 'b', visible: false }), // Hidden stops Vision
    light({ id: 'l' }), // a Light is not a source
    { id: 'w', type: 'wall', visible: true, points: [], closed: false },
  ];
  const sources = visionSources(objects);
  assert.deepEqual(sources.map((s) => s.id), ['a']);
  assert.equal(sources[0].darkvision, 0);
});

test('a Token with no vision slice reads as Normal (0 ft)', () => {
  const [s] = visionSources([token({ vision: undefined })]);
  assert.equal(s.darkvision, 0);
});

// --- point-in-polygon --------------------------------------------------------

test('pointInPolygon covers inside, outside and degenerate polygons', () => {
  const square = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  assert.equal(pointInPolygon({ x: 5, y: 5 }, square), true);
  assert.equal(pointInPolygon({ x: 15, y: 5 }, square), false);
  assert.equal(pointInPolygon({ x: 5, y: 5 }, null), false);
  assert.equal(pointInPolygon({ x: 5, y: 5 }, [{ x: 0, y: 0 }]), false); // < 3 points
});

// --- lit regions -------------------------------------------------------------

test('litRegions is one disc per emitting Light, wall-clipped when walls exist', () => {
  const objects = [light({ id: 'l1', x: 400, y: 400 }), wallBox()];
  const regions = litRegions(objects, GRID, BG);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].radius, 20 * PX_PER_FT);
  assert.ok(regions[0].poly, 'walls present -> a clip polygon is built');
});

test('an Off or Hidden Light lights nothing', () => {
  assert.equal(litRegions([light({ lit: false })], GRID, BG).length, 0);
  assert.equal(litRegions([light({ visible: false })], GRID, BG).length, 0);
});

test('a DM-only Light does not count as lit for Vision — only Shared does', () => {
  assert.equal(litRegions([light({ shared: false })], GRID, BG).length, 0);
  assert.equal(litRegions([light({ shared: true })], GRID, BG).length, 1);
});

test('a Token embedded light is a lit region too', () => {
  const objects = [token({ light: { radius: 20, lit: true } })];
  const regions = litRegions(objects, GRID, BG);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].radius, 20 * PX_PER_FT);
});

test('with no walls a lit region has no clip polygon (the whole disc is lit)', () => {
  const [r] = litRegions([light()], GRID, BG);
  assert.equal(r.poly, null);
});

// --- visibility-polygon cache (ticket 02, the lighting-cache pattern) ---------

test('a re-solve with the same emitter position and walls reuses the cached sight polygon', () => {
  const objects = [light({ id: 'l1', x: 400, y: 400 }), wallBox()];
  const first = litRegions(objects, GRID, BG)[0].poly;
  // A light-animation frame changes intensity/radius, never the position or the
  // occluders — so the polygon must be the very same object, not a re-solve.
  const flickered = [light({ id: 'l1', x: 400, y: 400, radius: 40, intensity: 0.5 }), wallBox()];
  const second = litRegions(flickered, GRID, BG)[0].poly;
  assert.strictEqual(second, first, 'unchanged position + walls ⇒ cached polygon reused');
});

test('moving an emitter or changing the walls re-solves (a fresh polygon)', () => {
  const walls = wallBox();
  litRegions([light({ id: 'l1', x: 400, y: 400 }), walls], GRID, BG); // seed the cache
  const moved = litRegions([light({ id: 'l1', x: 450, y: 400 }), walls], GRID, BG)[0].poly;
  const back = litRegions([light({ id: 'l1', x: 400, y: 400 }), walls], GRID, BG)[0].poly;
  // Moving the light invalidates its entry, so the moved solve is a different
  // polygon than the seeded one; moving back re-solves again (position changed).
  const movedAgain = litRegions([light({ id: 'l1', x: 450, y: 400 }), walls], GRID, BG)[0].poly;
  assert.notStrictEqual(moved, back);
  assert.notStrictEqual(movedAgain, moved, 'a changed key never returns a stale poly');
});

test('a Token sight polygon and a Token light region cache apart under one id', () => {
  // A Token owns both a sight source and (when it emits) a lit-region emitter,
  // both keyed by the Token id — the role prefix keeps them from colliding.
  const objects = [token({ id: 'tok', x: 400, y: 400, light: { radius: 20, lit: true } }), wallBox()];
  const regions = visionRegions(objects, DARK, GRID, BG);
  assert.ok(regions[0].sight, 'the source has a wall-clipped sight polygon');
  assert.ok(regions[0].lit[0].poly, 'the Token light has its own wall-clipped region');
  // They are distinct solves (source at the chip vs the light at the chip share a
  // position here, but are separate cache entries), so neither clobbers the other.
  assert.notStrictEqual(regions[0].sight, regions[0].lit[0].poly);
});

// --- pointLit ----------------------------------------------------------------

test('pointLit: the whole Scene is lit above the ambient threshold', () => {
  const ctx = visionContext([], LIT, GRID, BG);
  assert.equal(pointLit({ x: 10, y: 10 }, ctx), true);
  assert.equal(pointLit({ x: 990, y: 990 }, ctx), true);
});

test('pointLit: in a dark Scene only inside a light disc is lit', () => {
  const ctx = visionContext([light({ x: 500, y: 500 })], DARK, GRID, BG);
  assert.equal(pointLit({ x: 500, y: 500 }, ctx), true, 'at the light');
  assert.equal(pointLit({ x: 500, y: 500 + 20 * PX_PER_FT - 1 }, ctx), true, 'inside the radius');
  assert.equal(pointLit({ x: 500, y: 500 + 20 * PX_PER_FT + 5 }, ctx), false, 'past the radius');
});

// --- pointCurrentlyVisible: the union heart ----------------------------------

test('no visible Token means nothing is currently visible', () => {
  assert.equal(pointCurrentlyVisible({ x: 500, y: 500 }, [], LIT, GRID, BG), false);
  const hidden = [token({ visible: false })];
  assert.equal(pointCurrentlyVisible({ x: 500, y: 500 }, hidden, LIT, GRID, BG), false);
});

test('a Normal-vision Token in a lit Scene sees line-of-sight everywhere', () => {
  const objects = [token()];
  assert.equal(pointCurrentlyVisible({ x: 100, y: 100 }, objects, LIT, GRID, BG), true);
  assert.equal(pointCurrentlyVisible({ x: 900, y: 900 }, objects, LIT, GRID, BG), true);
});

test('a Normal-vision Token with no light in an unlit Scene sees nothing', () => {
  const objects = [token()]; // no light, ambient 0
  assert.equal(pointCurrentlyVisible({ x: 500, y: 500 }, objects, DARK, GRID, BG), false);
  assert.equal(pointCurrentlyVisible({ x: 400, y: 400 }, objects, DARK, GRID, BG), false);
});

test('a darkvision-60 Token in an unlit Scene sees exactly its 60 ft disc', () => {
  const objects = [token({ vision: { darkvision: 60 } })];
  const r = 60 * PX_PER_FT; // 840 px
  assert.equal(pointCurrentlyVisible({ x: 500, y: 500 }, objects, DARK, GRID, BG), true, 'at the token');
  assert.equal(pointCurrentlyVisible({ x: 500 + r - 2, y: 500 }, objects, DARK, GRID, BG), true, 'just inside');
  assert.equal(pointCurrentlyVisible({ x: 500 + r + 5, y: 500 }, objects, DARK, GRID, BG), false, 'just outside');
});

test('ambient at exactly 50% flips the whole Scene visible for any Token', () => {
  const objects = [token()]; // Normal vision, no light
  assert.equal(pointCurrentlyVisible({ x: 20, y: 20 }, objects, { level: 0.5 }, GRID, BG), true);
  assert.equal(pointCurrentlyVisible({ x: 980, y: 980 }, objects, { level: 0.5 }, GRID, BG), true);
  // one hair under: back to nothing (no light, dark)
  assert.equal(pointCurrentlyVisible({ x: 20, y: 20 }, objects, { level: 0.49 }, GRID, BG), false);
});

test('a torch-lit Token sees within the lit disc but not beyond', () => {
  const objects = [token({ light: { radius: 20, lit: true } })];
  const r = 20 * PX_PER_FT; // 280 px
  assert.equal(pointCurrentlyVisible({ x: 500 + r - 5, y: 500 }, objects, DARK, GRID, BG), true);
  assert.equal(pointCurrentlyVisible({ x: 500 + r + 20, y: 500 }, objects, DARK, GRID, BG), false);
});

// --- walls clip both sight and light ----------------------------------------

test('a closed Door walls off sight; opening it lets vision through', () => {
  // Token inside the room, a separate light OUTSIDE the north wall. Closed, the
  // wall blocks both the light's reach into the room and the token's sight out.
  const inside = token({ x: 500, y: 500, vision: { darkvision: 0 }, light: { radius: 40, lit: true } });
  const outsidePoint = { x: 500, y: 150 }; // north of the wall box (wall at y=300)
  const closed = [inside, wallBox()];
  assert.equal(
    pointCurrentlyVisible(outsidePoint, closed, DARK, GRID, BG),
    false,
    'the closed wall blocks sight out of the room',
  );
  // Replace the north wall with an Open Door across the same gap: sight passes.
  const openDoor = [
    inside,
    { id: 'w2', type: 'wall', visible: true, closed: false, points: [{ x: 300, y: 300 }, { x: 300, y: 700 }, { x: 700, y: 700 }, { x: 700, y: 300 }] },
    { id: 'd', type: 'door', visible: true, open: true, points: [{ x: 700, y: 300 }, { x: 300, y: 300 }] },
  ];
  // With the north side open and a 40 ft (560 px) torch, a point just past the
  // doorway (y=260, north of the wall at y=300) is within reach and in sight.
  assert.equal(
    pointCurrentlyVisible({ x: 500, y: 260 }, openDoor, DARK, GRID, BG),
    true,
    'the open door lets the party see (and light) just past the doorway',
  );
});

test('darkvision is clipped by walls (a source cannot see through a wall)', () => {
  // Token inside the room with darkvision 120 (1680 px, well past the walls);
  // a point outside the room but within raw darkvision range must stay unseen.
  const objects = [token({ x: 500, y: 500, vision: { darkvision: 120 } }), wallBox()];
  assert.equal(pointCurrentlyVisible({ x: 500, y: 500 }, objects, DARK, GRID, BG), true, 'inside the room');
  assert.equal(
    pointCurrentlyVisible({ x: 500, y: 150 }, objects, DARK, GRID, BG),
    false,
    'darkvision does not reach through the wall',
  );
});

// --- visionRegions mirrors the point test -----------------------------------

test('visionRegions yields one entry per visible Token with its discs', () => {
  const objects = [
    token({ id: 'a', vision: { darkvision: 60 } }),
    token({ id: 'b', visible: false }),
    light({ id: 'l' }),
  ];
  const regions = visionRegions(objects, DARK, GRID, BG);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].id, 'a');
  assert.deepEqual(regions[0].darkvision, { x: 500, y: 500, radius: 60 * PX_PER_FT });
  assert.equal(regions[0].fullyLit, false);
});

test('visionRegions marks fullyLit above the ambient threshold and drops the lit discs', () => {
  const regions = visionRegions([token()], LIT, GRID, BG);
  assert.equal(regions[0].fullyLit, true);
  assert.deepEqual(regions[0].lit, [], 'fully lit -> no per-light discs to fill');
});

test('visionRegions is empty with no visible Token', () => {
  assert.deepEqual(visionRegions([], LIT, GRID, BG), []);
  assert.deepEqual(visionRegions([token({ visible: false })], LIT, GRID, BG), []);
});

// --- pointVisibleFrom on a simple fixture (unit of the union) ----------------

test('pointVisibleFrom: darkvision disc alone, no walls', () => {
  const ctx = visionContext([token({ vision: { darkvision: 60 } })], DARK, GRID, BG);
  const [source] = ctx.sources;
  const r = 60 * PX_PER_FT;
  assert.equal(pointVisibleFrom({ x: 500 + r - 1, y: 500 }, source, null, ctx), true);
  assert.equal(pointVisibleFrom({ x: 500 + r + 5, y: 500 }, source, null, ctx), false);
});

// --- darkvisionRegions (the grey-light discs, ADR-0014) -----------------------

test('darkvisionRegions: one wall-clipped disc per visible Token with darkvision', () => {
  const objects = [
    token({ id: 'dv', vision: { darkvision: 60 } }),
    token({ id: 'plain', x: 100, y: 100 }), // no darkvision -> no disc
    token({ id: 'hidden', visible: false, vision: { darkvision: 60 } }),
    wallBox(),
  ];
  const list = darkvisionRegions(objects, DARK, GRID, BG);
  assert.equal(list.length, 1, 'only the visible darkvision Token yields a disc');
  assert.equal(list[0].id, 'dv');
  assert.equal(list[0].radius, 60 * PX_PER_FT);
  assert.ok(Array.isArray(list[0].poly) && list[0].poly.length >= 3, 'walls -> a sight polygon rides along');
});

test('darkvisionRegions: no walls -> a null poly (whole Scene in sight)', () => {
  const list = darkvisionRegions([token({ vision: { darkvision: 60 } })], DARK, GRID, BG);
  assert.equal(list.length, 1);
  assert.equal(list[0].poly, null);
});

test('darkvisionRegions is empty when the Scene is fully lit', () => {
  assert.deepEqual(darkvisionRegions([token({ vision: { darkvision: 60 } })], LIT, GRID, BG), []);
  assert.deepEqual(
    darkvisionRegions([token({ vision: { darkvision: 60 } })], { level: 0.5, color: '#ffffff' }, GRID, BG),
    [],
    'the threshold is inclusive - ambient 50% means no grey discs',
  );
});
