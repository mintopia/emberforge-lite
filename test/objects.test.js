// Seam A — the shared Object list-core: the common fields every Object carries
// (visible / shared / locked), the per-type geometry gates it delegates to, the
// Fog layer marker inside the stack, and the one-time overlays[] → objects[]
// migration (ADR-0007, ADR-0008).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeObject,
  isFogLayer,
  fogLayer,
  fogIndex,
  FOG_LAYER_ID,
  OBJECT_TYPES,
  migrateSceneObjects,
  migrateLibrary,
  objectListRows,
  rowDropToStackIndex,
  visibleObjectRows,
  objectListDropTarget,
  flattenResolved,
} from '../public/objects.js';

// --- normalizeObject ---------------------------------------------------------

test('an overlay Object keeps its geometry and gains the common axes', () => {
  const o = normalizeObject({
    id: 'o1',
    type: 'overlay',
    file: 'ov.png',
    mime: 'image/png',
    x: 10,
    y: 20,
    w: 300,
    h: 200,
  });
  assert.deepEqual(o, {
    id: 'o1',
    type: 'overlay',
    name: '',
    visible: true,
    shared: false,
    locked: false,
    file: 'ov.png',
    mime: 'image/png',
    x: 10,
    y: 20,
    w: 300,
    h: 200,
    rotation: 0,
    opacity: 1,
  });
});

test('a measurement Object keeps shape geometry and its highlight flag', () => {
  const m = normalizeObject({
    id: 'm1',
    type: 'measurement',
    shape: 'cone',
    origin: { x: 1, y: 2 },
    end: { x: 31, y: 2 },
    shared: true,
    highlight: true,
  });
  assert.deepEqual(m, {
    id: 'm1',
    type: 'measurement',
    name: '',
    visible: true,
    shared: true,
    locked: false,
    shape: 'cone',
    origin: { x: 1, y: 2 },
    end: { x: 31, y: 2 },
    highlight: true,
    rotation: 0,
  });
});

test('an Object keeps its persisted rotation through the gate (ticket 03)', () => {
  assert.equal(normalizeObject({ type: 'overlay', file: 'x.png', rotation: 30 }).rotation, 30);
  assert.equal(
    normalizeObject({ type: 'measurement', shape: 'square', rotation: -45 }).rotation,
    315,
  );
});

test('the common axes default: visible on, shared off, unlocked', () => {
  const o = normalizeObject({ type: 'overlay', file: 'x.png' });
  assert.equal(o.visible, true);
  assert.equal(o.shared, false, 'new Objects default not-shared (compose then reveal)');
  assert.equal(o.locked, false);
});

test('shared and locked only switch on an explicit true; visible off an explicit false', () => {
  const o = normalizeObject({ type: 'overlay', file: 'x.png', visible: false, shared: 'yes', locked: 1 });
  assert.equal(o.visible, false);
  assert.equal(o.shared, false);
  assert.equal(o.locked, false);
});

test('junk input and an unknown type coerce to a sane overlay', () => {
  const o = normalizeObject(null);
  assert.equal(o.type, 'overlay');
  assert.equal(normalizeObject({ type: 'sprite' }).type, 'overlay');
});

test('the advertised Object types each have a geometry gate', () => {
  assert.deepEqual(OBJECT_TYPES, ['overlay', 'measurement', 'text', 'drawing', 'light', 'effect', 'wall', 'door', 'token', 'group']);
});

// --- Group: the one-level nested stack (ADR-0011, ticket 05) ------------------

test('a group Object carries the three axes and a normalized children array', () => {
  const g = normalizeObject({
    id: 'g1',
    type: 'group',
    name: 'Trap room',
    visible: false,
    shared: true,
    locked: true,
    children: [
      { id: 'c1', type: 'light', x: 10, y: 20 },
      { id: 'c2', type: 'wall', points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] },
    ],
  });
  assert.equal(g.type, 'group');
  assert.equal(g.name, 'Trap room');
  assert.equal(g.visible, false);
  assert.equal(g.shared, true);
  assert.equal(g.locked, true);
  assert.equal(g.children.length, 2);
  // Each child is run through the same gate as a stored Object.
  assert.equal(g.children[0].type, 'light');
  assert.equal(g.children[0].name, '');
  assert.equal('shared' in g.children[1], false, 'a walled child keeps no shared axis');
});

test('a group defaults to an empty children array and the standard axes', () => {
  const g = normalizeObject({ id: 'g1', type: 'group' });
  assert.deepEqual(g, {
    id: 'g1',
    type: 'group',
    name: '',
    visible: true,
    shared: false,
    locked: false,
    children: [],
  });
});

test('a group rejects nesting: a Group, Fog, or Camera child is dropped (ADR-0011)', () => {
  const g = normalizeObject({
    id: 'g1',
    type: 'group',
    children: [
      { id: 'inner', type: 'group', children: [{ id: 'deep', type: 'light', x: 1, y: 1 }] },
      fogLayer(),
      { id: 'cam', type: 'camera' },
      { id: 'ok', type: 'text', text: 'hi', x: 5, y: 5 },
    ],
  });
  assert.deepEqual(g.children.map((c) => c.id), ['ok'], 'only the plain Object survives');
  assert.equal(g.children[0].type, 'text');
});

test('a group tolerates junk children — non-array clears to empty', () => {
  assert.deepEqual(normalizeObject({ id: 'g1', type: 'group', children: 'nope' }).children, []);
  assert.deepEqual(normalizeObject({ id: 'g1', type: 'group', children: [null, 42] }).children, []);
});

// --- flattenResolved: the render/hit-test view of the stack ------------------

test('flattenResolved replaces a group with its children at the group slot', () => {
  const stack = [
    { id: 'a', type: 'overlay', file: 'a.png', x: 0, y: 0, w: 10, h: 10 },
    {
      id: 'g', type: 'group', visible: true, shared: true, locked: false,
      children: [
        { id: 'c1', type: 'light', x: 1, y: 1 },
        { id: 'c2', type: 'light', x: 2, y: 2 },
      ],
    },
    fogLayer(),
    { id: 'b', type: 'overlay', file: 'b.png', x: 0, y: 0, w: 10, h: 10 },
  ].map(normalizeObject);
  const flat = flattenResolved(stack);
  assert.deepEqual(flat.map((o) => o.id), ['a', 'c1', 'c2', 'fog', 'b']);
  assert.equal(flat.some((o) => o.type === 'group'), false, 'the group itself is gone');
});

test('flattenResolved imposes a restrictive group on its members (restrictive-wins)', () => {
  const stack = [
    normalizeObject({
      id: 'g', type: 'group', visible: false, shared: false, locked: true,
      children: [
        normalizeObject({ id: 'c1', type: 'light', x: 1, y: 1, visible: true, shared: true, locked: false }),
      ],
    }),
  ];
  const [c] = flattenResolved(stack);
  assert.equal(c.visible, false, 'a hidden group hides its member');
  assert.equal(c.shared, false, 'a DM-only group makes its member DM-only');
  assert.equal(c.locked, true, 'a locked group locks its member');
});

test('flattenResolved defers a permissive group to each member (permissive defers)', () => {
  const stack = [
    normalizeObject({
      id: 'g', type: 'group', visible: true, shared: true, locked: false,
      children: [
        normalizeObject({ id: 'c1', type: 'overlay', file: 'x.png', visible: false, shared: true, locked: true }),
        normalizeObject({ id: 'c2', type: 'overlay', file: 'y.png', visible: true, shared: false, locked: false }),
      ],
    }),
  ];
  const [c1, c2] = flattenResolved(stack);
  assert.equal(c1.visible, false, 'the member’s own Hidden still wins');
  assert.equal(c1.locked, true, 'the member’s own Lock still wins');
  assert.equal(c2.shared, false, 'the member’s own DM-only still wins');
  assert.equal(c2.visible, true);
});

test('a hidden Group silences a walled member (blocks nothing) — the ADR guarantee', () => {
  const stack = [
    normalizeObject({
      id: 'g', type: 'group', visible: false,
      children: [
        normalizeObject({ id: 'w', type: 'wall', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], visible: true }),
        normalizeObject({ id: 'd', type: 'door', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], open: false, visible: true }),
      ],
    }),
  ];
  const flat = flattenResolved(stack);
  // A hidden Group hides its wall and door; blockingSegments filters visible===false,
  // so a hidden Group's wall/closed-door blocks nothing (checked at the render seam).
  assert.equal(flat.every((o) => o.visible === false), true);
  assert.equal('shared' in flat[0], false, 'a walled member never gains a Shared axis through resolution');
});

test('flattenResolved leaves a plain stack (no groups) untouched', () => {
  const stack = [
    normalizeObject({ id: 'a', type: 'overlay', file: 'a.png' }),
    fogLayer(),
  ];
  assert.deepEqual(flattenResolved(stack), stack);
});

test('flattenResolved tolerates a missing stack', () => {
  assert.deepEqual(flattenResolved(undefined), []);
});

test('a wall Object carries no shared axis at all — the gate strips one (ADR-0010)', () => {
  const w = normalizeObject({
    id: 'w1',
    type: 'wall',
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }],
    closed: true,
    shared: true, // a stray message says Shared — the axis doesn't exist for walls
    locked: true,
  });
  assert.deepEqual(w, {
    id: 'w1',
    type: 'wall',
    name: '',
    visible: true,
    locked: true,
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }],
    closed: true,
  });
  assert.equal('shared' in w, false, 'not shared:false — the field is absent');
});

test('a door Object carries no shared axis either, and is born Closed (ticket 05)', () => {
  const d = normalizeObject({
    id: 'd1',
    type: 'door',
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    shared: true, // a stray message says Shared — the axis doesn't exist for doors
  });
  assert.deepEqual(d, {
    id: 'd1',
    type: 'door',
    name: '',
    visible: true,
    locked: false,
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    open: false,
  });
  assert.equal('shared' in d, false, 'not shared:false — the field is absent');
  assert.equal(normalizeObject({ type: 'door', points: [], open: true }).open, true);
});

test('a token Object carries no shared axis either — chip is DM-only, light hits both (ADR-0013)', () => {
  const tk = normalizeObject({
    id: 'tk1',
    type: 'token',
    x: 300,
    y: 400,
    label: 'A1',
    color: '#4aa3ff',
    shared: true, // a stray message says Shared — the axis doesn't exist for Tokens
    locked: true,
    light: null,
    vision: { darkvision: 60 },
  });
  assert.deepEqual(tk, {
    id: 'tk1',
    type: 'token',
    name: '',
    visible: true,
    locked: true,
    x: 300,
    y: 400,
    label: 'A1',
    color: '#4aa3ff',
    light: null,
    vision: { darkvision: 60 },
  });
  assert.equal('shared' in tk, false, 'not shared:false — the field is absent');
  // The embedded light is the Light field slice (None by default), and the
  // label/colour/darkvision clamp field by field through the Token core.
  const lit = normalizeObject({ type: 'token', x: 0, y: 0, label: 'PARTY', light: { radius: 20 } });
  assert.equal(lit.label, 'PA');
  assert.equal(lit.light.radius, 20);
  assert.equal('x' in lit.light, false, 'the embedded light owns no position — the Token does');
});

test('a token child in a group is stripped of Shared through the same gate', () => {
  const g = normalizeObject({
    id: 'g1',
    type: 'group',
    children: [{ id: 'tk', type: 'token', x: 1, y: 2, shared: true }],
  });
  assert.equal('shared' in g.children[0], false, 'a token child keeps no shared axis');
});

test('an effect Object carries the Shared axis and its atmosphere slice (ADR-0019)', () => {
  const e = normalizeObject({
    id: 'e1',
    type: 'effect',
    shared: true, // unlike a Wall/Door/Token, an Effect DOES carry Shared
    locked: true,
    kind: 'arcane',
    shape: { type: 'circle', x: 300, y: 400, r: 120 },
    feather: 0.25,
    color: '#7C4DFF',
    density: 0.6,
    speed: 0.4,
  });
  assert.deepEqual(e, {
    id: 'e1',
    type: 'effect',
    name: '',
    visible: true,
    shared: true,
    locked: true,
    kind: 'arcane',
    shape: { type: 'circle', x: 300, y: 400, r: 120 },
    feather: 0.25,
    color: '#7c4dff',
    density: 0.6,
    speed: 0.4,
  });
  // Junk geometry falls back field by field through the Effect core, and an
  // unknown shape coerces to a circle (circle/rect/polygon are the wired shapes).
  const junk = normalizeObject({ type: 'effect', kind: 'wildfire', shape: { type: 'sphere' }, color: 'violet' });
  assert.equal(junk.kind, 'arcane');
  assert.equal(junk.shape.type, 'circle');
  assert.equal(junk.color, '#7c4dff');
});

test('a text Object keeps its words, box and formatting through the gate (ticket 04)', () => {
  const t = normalizeObject({
    id: 't1',
    type: 'text',
    text: 'Bree',
    x: 10,
    y: 20,
    w: 300,
    size: 48,
    font: 'cinzel',
    align: 'center',
    bold: true,
    shared: true,
  });
  assert.equal(t.type, 'text');
  assert.equal(t.text, 'Bree');
  assert.deepEqual([t.x, t.y, t.w, t.size], [10, 20, 300, 48]);
  assert.equal(t.font, 'cinzel');
  assert.equal(t.align, 'center');
  assert.equal(t.bold, true);
  assert.equal(t.shared, true);
  assert.equal(t.visible, true);
  assert.equal(t.locked, false);
});

test('an Object keeps the DM’s own name through the gate; junk clears it', () => {
  const named = normalizeObject({ type: 'drawing', name: '  North wall  ' });
  assert.equal(named.name, 'North wall', 'trimmed');
  assert.equal(normalizeObject({ type: 'overlay' }).name, '', 'unnamed by default');
  assert.equal(normalizeObject({ type: 'overlay', name: 42 }).name, '', 'a non-string clears');
  assert.equal(normalizeObject({ type: 'overlay', name: 'x'.repeat(200) }).name.length, 80, 'capped');
});

test('a drawing Object keeps its strokes and style through the gate (ticket 05)', () => {
  const d = normalizeObject({
    id: 'd1',
    type: 'drawing',
    strokes: [[{ x: 0, y: 0 }, { x: 50, y: 20 }]],
    color: '#aabbcc',
    thickness: 8,
    rotation: 45,
  });
  assert.equal(d.type, 'drawing');
  assert.deepEqual(d.strokes, [[{ x: 0, y: 0 }, { x: 50, y: 20 }]]);
  assert.deepEqual([d.color, d.thickness, d.rotation], ['#aabbcc', 8, 45]);
  assert.equal(d.shared, false, 'a new Drawing defaults not-shared');
  assert.equal(d.visible, true);
  assert.equal(d.locked, false);
});

// --- the Fog layer marker ----------------------------------------------------

test('the Fog marker is a bare layer row — no Object axes', () => {
  assert.deepEqual(fogLayer(), { id: FOG_LAYER_ID, type: 'fog' });
  assert.deepEqual(normalizeObject({ type: 'fog', visible: false, shared: true }), fogLayer());
});

test('isFogLayer spots the marker and nothing else', () => {
  assert.ok(isFogLayer(fogLayer()));
  assert.ok(isFogLayer({ id: 'fog' }));
  assert.ok(!isFogLayer({ id: 'o1', type: 'overlay' }));
  assert.ok(!isFogLayer(null));
});

test('fogIndex finds the marker; a stack without one treats Fog as on top', () => {
  const objects = [{ id: 'a', type: 'overlay' }, fogLayer(), { id: 'b', type: 'measurement' }];
  assert.equal(fogIndex(objects), 1);
  assert.equal(fogIndex([{ id: 'a' }, { id: 'b' }]), 2);
  assert.equal(fogIndex([]), 0);
});

// --- migration ---------------------------------------------------------------

test('a legacy scene migrates overlays[] to objects[] as shared overlays under Fog', () => {
  const scene = {
    id: 's1',
    name: 'Cave',
    overlays: [
      { id: 'a', file: 'a.png', x: 0, y: 0, w: 100, h: 100, visible: true },
      { id: 'b', file: 'b.png', x: 5, y: 5, w: 50, h: 50, visible: false, locked: true },
    ],
  };
  const next = migrateSceneObjects(scene);
  assert.equal('overlays' in next, false, 'the old array is gone');
  assert.deepEqual(
    next.objects.map((o) => o.id),
    ['a', 'b', FOG_LAYER_ID],
    'z-order preserved, Fog marker on top (the old fixed slot)',
  );
  const [a, b] = next.objects;
  assert.equal(a.type, 'overlay');
  assert.equal(a.shared, true, 'existing overlays stay on the players’ screen');
  assert.equal(b.shared, true);
  assert.equal(b.visible, false, 'play state survives the migration');
  assert.equal(b.locked, true);
});

test('a scene with no overlays migrates to just the Fog marker', () => {
  const next = migrateSceneObjects({ id: 's1', name: 'Bare' });
  assert.deepEqual(next.objects, [fogLayer()]);
});

test('migration defaults Player Vision off and preserves an explicit on (ADR-0013)', () => {
  // A pre-Tokens scene has no playerVision field — it must read as off, so the
  // Scene renders exactly as it did before this feature.
  assert.equal(migrateSceneObjects({ id: 's1', name: 'Old' }).playerVision, false);
  // An explicit true survives; any junk reads as off.
  assert.equal(migrateSceneObjects({ id: 's2', playerVision: true }).playerVision, true);
  assert.equal(migrateSceneObjects({ id: 's3', playerVision: 'yes' }).playerVision, false);
});

test('migration is idempotent and repairs a missing Fog marker', () => {
  const once = migrateSceneObjects({
    id: 's1',
    overlays: [{ id: 'a', file: 'a.png', x: 0, y: 0, w: 100, h: 100 }],
  });
  const twice = migrateSceneObjects(once);
  assert.deepEqual(twice, once);

  const repaired = migrateSceneObjects({ id: 's2', objects: [{ id: 'a', type: 'overlay', file: 'a.png' }] });
  assert.equal(fogIndex(repaired.objects), 1, 'Fog marker re-added on top');
  assert.equal(repaired.objects.length, 2);
});

test('migration keeps a single Fog marker even if the stack somehow has two', () => {
  const next = migrateSceneObjects({ id: 's1', objects: [fogLayer(), { id: 'a', type: 'overlay', file: 'a.png' }, fogLayer()] });
  assert.equal(next.objects.filter(isFogLayer).length, 1);
  assert.equal(fogIndex(next.objects), 0, 'the first marker keeps its slot');
});

test('migrateLibrary walks every scene and leaves the rest of the state alone', () => {
  const state = {
    campaigns: [
      {
        id: 'c1',
        name: 'C',
        scenes: [{ id: 's1', name: 'S', overlays: [{ id: 'a', file: 'a.png', x: 0, y: 0, w: 10, h: 10 }] }],
      },
    ],
    presentedSceneId: 's1',
    customColors: ['#aabbcc'],
    rev: 7,
  };
  const next = migrateLibrary(state);
  assert.equal(next.presentedSceneId, 's1');
  assert.deepEqual(next.customColors, ['#aabbcc']);
  assert.equal(next.rev, 7);
  assert.equal(next.campaigns[0].scenes[0].objects.length, 2);
  assert.equal('overlays' in next.campaigns[0].scenes[0], false);
});

// --- objectListRows / rowDropToStackIndex ------------------------------------

test('objectListRows shows the stack front-first (top of the list = front)', () => {
  const objects = [
    { id: 'a', type: 'overlay', file: 'a.png' },
    fogLayer(),
    { id: 'b', type: 'measurement', shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
  ];
  const rows = objectListRows(objects);
  assert.deepEqual(
    rows.map((r) => r.entry.id),
    ['b', FOG_LAYER_ID, 'a'],
    'display order is the stack reversed',
  );
  assert.deepEqual(
    rows.map((r) => r.stackIndex),
    [2, 1, 0],
    'each row keeps the stack index object/reorder speaks',
  );
});

test('objectListRows tolerates a missing stack', () => {
  assert.deepEqual(objectListRows(undefined), []);
});

test('rowDropToStackIndex maps a drop position back to a stack index', () => {
  const objects = [
    { id: 'a', type: 'overlay', file: 'a.png' },
    fogLayer(),
    { id: 'b', type: 'overlay', file: 'b.png' },
  ];
  // Dropped at the top of the list → front of the stack (the last slot).
  assert.equal(rowDropToStackIndex(objects, 0), 2);
  // Dropped at the bottom → the very back.
  assert.equal(rowDropToStackIndex(objects, 2), 0);
  // A drop below every row still clamps to the back of the stack.
  assert.equal(rowDropToStackIndex(objects, 99), 0);
});

// --- visibleObjectRows / objectListDropTarget (ticket 06: list drag) ---------

// Stack back→front: A, G(children [m1,m2]), B, fog. Display (front-first):
// fog, B, G, m1, m2, A.
function stackWithGroup() {
  return [
    { id: 'A', type: 'overlay', file: 'a.png' },
    { id: 'G', type: 'group', children: [
      { id: 'm1', type: 'light', x: 0, y: 0 },
      { id: 'm2', type: 'light', x: 1, y: 1 },
    ] },
    { id: 'B', type: 'overlay', file: 'b.png' },
    fogLayer(),
  ];
}

test('visibleObjectRows lays out a Group with its children in place', () => {
  const rows = visibleObjectRows(stackWithGroup());
  assert.deepEqual(rows, [
    { id: FOG_LAYER_ID, kind: 'top' },
    { id: 'B', kind: 'top' },
    { id: 'G', kind: 'group' },
    { id: 'm1', kind: 'child', groupId: 'G', childIndex: 0 },
    { id: 'm2', kind: 'child', groupId: 'G', childIndex: 1 },
    { id: 'A', kind: 'top' },
  ]);
});

test('a collapsed Group folds its children out of the visible rows', () => {
  const rows = visibleObjectRows(stackWithGroup(), new Set(['G']));
  assert.deepEqual(rows.map((r) => r.id), [FOG_LAYER_ID, 'B', 'G', 'A']);
});

test('dragging a loose Object onto a Group’s children drops it inside at that index', () => {
  // Display with A lifted: fog, B, G, m1, m2. Dropping A before m2 (rowIndex 4)
  // lands it into G at child index 1.
  const target = objectListDropTarget(stackWithGroup(), new Set(), 'A', 4);
  assert.deepEqual(target, { toGroupId: 'G', toIndex: 1 });
  // Dropping right after the Group row (before m1, rowIndex 3) is index 0 inside.
  assert.deepEqual(objectListDropTarget(stackWithGroup(), new Set(), 'A', 3), { toGroupId: 'G', toIndex: 0 });
});

test('dragging a member out to a top-level slot splices it into the main stack', () => {
  // Display with m1 lifted: fog, B, G, m2, A. Dropping m1 before B (rowIndex 1)
  // is a drag-out to the main stack just above B.
  const objects = stackWithGroup();
  const target = objectListDropTarget(objects, new Set(), 'm1', 1);
  // Remaining top-level with m1 (a member, so top-level unchanged): [A,G,B,fog].
  // Before B → stack index of B (2) + 1 = 3.
  assert.deepEqual(target, { toGroupId: null, toIndex: 3 });
});

test('dragging a top-level Object among top-level rows is a plain reorder', () => {
  // Display with B lifted: fog, G, m1, m2, A. Dropping B before A (rowIndex 4).
  const objects = stackWithGroup();
  const target = objectListDropTarget(objects, new Set(), 'B', 4);
  // Remaining [A,G,fog]; before A → A's index (0) + 1 = 1.
  assert.deepEqual(target, { reorder: 1 });
});

test('a drop past the last row lands at the back of the stack', () => {
  const objects = stackWithGroup();
  // rowIndex beyond the visible rows → top-level, back of the stack (index 0).
  assert.deepEqual(objectListDropTarget(objects, new Set(), 'B', 99), { reorder: 0 });
});

test('a Group can never nest, and Fog never joins a Group (one level, ADR-0011)', () => {
  const objects = stackWithGroup();
  // Display with G lifted: fog, B, m1, m2, A. A drop before a child row (m2 at
  // rowIndex 3) would land G inside a Group — refused.
  assert.equal(objectListDropTarget(objects, new Set(), 'G', 3), null);
  // Display with fog lifted: B, G, m1, m2, A. A drop before m2 (rowIndex 3)
  // would put Fog inside a Group — refused.
  assert.equal(objectListDropTarget(objects, new Set(), FOG_LAYER_ID, 3), null);
});

test('objectListDropTarget returns null for an unknown drag id', () => {
  assert.equal(objectListDropTarget(stackWithGroup(), new Set(), 'ghost', 0), null);
});

test('a multi-select drag of two top-level rows resolves to one object/move block', () => {
  // Display front-first: fog, B, G, m1, m2, A. Drag {A, B} (both top-level).
  // Rows with A and B lifted: fog, G, m1, m2. Drop before G's first child (m1,
  // rowIndex 2) → into G at child index 0. A multi-drag is always object/move.
  const objects = stackWithGroup();
  const target = objectListDropTarget(objects, new Set(), new Set(['A', 'B']), 2);
  assert.deepEqual(target, { toGroupId: 'G', toIndex: 0 });
});

test('a multi-select drag of top-level rows to a top slot is a move, not a reorder', () => {
  // Rows with A and B lifted: fog, G, m1, m2. Drop before G (rowIndex 1).
  // remaining top-level = [G, fog]; before G → G's index (0) + 1 = 1.
  const objects = stackWithGroup();
  const target = objectListDropTarget(objects, new Set(), new Set(['A', 'B']), 1);
  assert.deepEqual(target, { toGroupId: null, toIndex: 1 });
});

test('a multi-select drag refuses the whole block when it holds a Group or Fog', () => {
  // Rows with A and G lifted: fog, B, m1, m2. A drop before a child (m2, rowIndex 3)
  // would nest the Group G — refused whole.
  const objects = stackWithGroup();
  assert.equal(objectListDropTarget(objects, new Set(), new Set(['A', 'G']), 3), null);
  // Fog in the batch, dropped before a child, is refused the same way.
  assert.equal(objectListDropTarget(objects, new Set(), new Set(['A', FOG_LAYER_ID]), 3), null);
});

test('a multi-select drag returns null when any dragged id is unknown', () => {
  assert.equal(objectListDropTarget(stackWithGroup(), new Set(), new Set(['A', 'ghost']), 0), null);
});

test('a cross-fog drop re-parents the Object above the Fog marker', () => {
  // Stack [a, fog, b] displays [b, fog, a]; dragging a to the top of the list
  // must land it at stack index 2 — above fog, so the Viewer no longer occludes it.
  const objects = [
    { id: 'a', type: 'overlay', file: 'a.png' },
    fogLayer(),
    { id: 'b', type: 'overlay', file: 'b.png' },
  ];
  const toIndex = rowDropToStackIndex(objects, 0);
  assert.equal(toIndex, 2);
  assert.ok(toIndex > fogIndex(objects), 'the target slot sits above the Fog marker');
});
