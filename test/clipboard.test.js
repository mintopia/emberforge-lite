// Seam A — the pure copy/paste clipboard core (ticket 03). No DOM, no network,
// no navigator.clipboard: just the shape of a copied payload (a snapshot of the
// selected Objects, stripped of ids, keeping every state axis except lock) and
// the translation a paste applies so the payload's bounding-box centre lands on
// the paste anchor with fresh ids, always unlocked, on top of the stack.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { copyPayload, pastePayload } from '../public/clipboard.js';

// A stand-in id minter that hands out stable, distinct ids so a test can assert
// on them — the store's own injectable-newId idiom.
function idMinter() {
  let n = 0;
  return () => `paste-${++n}`;
}

// --- copyPayload -------------------------------------------------------------

test('copying one Object snapshots it without an id, keeping its state axes', () => {
  const light = {
    id: 'src-1',
    type: 'light',
    name: 'Torch',
    visible: false,
    shared: false,
    locked: true,
    x: 100,
    y: 200,
    color: '#ffcc88',
    intensity: 0.8,
    radius: 300,
    falloff: 0.5,
    lit: false,
  };
  const payload = copyPayload([light]);
  assert.equal(payload.items.length, 1);
  const snap = payload.items[0];
  assert.equal(snap.id, undefined, 'the snapshot carries no id — paste mints fresh ones');
  assert.equal(snap.visible, false, 'Hidden is copied');
  assert.equal(snap.shared, false, 'DM-only is copied');
  assert.equal(snap.lit, false, 'Light Off is copied');
  assert.equal(snap.name, 'Torch', 'the DM label rides along');
  // The bbox centre of a single Light is its point.
  assert.deepEqual(payload.center, { x: 100, y: 200 });
});

test('copying nothing yields nothing to paste', () => {
  assert.equal(copyPayload([]), null);
  assert.equal(copyPayload(null), null);
});

test('the copied payload is a snapshot — later edits to the source do not leak in', () => {
  const src = { id: 's', type: 'light', x: 0, y: 0, lit: true };
  const payload = copyPayload([src]);
  src.lit = false;
  src.x = 999;
  assert.equal(payload.items[0].lit, true, 'the payload froze the state at copy time');
  assert.equal(payload.items[0].x, 0);
});

test('a multi-object copy anchors the payload centre on the combined bounding box', () => {
  const a = { id: 'a', type: 'light', x: 0, y: 0 };
  const b = { id: 'b', type: 'light', x: 100, y: 40 };
  const payload = copyPayload([a, b]);
  assert.equal(payload.items.length, 2);
  // Combined bbox is [0,0]..[100,40]; its centre is (50, 20).
  assert.deepEqual(payload.center, { x: 50, y: 20 });
});

// --- pastePayload ------------------------------------------------------------

test('pasting places the payload centre on the anchor and mints fresh ids, always unlocked', () => {
  const src = {
    id: 'src',
    type: 'light',
    locked: true,
    visible: false,
    x: 100,
    y: 200,
  };
  const payload = copyPayload([src]);
  const out = pastePayload(payload, { x: 500, y: 600 }, idMinter());
  assert.equal(out.length, 1);
  const o = out[0];
  assert.equal(o.id, 'paste-1', 'a fresh id is minted');
  assert.equal(o.locked, false, 'a paste always arrives unlocked, whatever the copy held');
  assert.equal(o.visible, false, 'every other state axis survives the round trip');
  // The single Light was the whole bbox, so its point lands on the anchor.
  assert.deepEqual({ x: o.x, y: o.y }, { x: 500, y: 600 });
});

test('a multi-object paste keeps the members\' relative layout', () => {
  const a = { id: 'a', type: 'light', x: 0, y: 0 };
  const b = { id: 'b', type: 'light', x: 100, y: 40 };
  const payload = copyPayload([a, b]); // centre (50, 20)
  const out = pastePayload(payload, { x: 1050, y: 1020 }, idMinter());
  // Centre moves by (+1000, +1000); each member shifts by the same delta.
  assert.deepEqual({ x: out[0].x, y: out[0].y }, { x: 1000, y: 1000 });
  assert.deepEqual({ x: out[1].x, y: out[1].y }, { x: 1100, y: 1040 });
  // The two ids are distinct and fresh.
  assert.notEqual(out[0].id, out[1].id);
});

test('pasting translates every Object type by the same delta', () => {
  const items = [
    { id: 'ov', type: 'overlay', file: 'x.png', mime: 'image/png', x: 10, y: 10, w: 20, h: 20 },
    { id: 'tx', type: 'text', text: 'hi', x: 30, y: 30, w: 100 },
    { id: 'dr', type: 'drawing', strokes: [[{ x: 5, y: 5 }, { x: 15, y: 25 }]] },
    { id: 'me', type: 'measurement', shape: 'ruler', origin: { x: 0, y: 0 }, end: { x: 40, y: 0 } },
    { id: 'wl', type: 'wall', points: [{ x: 0, y: 0 }, { x: 60, y: 0 }] },
    { id: 'dm', type: 'door', points: [{ x: 0, y: 50 }, { x: 40, y: 50 }] },
  ];
  const payload = copyPayload(items);
  const c = payload.center;
  const anchor = { x: c.x + 200, y: c.y - 100 }; // delta (+200, -100)
  const out = pastePayload(payload, anchor, idMinter());
  const byType = Object.fromEntries(out.map((o) => [o.type, o]));

  assert.deepEqual({ x: byType.overlay.x, y: byType.overlay.y }, { x: 210, y: -90 });
  assert.deepEqual({ x: byType.text.x, y: byType.text.y }, { x: 230, y: -70 });
  assert.deepEqual(byType.drawing.strokes, [[{ x: 205, y: -95 }, { x: 215, y: -75 }]]);
  assert.deepEqual(byType.measurement.origin, { x: 200, y: -100 });
  assert.deepEqual(byType.measurement.end, { x: 240, y: -100 });
  assert.deepEqual(byType.wall.points, [{ x: 200, y: -100 }, { x: 260, y: -100 }]);
  assert.deepEqual(byType.door.points, [{ x: 200, y: -50 }, { x: 240, y: -50 }]);
});

test('pasting a Group translates every member by the same delta (ADR-0011)', () => {
  // A Group is copied whole (ticket 06): its footprint is its members' union, so
  // the paste re-anchors the whole unit and each child slides by the same delta.
  const group = {
    id: 'g',
    type: 'group',
    name: 'Camp',
    children: [
      { id: 'l', type: 'light', x: 0, y: 0 },
      { id: 'ov', type: 'overlay', file: 'x.png', mime: 'image/png', x: 100, y: 40, w: 20, h: 20 },
    ],
  };
  const payload = copyPayload([group]);
  // Members' union is (0,0)..(120,60); centre (60, 30).
  assert.deepEqual(payload.center, { x: 60, y: 30 });
  const out = pastePayload(payload, { x: 1060, y: 1030 }, idMinter()); // delta (+1000, +1000)
  assert.equal(out.length, 1, 'a Group pastes as one top-level Object');
  const g = out[0];
  assert.equal(g.type, 'group');
  assert.equal(g.locked, false, 'the pasted Group arrives unlocked');
  assert.equal(g.name, 'Camp', 'the Group label rides along');
  assert.deepEqual({ x: g.children[0].x, y: g.children[0].y }, { x: 1000, y: 1000 }, 'the Light child shifts by the delta');
  assert.deepEqual({ x: g.children[1].x, y: g.children[1].y }, { x: 1100, y: 1040 }, 'the overlay child shifts by the same delta');
});

test('an overlay paste keeps its size, spin and opacity — only its position shifts', () => {
  const src = {
    id: 'ov',
    type: 'overlay',
    file: 'x.png',
    mime: 'image/png',
    x: 0,
    y: 0,
    w: 80,
    h: 60,
    rotation: 90,
    opacity: 0.5,
  };
  const payload = copyPayload([src]); // centre (40, 30)
  const out = pastePayload(payload, { x: 540, y: 530 }, idMinter());
  const o = out[0];
  assert.deepEqual([o.w, o.h, o.rotation, o.opacity], [80, 60, 90, 0.5]);
  assert.deepEqual({ x: o.x, y: o.y }, { x: 500, y: 500 });
});

test('pasting a null or empty payload yields nothing', () => {
  assert.deepEqual(pastePayload(null, { x: 0, y: 0 }, idMinter()), []);
  assert.deepEqual(pastePayload({ items: [], center: null }, { x: 0, y: 0 }, idMinter()), []);
});
