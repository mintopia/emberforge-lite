// Seam A — the pure Text core: the normalise gate for a Text Object's geometry,
// the deterministic word wrap both windows share, the derived (auto-fit) box
// height, the corner-scales-the-font / edge-sets-the-wrap-width resize, and the
// SVG render string (ticket 04).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeText,
  measureTextWidth,
  wrapText,
  textHeight,
  textRect,
  resizeText,
  textSvg,
  TEXT_FONTS,
  TEXT_ALIGNS,
  TEXT_LINE_HEIGHT,
  DEFAULT_TEXT_FONT,
} from '../public/text.js';

// A Text whose metrics are trivially predictable: the mono face advances every
// glyph by the same fraction of the font size, so widths are exact in tests.
function monoText(overrides = {}) {
  return normalizeText({ text: 'aa bb cc', x: 0, y: 0, w: 400, size: 20, font: 'mono', ...overrides });
}

// --- normalizeText -----------------------------------------------------------

test('junk input coerces to a sane empty Text', () => {
  const t = normalizeText(null);
  assert.equal(t.text, '');
  assert.equal(t.font, DEFAULT_TEXT_FONT);
  assert.equal(t.align, 'left');
  assert.equal(t.bold, false);
  assert.equal(t.rotation, 0);
  assert.equal(t.outlineWidth, 0);
  assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y));
  assert.ok(t.w > 0 && t.size > 0);
});

test('the gate clamps and falls back field by field', () => {
  const t = normalizeText({
    text: 42, // non-string stringifies
    x: 'x',
    w: 1, // below the minimum box width
    size: 0, // below the minimum font size
    font: 'comic-sans', // unknown → default
    fill: 'red', // not a 6-digit hex → default
    outlineColor: '#GGGGGG',
    outlineWidth: -3,
    align: 'justify',
    bold: 1,
    rotation: -90,
  });
  assert.equal(t.text, '42');
  assert.equal(t.x, 0);
  assert.ok(t.w >= 24, 'box width clamps to a grabbable minimum');
  assert.ok(t.size >= 6, 'font size clamps to a legible minimum');
  assert.equal(t.font, DEFAULT_TEXT_FONT);
  assert.match(t.fill, /^#[0-9a-f]{6}$/);
  assert.match(t.outlineColor, /^#[0-9a-f]{6}$/);
  assert.equal(t.outlineWidth, 0);
  assert.equal(t.align, 'left');
  assert.equal(t.bold, false, 'bold only switches on an explicit true');
  assert.equal(t.rotation, 270, 'rotation wraps into [0, 360) like every Object');
});

test('valid formatting passes through the gate untouched', () => {
  const t = normalizeText({
    text: 'The Prancing Pony',
    x: 10,
    y: 20,
    w: 300,
    size: 48,
    font: 'blackletter',
    fill: '#AABB00',
    outlineColor: '#112233',
    outlineWidth: 4,
    align: 'center',
    bold: true,
    rotation: 30,
  });
  assert.equal(t.font, 'blackletter');
  assert.equal(t.fill, '#aabb00', 'hex normalises lowercase');
  assert.equal(t.outlineWidth, 4);
  assert.equal(t.align, 'center');
  assert.equal(t.bold, true);
  assert.equal(t.rotation, 30);
});

test('the font registry carries the bundled three plus themed display faces', () => {
  const ids = TEXT_FONTS.map((f) => f.id);
  assert.ok(ids.length >= 5, 'bundled three + at least two themed faces');
  assert.ok(ids.includes(DEFAULT_TEXT_FONT));
  for (const f of TEXT_FONTS) assert.ok(f.family && f.label, `${f.id} names a family and a label`);
  assert.deepEqual(TEXT_ALIGNS, ['left', 'center', 'right']);
});

// --- wrap --------------------------------------------------------------------

test('text that fits the box stays one line', () => {
  const t = monoText({ text: 'aa bb', w: 400 });
  assert.deepEqual(wrapText(t), ['aa bb']);
});

test('the greedy wrap breaks at the wrap width', () => {
  const t = monoText();
  // Size the box to fit exactly two words plus the joining space, so the third
  // word (which would overflow) starts the next line.
  const w = measureTextWidth('aa bb', t.size, t.font, t.bold);
  const wrapped = wrapText({ ...t, w });
  assert.deepEqual(wrapped, ['aa bb', 'cc']);
});

test('explicit newlines are hard breaks; blank lines survive', () => {
  const t = monoText({ text: 'aa\n\nbb', w: 400 });
  assert.deepEqual(wrapText(t), ['aa', '', 'bb']);
});

test('a word wider than the box hard-breaks instead of overflowing', () => {
  const t = monoText({ text: 'aaaaaa' });
  const w = measureTextWidth('aaa', t.size, t.font, t.bold);
  const lines = wrapText({ ...t, w });
  assert.ok(lines.length > 1, 'the overlong word split');
  assert.equal(lines.join(''), 'aaaaaa', 'no characters lost');
  for (const line of lines) {
    assert.ok(measureTextWidth(line, t.size, t.font, t.bold) <= w + 1e-9);
  }
});

test('empty text still occupies one line (the box never vanishes)', () => {
  assert.deepEqual(wrapText(monoText({ text: '' })), ['']);
});

// --- derived height ----------------------------------------------------------

test('the box height auto-fits: lines × font size × line height', () => {
  const t = monoText({ text: 'aa\nbb\ncc' });
  assert.equal(textHeight(t), 3 * t.size * TEXT_LINE_HEIGHT);
  const r = textRect(t);
  assert.deepEqual(r, { x: t.x, y: t.y, w: t.w, h: textHeight(t) });
});

// --- resize ------------------------------------------------------------------

test('a se corner drag scales the font with the box, anchored at the nw corner', () => {
  const t = monoText({ x: 100, y: 50, w: 200, size: 20 });
  const next = resizeText(t, 'se', 100, 0); // +100 → 1.5× wider
  assert.equal(next.w, 300);
  assert.equal(next.size, 30, 'the font scales by the same factor');
  assert.equal(next.x, 100, 'nw corner anchored');
  assert.equal(next.y, 50);
});

test('a nw corner drag anchors the se corner (box bottom included)', () => {
  const t = monoText({ x: 100, y: 50, w: 200, size: 20, text: 'aa\nbb' });
  const h = textHeight(t);
  const next = resizeText(t, 'nw', 100, 0); // drag right → shrink to half
  assert.equal(next.w, 100);
  assert.equal(next.size, 10);
  assert.equal(next.x, 200, 'right edge anchored');
  const nextH = textHeight({ ...t, ...next });
  assert.ok(Math.abs(next.y + nextH - (t.y + h)) < 1e-9, 'bottom edge anchored');
});

test('a corner scale keeps the same line breaks (wrap scales with the font)', () => {
  const t = monoText({ text: 'aa bb cc dd ee', w: measureTextWidth('aa bb', 20, 'mono', false) });
  const before = wrapText(t);
  assert.ok(before.length > 1, 'the fixture actually wraps');
  const next = { ...t, ...resizeText(t, 'se', 150, 0) };
  assert.deepEqual(wrapText(next), before);
});

test('side edges set the wrap width only — the font never changes', () => {
  const t = monoText({ x: 100, y: 50, w: 200, size: 20 });
  const e = resizeText(t, 'e', 50, 0);
  assert.deepEqual(e, { x: 100, y: 50, w: 250, size: 20 });
  const w = resizeText(t, 'w', 50, 0); // dragging the left edge right shrinks
  assert.deepEqual(w, { x: 150, y: 50, w: 150, size: 20 });
});

test('resize clamps: the box and font never collapse', () => {
  const t = monoText({ w: 100, size: 20 });
  const corner = resizeText(t, 'se', -1000, 0);
  assert.ok(corner.w >= 24 && corner.size >= 6);
  const edge = resizeText(t, 'w', 1000, 0);
  assert.ok(edge.w >= 24);
  assert.equal(edge.size, 20);
});

// --- SVG render --------------------------------------------------------------

test('textSvg renders one tspan per wrapped line in the chosen face', () => {
  const t = monoText({ text: 'aa\nbb' });
  const svg = textSvg(t);
  assert.equal((svg.match(/<tspan/g) ?? []).length, 2);
  assert.ok(svg.includes('JetBrains Mono'), 'the font id resolves to its family');
  assert.ok(svg.includes(`font-size="${t.size}"`));
  assert.ok(svg.includes(`data-text-id="${t.id ?? ''}"`));
});

test('alignment moves the anchor: left/center/right of the box', () => {
  const t = monoText({ x: 100, w: 200 });
  assert.ok(textSvg({ ...t, align: 'left' }).includes('text-anchor="start"'));
  const c = textSvg({ ...t, align: 'center' });
  assert.ok(c.includes('text-anchor="middle"') && c.includes('x="200"'), 'anchored at the box centre');
  const r = textSvg({ ...t, align: 'right' });
  assert.ok(r.includes('text-anchor="end"') && r.includes('x="300"'), 'anchored at the box right');
});

test('the outline renders only when it has width, painted under the fill', () => {
  const none = textSvg(monoText({ outlineWidth: 0 }));
  assert.ok(!none.includes('stroke='), 'no outline attributes at width 0');
  const some = textSvg(monoText({ outlineColor: '#112233', outlineWidth: 3 }));
  assert.ok(some.includes('stroke="#112233"'));
  assert.ok(some.includes('stroke-width="3"'));
  assert.ok(some.includes('paint-order="stroke"'), 'outline sits under the letterforms');
});

test('a rotation renders as a spin about the derived box centre', () => {
  const t = monoText({ x: 0, y: 0, w: 200, rotation: 90 });
  const h = textHeight(t);
  const svg = textSvg(t);
  assert.ok(svg.includes(`transform="rotate(90 100 ${h / 2})"`));
  assert.ok(!textSvg({ ...t, rotation: 0 }).includes('transform='), 'no transform when unrotated');
});

test('opacity defaults to fully opaque, clamps to 0..1, and renders only when set', () => {
  assert.equal(normalizeText({}).opacity, 1);
  assert.equal(normalizeText({ opacity: 0.4 }).opacity, 0.4);
  assert.equal(normalizeText({ opacity: 7 }).opacity, 1);
  assert.equal(normalizeText({ opacity: -2 }).opacity, 0);
  const faded = textSvg(monoText({ opacity: 0.4 }));
  assert.ok(faded.includes('opacity="0.4"'), 'the group carries the opacity');
  assert.ok(faded.includes('--obj-opacity:0.4'), 'and publishes it for the DM dim to multiply');
  assert.ok(!textSvg(monoText({})).includes('opacity='), 'fully opaque stays unmarked');
});

test('bold renders the heavier weight', () => {
  assert.ok(textSvg(monoText({ bold: true })).includes('font-weight="700"'));
  assert.ok(textSvg(monoText({ bold: false })).includes('font-weight="400"'));
});

test('the words are XML-escaped on the way into the markup', () => {
  const svg = textSvg(monoText({ text: '<Bree> & "the" Pony' }));
  assert.ok(svg.includes('&lt;Bree&gt; &amp; &quot;the&quot; Pony'));
  assert.ok(!svg.includes('<Bree>'));
});
