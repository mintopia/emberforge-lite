// The pure Text core (Seam A). No DOM, no network, no disk — just the geometry
// of a Text Object: a wrap box in Scene Space, the deterministic word wrap that
// fills it, the auto-fit height, the corner-scales-the-font resize, and the SVG
// <text> markup both windows render.
//
// Like the other shape cores this one module is shared by the DM View (which
// places, edits and resizes Text), the Viewer (which renders shared Text
// cropped to the Camera) and the server store (which normalises an inbound
// Text defensively). It lives under public/ so the browser imports it as a
// static asset while the server reaches it by relative path (ADR-0005).
//
// A Text's stored geometry is:
//   { text, x, y, w, size, font, fill, outlineColor, outlineWidth, align,
//     bold, rotation }
// in Scene-Space pixels. `w` is the wrap width; the box height is never stored
// — it auto-fits the wrapped lines (textHeight). SVG <text> doesn't wrap, so
// this core owns the line-breaking: an estimated per-glyph advance drives a
// greedy word wrap that is deterministic and identical in every window (the
// one thing that matters — the DM and the players must see the same lines).
// The estimate is deliberately coarse; the box is a layout guide, not a
// typesetting engine.

import { normalizeRotation } from './measure.js';

// The faces the Text tool offers: the app's bundled three (UI, mono, and the
// wordmark's engraved display face) plus themed display faces sourced as woff2
// into public/fonts/ (see app.css @font-face). `factor` scales the width
// estimate for the face's average glyph; the mono face is exact by definition.
export const TEXT_FONTS = [
  { id: 'hanken', label: 'Hanken Grotesk', family: "'Hanken Grotesk', system-ui, sans-serif", factor: 1.0 },
  { id: 'cinzel', label: 'Cinzel', family: "'Cinzel', serif", factor: 1.3 },
  { id: 'mono', label: 'JetBrains Mono', family: "'JetBrains Mono', ui-monospace, monospace", factor: 1.0 },
  { id: 'medieval', label: 'MedievalSharp', family: "'MedievalSharp', cursive", factor: 1.0 },
  { id: 'blackletter', label: 'Pirata One', family: "'Pirata One', cursive", factor: 0.85 },
  { id: 'fell', label: 'IM Fell English', family: "'IM Fell English', serif", factor: 0.95 },
];

export const TEXT_ALIGNS = ['left', 'center', 'right'];

// Cinzel is the default: the brand's engraved display face reads as a map
// label, which is what most Text on a battle map is.
export const DEFAULT_TEXT_FONT = 'cinzel';
export const DEFAULT_TEXT_FILL = '#f2e9d8'; // warm parchment, legible on most maps
const DEFAULT_OUTLINE = '#171310'; // near-black, the app's dark ground

// Line height as a multiple of the font size — shared with the DM View's
// inline editor CSS so the editor and the render stack lines identically.
export const TEXT_LINE_HEIGHT = 1.25;
// First-line baseline offset (approximate ascent) as a fraction of font size.
const ASCENT = 0.8;

const MIN_TEXT_W = 24; // Scene px — the box stays grabbable
const MIN_TEXT_SIZE = 6; // Scene px — the font stays legible

const HEX_COLOR = /^#?([0-9a-fA-F]{6})$/;

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function hex(value, fallback) {
  const m = HEX_COLOR.exec(typeof value === 'string' ? value : '');
  return m ? `#${m[1].toLowerCase()}` : fallback;
}

function fontById(id) {
  return TEXT_FONTS.find((f) => f.id === id) ?? TEXT_FONTS.find((f) => f.id === DEFAULT_TEXT_FONT);
}

// The CSS font-family a font id resolves to — the one resolver the SVG render
// and the DM View's inline editor share, so an unknown id can never style the
// editor in a different face than the map.
export function textFontFamily(id) {
  return fontById(id).family;
}

// Coerce any inbound Text into a valid stored shape — the single gate every
// stored or rendered Text passes through, so a stray client message can never
// wedge NaN geometry, an unknown face, or an unreadable size in.
export function normalizeText(t) {
  const o = t && typeof t === 'object' ? t : {};
  return {
    id: o.id,
    text: String(o.text ?? ''),
    x: num(o.x, 0),
    y: num(o.y, 0),
    w: Math.max(MIN_TEXT_W, num(o.w, 240)),
    size: Math.max(MIN_TEXT_SIZE, num(o.size, 48)),
    font: fontById(o.font).id,
    fill: hex(o.fill, DEFAULT_TEXT_FILL),
    outlineColor: hex(o.outlineColor, DEFAULT_OUTLINE),
    outlineWidth: Math.max(0, num(o.outlineWidth, 0)),
    align: TEXT_ALIGNS.includes(o.align) ? o.align : 'left',
    bold: o.bold === true,
    // Whether scene lighting darkens this Text. Off by default: Text is
    // treated as signage, not map content, unless the DM opts it in (ADR-0009).
    litBy: o.litBy === true,
    // How see-through the letters render, 0..1 (1 = opaque, the default).
    opacity: Math.max(0, Math.min(1, num(o.opacity, 1))),
    // Spin about the derived box's centre, like an overlay (ticket 03 idiom);
    // x/y/w stay the unrotated placement.
    rotation: normalizeRotation(o.rotation),
  };
}

// The estimated advance of one glyph as a fraction of the font size. Coarse
// width classes, not real metrics — the wrap just has to be consistent across
// windows and close enough that text respects its box.
function glyphFactor(ch, monospace) {
  if (monospace) return 0.6; // every mono glyph advances the same
  if (ch === ' ') return 0.3;
  if ("iljI.,:;!|'’‘·".includes(ch)) return 0.3;
  if ('ftr()[]{}"-'.includes(ch)) return 0.4;
  if ('mwMW@—'.includes(ch)) return 0.85;
  if (ch >= 'A' && ch <= 'Z') return 0.72;
  if (ch >= '0' && ch <= '9') return 0.6;
  return 0.52;
}

// The estimated width of a run of text in Scene-Space pixels — the ruler the
// wrap breaks against. Bold letterforms run a touch wider.
export function measureTextWidth(text, size, font, bold) {
  const f = fontById(font);
  const mono = f.id === 'mono';
  let units = 0;
  for (const ch of String(text)) units += glyphFactor(ch, mono);
  return units * size * f.factor * (bold ? 1.04 : 1);
}

// Break one overlong word into box-width runs of characters (the fallback when
// a single word is wider than the wrap box — never overflow, never drop).
function breakWord(word, w, size, font, bold) {
  const out = [];
  let run = '';
  for (const ch of word) {
    if (run && measureTextWidth(run + ch, size, font, bold) > w) {
      out.push(run);
      run = ch;
    } else {
      run += ch;
    }
  }
  out.push(run);
  return out;
}

// The wrapped lines of a Text: explicit newlines are hard breaks; within a
// paragraph a greedy word wrap fills the box width. Deterministic — pure
// arithmetic over the width estimate — so every window breaks identically.
// Empty text still yields one (empty) line: the box never vanishes.
export function wrapText(t) {
  const s = normalizeText(t);
  const lines = [];
  for (const para of s.text.split('\n')) {
    let line = null; // null → nothing placed on this line yet
    for (const word of para.split(' ')) {
      if (line !== null && measureTextWidth(`${line} ${word}`, s.size, s.font, s.bold) <= s.w) {
        line = `${line} ${word}`;
        continue;
      }
      if (line !== null) lines.push(line);
      // The word starts a fresh line; hard-break it if it alone overflows.
      if (measureTextWidth(word, s.size, s.font, s.bold) > s.w) {
        const parts = breakWord(word, s.w, s.size, s.font, s.bold);
        for (const part of parts.slice(0, -1)) lines.push(part);
        line = parts.at(-1);
      } else {
        line = word;
      }
    }
    lines.push(line ?? '');
  }
  return lines;
}

// The auto-fit box height: the wrapped line count at the shared line height.
export function textHeight(t) {
  const s = normalizeText(t);
  return wrapText(s).length * s.size * TEXT_LINE_HEIGHT;
}

// The full box a Text covers in Scene Space (height derived) — what selection
// bounds, the marquee and the edit frame all wrap.
export function textRect(t) {
  const s = normalizeText(t);
  return { x: s.x, y: s.y, w: s.w, h: textHeight(s) };
}

// Resize by dragging `handle` (nw/ne/sw/se corners, e/w edges): a corner
// scales the whole box — wrap width AND font size by the same factor, so the
// line breaks are preserved and the text simply grows — anchored at the
// opposite corner; a side edge sets the wrap width alone (the font never
// changes) and the height re-fits. Like the overlay idiom, a corner's scale is
// driven by the horizontal drag. Returns the patch { x, y, w, size }.
export function resizeText(t, handle, dx, dy) {
  const s = normalizeText(t);
  if (handle === 'e' || handle === 'w') {
    const w = Math.max(MIN_TEXT_W, handle === 'e' ? s.w + dx : s.w - dx);
    const x = handle === 'w' ? s.x + s.w - w : s.x;
    return { x, y: s.y, w, size: s.size };
  }
  const dW = handle.includes('e') ? dx : -dx;
  // One clamped factor keeps w and size in lockstep (wrap invariance holds
  // even at the minimums).
  const k = Math.max((s.w + dW) / s.w, MIN_TEXT_W / s.w, MIN_TEXT_SIZE / s.size);
  const w = s.w * k;
  const size = s.size * k;
  const h = textHeight(s);
  const x = handle.includes('w') ? s.x + s.w - w : s.x;
  const y = handle.includes('n') ? s.y + h - h * k : s.y;
  return { x, y, w, size };
}

function esc(text) {
  return String(text).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
}

function round(x) {
  return Math.round(x * 100) / 100;
}

// The Text as an SVG group in Scene Space — one <tspan> per wrapped line, the
// outline painted under the letterforms (paint-order), a persisted rotation as
// a spin about the derived box centre. Shared by the DM View and the Viewer so
// a Text lays out identically on both; only the wrapper classes the caller
// adds (selection, hidden ghost, DM-only dim) differ. Pure string building, no
// DOM — the client drops it straight into a Scene-Space <svg>.
export function textSvg(t, extraClass = '') {
  const s = normalizeText(t);
  const lines = wrapText(s);
  const anchor = { left: 'start', center: 'middle', right: 'end' }[s.align];
  const x = s.align === 'center' ? s.x + s.w / 2 : s.align === 'right' ? s.x + s.w : s.x;
  const lineH = s.size * TEXT_LINE_HEIGHT;
  const spans = lines
    .map((line, i) => `<tspan x="${round(x)}" y="${round(s.y + s.size * ASCENT + i * lineH)}">${esc(line)}</tspan>`)
    .join('');
  const h = lines.length * lineH;
  const rot = s.rotation
    ? ` transform="rotate(${round(s.rotation)} ${round(s.x + s.w / 2)} ${round(s.y + h / 2)})"`
    : '';
  const outline = s.outlineWidth
    ? ` stroke="${s.outlineColor}" stroke-width="${round(s.outlineWidth)}" stroke-linejoin="round" paint-order="stroke"`
    : '';
  const weight = s.bold ? 700 : 400;
  const cls = `text-object${extraClass ? ` ${extraClass}` : ''}`;
  // Opacity rides as both the SVG attribute (the Viewer reads it as-is) and a
  // custom property the DM View's dim rules multiply into (a CSS opacity rule
  // would otherwise override the attribute outright). Opaque stays unmarked.
  const fade = s.opacity < 1 ? ` opacity="${round(s.opacity)}" style="--obj-opacity:${round(s.opacity)}"` : '';
  return (
    `<g class="${cls}" data-text-id="${s.id ?? ''}"${rot}${fade}>` +
    `<text font-family="${fontById(s.font).family}" font-size="${round(s.size)}" font-weight="${weight}" ` +
    `fill="${s.fill}"${outline} text-anchor="${anchor}">${spans}</text></g>`
  );
}
