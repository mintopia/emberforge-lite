// Seam A — the pure Drawing core: the normalise gate for a Drawing Object's
// strokes, the RDP simplify pass that trims captured points before they
// persist, the smoothed SVG path, the thickness-padded bounding box, and the
// corner resize that scales the path and thickness together (ticket 05).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeDrawing,
  simplifyStroke,
  strokePathD,
  drawingRect,
  translateDrawing,
  resizeDrawing,
  drawingSvg,
  DEFAULT_DRAWING_COLOR,
} from '../public/drawing.js';

// A one-stroke Drawing with trivially predictable geometry.
function lineDrawing(overrides = {}) {
  return normalizeDrawing({
    strokes: [[{ x: 10, y: 10 }, { x: 110, y: 10 }]],
    color: '#123456',
    thickness: 10,
    ...overrides,
  });
}

// --- normalizeDrawing --------------------------------------------------------

test('normalizeDrawing defaults an empty input', () => {
  const d = normalizeDrawing({});
  assert.deepEqual(d.strokes, []);
  assert.equal(d.color, DEFAULT_DRAWING_COLOR);
  assert.equal(d.thickness, 6);
  assert.equal(d.rotation, 0);
});

test('normalizeDrawing drops junk points and too-short strokes', () => {
  const d = normalizeDrawing({
    strokes: [
      [{ x: 0, y: 0 }, { x: NaN, y: 5 }, { x: 10, y: 10 }],
      [{ x: 3, y: 3 }], // one good point is not a stroke
      'junk',
      [{ x: 1, y: 1 }, { x: 2, y: 2 }],
    ],
  });
  assert.deepEqual(d.strokes, [
    [{ x: 0, y: 0 }, { x: 10, y: 10 }],
    [{ x: 1, y: 1 }, { x: 2, y: 2 }],
  ]);
});

test('normalizeDrawing rounds point coordinates to 0.01 px', () => {
  const d = normalizeDrawing({ strokes: [[{ x: 1.23456, y: 2.98765 }, { x: 3, y: 4 }]] });
  assert.deepEqual(d.strokes[0][0], { x: 1.23, y: 2.99 });
});

test('normalizeDrawing clamps colour, thickness and rotation', () => {
  const d = normalizeDrawing({ color: 'chartreuse', thickness: 0, rotation: 725 });
  assert.equal(d.color, DEFAULT_DRAWING_COLOR);
  assert.equal(d.thickness, 1); // the minimum — ink stays visible
  assert.equal(d.rotation, 5); // wrapped into [0, 360)
});

// --- simplifyStroke ----------------------------------------------------------

test('simplifyStroke removes collinear points but keeps endpoints', () => {
  const pts = Array.from({ length: 11 }, (_, i) => ({ x: i * 10, y: 0 }));
  assert.deepEqual(simplifyStroke(pts, 1), [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
});

test('simplifyStroke keeps a corner that strays beyond epsilon', () => {
  const pts = [{ x: 0, y: 0 }, { x: 50, y: 40 }, { x: 100, y: 0 }];
  assert.deepEqual(simplifyStroke(pts, 1), pts);
});

test('simplifyStroke drops a wiggle within epsilon', () => {
  const pts = [{ x: 0, y: 0 }, { x: 50, y: 0.5 }, { x: 100, y: 0 }];
  assert.deepEqual(simplifyStroke(pts, 1), [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
});

test('simplifyStroke passes short runs through untouched', () => {
  const two = [{ x: 0, y: 0 }, { x: 5, y: 5 }];
  assert.deepEqual(simplifyStroke(two, 1), two);
  assert.deepEqual(simplifyStroke([], 1), []);
});

// --- strokePathD -------------------------------------------------------------

test('strokePathD draws two points as a straight line', () => {
  assert.equal(strokePathD([{ x: 0, y: 0 }, { x: 10, y: 0 }]), 'M 0 0 L 10 0');
});

test('strokePathD smooths longer runs through segment midpoints', () => {
  const d = strokePathD([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }]);
  // Q through the interior point toward the midpoint of its outgoing segment,
  // then a line to the final point.
  assert.equal(d, 'M 0 0 Q 10 10 15 5 L 20 0');
});

test('strokePathD yields nothing for fewer than two points', () => {
  assert.equal(strokePathD([{ x: 1, y: 1 }]), '');
  assert.equal(strokePathD([]), '');
});

// --- drawingRect -------------------------------------------------------------

test('drawingRect pads the point extent by half the thickness', () => {
  const r = drawingRect(lineDrawing());
  assert.deepEqual(r, { x: 5, y: 5, w: 110, h: 10 });
});

test('drawingRect spans every stroke', () => {
  const r = drawingRect(
    lineDrawing({
      strokes: [
        [{ x: 0, y: 0 }, { x: 10, y: 0 }],
        [{ x: 50, y: 50 }, { x: 60, y: 80 }],
      ],
    }),
  );
  assert.deepEqual(r, { x: -5, y: -5, w: 70, h: 90 });
});

test('drawingRect of a strokeless Drawing is a zero box', () => {
  assert.deepEqual(drawingRect({}), { x: 0, y: 0, w: 0, h: 0 });
});

// --- translateDrawing --------------------------------------------------------

test('translateDrawing slides every point by the delta', () => {
  const { strokes } = translateDrawing(lineDrawing(), 5, -3);
  assert.deepEqual(strokes, [[{ x: 15, y: 7 }, { x: 115, y: 7 }]]);
});

// --- resizeDrawing -----------------------------------------------------------

test('resizeDrawing se-drag scales points and thickness about the nw anchor', () => {
  // Box is x:5..115 (w 110). Dragging se by +110 doubles it.
  const patch = resizeDrawing(lineDrawing(), 'se', 110);
  assert.equal(patch.thickness, 20);
  // Anchor is the box's nw corner (5, 5): each point doubles its offset from it.
  assert.deepEqual(patch.strokes, [[{ x: 15, y: 15 }, { x: 215, y: 15 }]]);
});

test('resizeDrawing follows whichever axis pulls harder — a vertical drag works too', () => {
  // Box is y:5..15 (h 10); dragging se down by +10 doubles it, same as the
  // horizontal double above.
  const patch = resizeDrawing(lineDrawing(), 'se', 0, 10);
  assert.equal(patch.thickness, 20);
  assert.deepEqual(patch.strokes, [[{ x: 15, y: 15 }, { x: 215, y: 15 }]]);
});

test('resizeDrawing nw-drag anchors at the se corner', () => {
  const patch = resizeDrawing(lineDrawing(), 'nw', 55); // shrink by half
  assert.equal(patch.thickness, 5);
  // Anchor (115, 15): offsets halve toward it.
  assert.deepEqual(patch.strokes, [[{ x: 62.5, y: 12.5 }, { x: 112.5, y: 12.5 }]]);
});

test('resizeDrawing keeps the padded box scaling exactly about the anchor', () => {
  const d = lineDrawing({ strokes: [[{ x: 20, y: 30 }, { x: 80, y: 90 }]] });
  const r = drawingRect(d);
  const patch = resizeDrawing(d, 'se', r.w); // double
  const r2 = drawingRect({ ...d, ...patch });
  assert.deepEqual(r2, { x: r.x, y: r.y, w: r.w * 2, h: r.h * 2 });
});

test('resizeDrawing clamps so the span and thickness cannot collapse', () => {
  const patch = resizeDrawing(lineDrawing(), 'se', -100000);
  const r = drawingRect({ ...lineDrawing(), ...patch });
  assert.ok(r.w >= 8 - 1e-9); // MIN_DRAWING_SPAN
  assert.ok(patch.thickness >= 1);
});

test('resizeDrawing of a strokeless Drawing is a no-op', () => {
  const patch = resizeDrawing({}, 'se', 50);
  assert.deepEqual(patch.strokes, []);
  assert.equal(patch.thickness, 6);
});

// --- drawingSvg --------------------------------------------------------------

test('drawingSvg strokes every path in the colour and thickness', () => {
  const svg = drawingSvg(lineDrawing({ id: 'd1' }), 'is-selected');
  assert.match(svg, /class="drawing-object is-selected"/);
  assert.match(svg, /data-drawing-id="d1"/);
  assert.match(svg, /stroke="#123456"/);
  assert.match(svg, /stroke-width="10"/);
  assert.match(svg, /fill="none"/);
  assert.match(svg, /<path d="M 10 10 L 110 10" \/>/);
});

test('drawingSvg spins about the padded box centre when rotated', () => {
  const svg = drawingSvg(lineDrawing({ rotation: 90 }));
  // Box x:5..115, y:5..15 → centre (60, 10).
  assert.match(svg, /transform="rotate\(90 60 10\)"/);
});

test('drawingSvg with no rotation carries no transform', () => {
  assert.ok(!drawingSvg(lineDrawing()).includes('transform'));
});
