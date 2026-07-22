// The pure Token core (Seam A). No DOM, no network, no disk — just the shape of
// a Token Object (a party marker with an embedded light and a Vision), the
// vision presets ticket 02's picker offers, the DM-View chip markup, and the
// emitter projection that folds a Token's light into the lighting pipeline
// (ADR-0013, CONTEXT.md "Token").
//
// A Token's stored shape is (the common visible/locked axes are owned by
// objects.js; a Token, like a Wall or Door, carries NO Shared axis):
//   { id, type:'token', visible, locked, name, x, y, label, color, light, vision:{ darkvision } }
// in Scene-Space pixels. `label` is a 1–2 character tag (default "P"); `color`
// fills the chip. `light` is None (`null`) by default, or the exact Light field
// slice — { color, intensity, radius, falloff, lit, flicker, animation, speed }
// — reusing normalizeLight's field logic so a Token's torch can never diverge
// from a placed Light. `vision.darkvision` is a distance in feet (0 = none);
// nothing reads it in ticket 01 (the schema carries it for 02).

import { normalizeLight, DEFAULT_LIGHT_COLOR } from './light.js';

// A distinct default from the Light marker's white (DEFAULT_LIGHT_COLOR) so a
// freshly-placed chip reads as a party marker, not a light: the ember brand
// hue (DESIGN.md --ember, as sRGB hex).
export const DEFAULT_TOKEN_COLOR = '#e08a3c';
export const DEFAULT_TOKEN_LABEL = 'P';

// The Vision presets ticket 02's picker offers — darkvision in feet, the only
// stored field (no distinct Devil's Sight flag; it is simply 120 ft, ADR-0013).
export const TOKEN_VISION_PRESETS = [
  { id: 'normal', label: 'Normal', darkvision: 0 },
  { id: 'dark60', label: 'Darkvision 60', darkvision: 60 },
  { id: 'dark120', label: 'Darkvision 120', darkvision: 120 },
  { id: 'devil', label: "Devil's Sight", darkvision: 120 },
];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function hex(value, fallback) {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value.toLowerCase() : fallback;
}

// A 1–2 character tag: trim, keep at most two characters, and fall back to the
// default when nothing legible remains (empty, whitespace, or a non-string).
function label(value) {
  if (typeof value !== 'string') return DEFAULT_TOKEN_LABEL;
  const trimmed = value.trim().slice(0, 2);
  return trimmed === '' ? DEFAULT_TOKEN_LABEL : trimmed;
}

// A Token's Vision slice: darkvision is a non-negative distance in feet (0 =
// none). Junk reads as 0, the "no darkvision" default.
function vision(value) {
  const o = value && typeof value === 'object' ? value : {};
  return { darkvision: Math.max(0, num(o.darkvision, 0)) };
}

// The embedded light slice: None (`null`) unless an object is present, in which
// case it is the Light field logic reused verbatim (normalizeLight), minus the
// position and id a standalone Light owns — a Token's light sits at the Token.
function embeddedLight(value) {
  if (!value || typeof value !== 'object') return null;
  const { id, x, y, ...slice } = normalizeLight(value);
  return slice;
}

// Coerce an inbound Token into a valid stored shape — the single gate every
// stored or rendered Token passes through (the common visible/locked axes are
// owned by objects.js). Junk falls back field by field, like the other shape
// cores. A Token carries no Shared axis (ADR-0010's Wall/Door precedent): the
// field is never emitted, and a stray one a message carries is stripped here
// as well as in objects.js, so nothing downstream ever reads it.
export function normalizeToken(t) {
  const o = t && typeof t === 'object' ? t : {};
  return {
    id: o.id,
    x: num(o.x, 0),
    y: num(o.y, 0),
    label: label(o.label),
    color: hex(o.color, DEFAULT_TOKEN_COLOR),
    light: embeddedLight(o.light),
    vision: vision(o.vision),
  };
}

// Every emitting light in a Scene's Object stack, as light-shaped objects the
// lighting pipeline paints (light-canvas.js paintIllumination). A placed Light
// passes through unchanged; a Token folds its embedded light in at the Token's
// own position, carrying the Token's id (so lightPhase animation stays
// deterministic) and — the crux — `shared: true`, so lightEmits gates it onto
// the Viewer exactly like a Shared Light even though a Token has NO Shared axis
// (CONTEXT.md: a Token's light illuminates both views). A Token with `light:
// null` (None) projects nothing; Off (`light.lit:false`) and Hidden
// (`visible:false`) are then filtered by lightEmits like any Light. This is the
// one place a Token becomes a light, so the DM View and the Viewer can never
// disagree about what a Token illuminates.
export function lightEmitters(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const emitters = [];
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'light') emitters.push(o);
    else if (o.type === 'token' && o.light) {
      emitters.push({ ...o.light, id: o.id, x: o.x, y: o.y, visible: o.visible, shared: true });
    }
  }
  return emitters;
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

// The Token as an SVG group in Scene Space — a circular chip sized to one grid
// cell, filled with the Token's colour, its label centred. DM View ONLY: the
// chip is DM chrome players never see (CONTEXT.md), so the Viewer renders none
// of this — the whole presentation is keyed off the classes here, the Wall/Door
// idiom, with the ghost (hidden) and selection states carried as classes. Pure
// string building, no DOM. `background` sizes nothing itself here; `cellPx` (the
// Grid's cell size in Scene-Space pixels) sets the chip diameter, so a chip is
// always one cell whatever the map. `selected` adds the pick outline class.
export function tokenSvg(t, background, { cellPx = 70, selected = false } = {}) {
  const s = normalizeToken(t);
  const r = Math.max(1, cellPx / 2);
  const hidden = t && t.visible === false;
  const cls = [
    'token-chip',
    hidden ? 'is-hidden' : '',
    selected ? 'is-selected' : '',
  ].filter(Boolean).join(' ');
  // Label sized to sit comfortably inside the cell; two characters still fit.
  const fontSize = round(r * (s.label.length > 1 ? 0.85 : 1.1));
  return `<g class="${cls}" data-token-id="${esc(s.id ?? '')}" transform="translate(${round(s.x)} ${round(s.y)})">` +
    `<circle class="token-disc" r="${round(r)}" style="--token-color:${s.color}" />` +
    `<text class="token-label" x="0" y="0" text-anchor="middle" dominant-baseline="central" ` +
    `font-size="${fontSize}">${esc(s.label)}</text>` +
    `</g>`;
}
