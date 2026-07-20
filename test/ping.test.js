// Seam A — the pure Ping core (public/ping.js).
//
// A Ping is an ephemeral attention marker the DM drops on a Scene-Space point: an
// expanding ring that auto-expires after a couple of seconds and is always shared
// to the Viewer (spec, stories 56-58; ticket 10). These assert the core the ticket
// names as Seam A — the normalization gate, the map-relative ring size, and the
// expanding-ring geometry both views render. Pure functions, no DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizePing, pingRadius, pingSvg, PING_TTL_MS } from '../public/ping.js';

// A 70 px / 5 ft square grid → 14 px per foot: the scale the ring size below reads
// distance through (matches the Grid and Measurement cores' own tests).
const GRID = { type: 'square', cell: 70, feetPerCell: 5 };

// --- normalization ----------------------------------------------------------

test('normalizePing coerces junk coords to the origin, keeping the id', () => {
  const p = normalizePing({ id: 'p1', at: { x: 'x', y: null } });
  assert.equal(p.id, 'p1'); // the id is carried through untouched
  assert.deepEqual(p.at, { x: 0, y: 0 }); // NaN / non-finite coords → 0
});

test('normalizePing fills a missing or junk point with the origin', () => {
  assert.deepEqual(normalizePing({}).at, { x: 0, y: 0 });
  assert.deepEqual(normalizePing(null).at, { x: 0, y: 0 });
  assert.deepEqual(normalizePing({ at: 'nope' }).at, { x: 0, y: 0 });
});

test('normalizePing keeps a valid point exactly', () => {
  assert.deepEqual(normalizePing({ at: { x: 123.5, y: -4 } }).at, { x: 123.5, y: -4 });
});

// --- auto-expire ------------------------------------------------------------

test('a Ping lives for roughly a couple of seconds (spec, story 57)', () => {
  assert.ok(PING_TTL_MS >= 1500 && PING_TTL_MS <= 3000, `TTL ${PING_TTL_MS}ms is ~2s`);
});

// --- map-relative ring size -------------------------------------------------

test('the ring radius is read through the Grid scale so a Ping is map-sized', () => {
  // 10 ft radius at 14 px/ft = 140 px.
  assert.equal(pingRadius(GRID), 140);
});

test('a coarser Grid scale shrinks the ring to match the map', () => {
  // 70 px cells now span 10 ft → 7 px/ft → the same 10 ft radius is 70 px.
  assert.equal(pingRadius({ type: 'square', cell: 70, feetPerCell: 10 }), 70);
});

test('a hex Grid sizes the ring through its across-flats scale', () => {
  // 80 px hex step at 5 ft → 16 px/ft; a 10 ft radius is 160 px.
  assert.equal(pingRadius({ type: 'hex', orientation: 'pointy', cell: 80, feetPerCell: 5 }), 160);
});

test('the ring radius is never zero, so a degenerate Grid still animates', () => {
  assert.ok(pingRadius({ type: 'square', cell: 0, feetPerCell: 5 }) >= 1);
});

// --- geometry ---------------------------------------------------------------

test('pingSvg anchors two expanding rings at the Ping point', () => {
  const svg = pingSvg(GRID, { id: 'p1', at: { x: 800, y: 500 } });
  assert.match(svg, /^<g class="ping"/);
  const rings = svg.match(/class="ping-ring/g) ?? [];
  assert.equal(rings.length, 2, 'two staggered rings expand from the point');
  // every circle is centred on the dropped point
  for (const m of svg.matchAll(/<circle[^>]*cx="([^"]+)" cy="([^"]+)"/g)) {
    assert.equal(m[1], '800');
    assert.equal(m[2], '500');
  }
});

test('pingSvg tags the group with the Ping id so one can be removed alone', () => {
  assert.match(pingSvg(GRID, { id: 'p1', at: { x: 0, y: 0 } }), /<g class="ping" data-ping="p1"/);
});

test('pingSvg carries the fully-expanded radius for the CSS animation to read', () => {
  const svg = pingSvg(GRID, { at: { x: 0, y: 0 } });
  assert.match(svg, /--ping-r:140px/); // matches pingRadius(GRID)
});

test('pingSvg is pure geometry — junk coords fall back to the origin', () => {
  const svg = pingSvg(GRID, { at: { x: NaN, y: NaN } });
  assert.match(svg, /cx="0" cy="0"/);
});
