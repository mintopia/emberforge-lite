// The pure Ping core (Seam A). No DOM, no network, no disk — just an ephemeral
// Ping the DM drops on a Scene-Space point and the expanding-ring SVG both views
// render for it.
//
// Like the Camera, Grid, Overlay, Fog and Measurement cores, this one module is
// shared by the DM View (which drops the Ping) and the Viewer (which shows it — a
// Ping is always shared, spec story 58). Unlike the persistent cores the server
// keeps no copy: Pings are ephemeral, never persisted (spec, story 57) — the
// server only relays the drop, like a Fog stroke or a shared Measurement. Living
// here (public/, ADR-0005) keeps one source of truth for a Ping's geometry, so
// the ring the DM sees and the one players see can never diverge.
//
// A Ping is:  { id, at: {x, y}, radius, color }  — the Scene-Space point the DM
// tapped, plus the DM-chosen ring radius (feet) and colour (hex).

import { feetToPixels } from './grid.js';

// How long a Ping lives before it auto-expires (spec, story 57 — an animated ring
// that's "noticeable but not permanent"). Shared by both views so their expiry
// timers agree; the server never holds a Ping, so it needs no such number. About
// two seconds of expanding ring, then the element is dropped.
export const PING_TTL_MS = 2200;

// The ring expands out to this many feet of radius by default, read through the
// Grid scale so a Ping is a consistent size on the map (as the Measurement label
// glyphs are). The DM can override the radius per drop; both views pass the same
// Grid, so they expand a given feet-radius identically.
export const PING_RING_FEET = 10;
const MIN_PING_FEET = 2;
const MAX_PING_FEET = 60;

// A Ping's default colour (a live azure). The DM can override it per drop; both
// views carry the chosen colour so the ring reads the same on every screen.
export const DEFAULT_PING_COLOR = '#48c4f2';
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

function round(x) {
  return Math.round(x * 100) / 100;
}

// Coerce any inbound Ping into a valid shape — the single gate every dropped or
// relayed Ping passes through, so a stray client message can never yield NaN
// geometry. A missing or junk point falls back to the origin; the id rides along
// untouched (both views key their live Pings by it).
export function normalizePing(p) {
  const o = p && typeof p === 'object' ? p : {};
  const at = o.at && typeof o.at === 'object' ? o.at : {};
  return {
    id: o.id,
    at: { x: num(at.x, 0), y: num(at.y, 0) },
    // Radius in feet (read through the Grid scale at render) and the ring colour —
    // both DM-chosen, both clamped/validated so a stray message can't break a ring.
    radius: clamp(num(o.radius, PING_RING_FEET), MIN_PING_FEET, MAX_PING_FEET),
    color: HEX_COLOR.test(o.color) ? o.color.toLowerCase() : DEFAULT_PING_COLOR,
  };
}

// The ring's fully-expanded radius in Scene-Space pixels: the Ping's feet-radius
// read through the Grid scale. Clamped to at least 1 px so a degenerate Grid still
// animates a ring.
export function pingRadius(grid, p) {
  const feet = clamp(num(p?.radius, PING_RING_FEET), MIN_PING_FEET, MAX_PING_FEET);
  return Math.max(1, feetToPixels(grid, feet));
}

// The Ping as an SVG group: two staggered expanding rings and a small core dot,
// all anchored at the Ping's Scene-Space point. Pure string building, no DOM: the
// client drops it straight into a Scene-Space <svg>. The CSS animates each ring
// from r:0 out to `--ping-r` (carried here) while fading it, then the view removes
// the element at PING_TTL_MS. Colour and stroke are the view's CSS (azure — a Ping
// is always live to the players' screen); this only lays out the geometry, so the
// DM View and Viewer draw an identical ring.
export function pingSvg(grid, p) {
  const s = normalizePing(p);
  const r = pingRadius(grid, s);
  const cx = round(s.at.x);
  const cy = round(s.at.y);
  // The id rides on the group so a view can remove one expired Ping without
  // disturbing (and restarting the animation of) any others still ringing. The
  // colour rides as a CSS var the ring/dot stroke read (both views, one source).
  return (
    `<g class="ping" data-ping="${s.id ?? ''}" style="--ping-r:${round(r)}px;--ping-color:${s.color}">` +
    `<circle class="ping-ring" cx="${cx}" cy="${cy}" r="0" />` +
    `<circle class="ping-ring ping-ring--late" cx="${cx}" cy="${cy}" r="0" />` +
    `<circle class="ping-dot" cx="${cx}" cy="${cy}" r="${round(Math.max(1, r * 0.1))}" />` +
    `</g>`
  );
}
