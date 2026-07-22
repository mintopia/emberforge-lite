// The pure Vision core (Seam A). No DOM, no network, no disk — just the geometry
// of what the party currently sees: for every visible Token, the region it has
// line of sight to (walls and closed Doors block, exactly as they block light —
// wall.js visibilityPolygon/blockingSegments) intersected with where it can see
// (lit ground, or within its darkvision distance). The union over visible Tokens
// is the Scene's currently-visible region, which the three-state Fog rendering
// gates on and the Explored stamp reveals into (ADR-0013, CONTEXT.md "Vision").
//
// "Lit" is geometric, never photometric (ADR-0013): a point is lit when it lies
// inside the wall-clipped radius of any emitting Light — a placed Light or a
// Token's own light, full radius including the falloff rim — or everywhere when
// the Scene's Ambient Light Level is at or above the fixed 50% threshold. This
// module owns the one definition of "lit for vision", built from the same
// emitter list (token.js lightEmitters) and occluders (wall.js blockingSegments)
// the lighting pipeline paints with, so a Token can never see into a shadow the
// lighting draws, nor be blind in a pool of light players can see.
//
// The geometry is exposed two ways that must agree: `pointCurrentlyVisible` is
// the pure point predicate (the testable source of truth on simple fixtures),
// and `visionRegions` returns the polygons+discs a canvas rasterizer fills into
// the reduced-resolution visibility buffer (vision-canvas.js) — the same shapes,
// so the per-cell fill and the point test can never diverge.

import { lightEmits, lightRadiusPixels, normalizeLighting } from './light.js';
import { lightEmitters } from './token.js';
import { blockingSegments, visibilityPolygon } from './wall.js';
import { feetToPixels } from './grid.js';

// Ambient Light Level at or above this counts the whole Scene as lit for vision
// (ADR-0013). A fixed threshold, not a setting — the Lighting tab hints which
// side of it the Scene sits on. At exactly 0.5 the Scene is lit (>=, not >).
export const AMBIENT_LIT_THRESHOLD = 0.5;

// Is the Scene lit everywhere for vision? At or above the ambient threshold the
// party sees into every corner it has line of sight to, lit or not — the
// "torches out, the sun is up" case (ADR-0013).
export function sceneFullyLit(lighting) {
  return normalizeLighting(lighting).level >= AMBIENT_LIT_THRESHOLD;
}

// A Token's darkvision reach in Scene-Space pixels — the one place its stored
// feet become pixels, via the same Grid scale lights and Measurements read
// (grid.js). 0 ft (Normal vision, the default) yields 0: no darkvision disc.
export function darkvisionRadiusPixels(grid, darkvisionFeet) {
  const feet = Number.isFinite(darkvisionFeet) ? Math.max(0, darkvisionFeet) : 0;
  return feet > 0 ? feetToPixels(grid, feet) : 0;
}

// The Tokens that currently see — visible Tokens only (Hidden stops Vision, like
// it stops light, CONTEXT.md). Each is projected to what Vision needs: the chip
// centre the sight and darkvision emanate from, and the darkvision distance in
// feet. A Token with no vision slice reads as Normal (0 ft), harmless.
export function visionSources(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const sources = [];
  for (const o of list) {
    if (!o || typeof o !== 'object' || o.type !== 'token' || o.visible === false) continue;
    sources.push({ id: o.id, x: o.x, y: o.y, darkvision: o.vision?.darkvision ?? 0 });
  }
  return sources;
}

// Per-source visibility polygons, memoised across recomputes exactly like the
// lighting pipeline's (light-canvas.js visCache): a source's sight solve re-runs
// only when it moves or the blocking geometry changes, never for a light-animation
// frame (which changes intensity/radius but not positions or occluders). Keyed by
// `role:id` — a Token owns both a lit-region emitter and a sight source under one
// object id, so the role namespaces them apart — with the segment set fingerprinted
// by its coordinates (`key`); the radius is deliberately NOT in the key (the
// polygon is bounded by the Scene rect, so radius never changes it, ADR-0013).
const visCache = new Map();
function cachedVisibility(cacheKey, x, y, segments, key, bounds) {
  const hit = visCache.get(cacheKey);
  if (hit && hit.x === x && hit.y === y && hit.key === key) return hit.poly;
  if (visCache.size > 256) visCache.clear(); // scenes come and go; never hoard
  const poly = visibilityPolygon({ x, y }, segments, bounds);
  visCache.set(cacheKey, { x, y, key, poly });
  return poly;
}

// A blocking-segment set fingerprinted by its coordinates — the cache key's
// occluder half, cheap next to a visibility solve (light-canvas.js segsKey).
function segmentsKey(segments) {
  return segments.map((s) => `${s.a.x},${s.a.y},${s.b.x},${s.b.y}`).join(';');
}

// Every lit region as a wall-clipped light disc: for each emitting Light (placed
// or a Token's own, via lightEmitters), its line-of-sight polygon from the
// light's position intersected with a disc of its radius. A point is lit iff it
// falls inside any of these. The polygon is bounded by the Scene rect (like the
// lighting clip) so radius animation never changes it; the radius disc is the
// falloff-inclusive full reach (ADR-0013: "full radius incl. falloff rim"). When
// the Scene is fully lit (ambient >= threshold) the caller skips this entirely —
// everything is lit — so this is only built for the dark-scene case. Each
// emitter's sight polygon rides the shared per-source cache, so a recompute that
// only moved one Token re-solves that one, not the whole rig.
export function litRegions(objects, grid, background) {
  const segments = blockingSegments(objects);
  const bounds = { x: 0, y: 0, w: background?.w || 1, h: background?.h || 1 };
  const key = segments.length ? segmentsKey(segments) : '';
  const regions = [];
  for (const emitter of lightEmitters(objects)) {
    // onViewer: a DM-only Light is a prep aid players can't see — it must not
    // count as lit for Vision (user ruling 2026-07-22). Token lights project
    // as shared and always count.
    if (!lightEmits(emitter, { onViewer: true })) continue;
    const radius = lightRadiusPixels(grid, emitter);
    if (!(radius > 0)) continue;
    const poly = segments.length
      ? cachedVisibility(`lit:${emitter.id}`, emitter.x, emitter.y, segments, key, bounds)
      : null;
    regions.push({ x: emitter.x, y: emitter.y, radius, poly });
  }
  return regions;
}

// The signed area test for point-in-polygon: the even-odd ray cast, robust for
// the star-shaped visibility polygons this module deals in (they never
// self-intersect). A point exactly on an edge counts as inside — a shared
// convention with the raster fill, where a boundary cell reads as covered.
export function pointInPolygon(p, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const straddles = a.y > p.y !== b.y > p.y;
    if (straddles) {
      const xCross = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x <= xCross) inside = !inside;
    }
  }
  return inside;
}

function within(p, cx, cy, radius) {
  return (p.x - cx) ** 2 + (p.y - cy) ** 2 <= radius * radius;
}

// Is `point` lit for vision? True when the Scene is fully lit, or when the point
// falls inside any emitting Light's wall-clipped radius. `context` is the
// pre-built `{ fullyLit, lit }` from visionContext — passing it once keeps the
// per-point cost to circle-and-polygon tests, not a re-solve.
export function pointLit(point, context) {
  if (context.fullyLit) return true;
  for (const r of context.lit) {
    if (!within(point, r.x, r.y, r.radius)) continue;
    if (!r.poly || pointInPolygon(point, r.poly)) return true; // no walls ⇒ the whole disc is lit
  }
  return false;
}

// Everything the per-point / per-cell visibility test needs, built once for a
// Scene so a whole-mask sweep pays the wall solve and emitter walk a single
// time: whether the Scene is fully lit, the lit discs (skipped when fully lit),
// the blocking segments and Scene bounds each source's sight polygon is cast
// against, and the visible Token sources. A pure snapshot — nothing here reads
// the clock, so light animation (which changes intensity/radius, never the
// occluders or the emitter positions) never invalidates it, matching the
// lighting visibility cache (light-canvas.js).
export function visionContext(objects, lighting, grid, background) {
  const fullyLit = sceneFullyLit(lighting);
  const segments = blockingSegments(objects);
  return {
    fullyLit,
    lit: fullyLit ? [] : litRegions(objects, grid, background),
    segments,
    // The occluder fingerprint each source's sight solve keys its cache on,
    // built once per context so a whole-mask sweep pays for it a single time.
    segmentsKey: segments.length ? segmentsKey(segments) : '',
    bounds: { x: 0, y: 0, w: background?.w || 1, h: background?.h || 1 },
    grid,
    sources: visionSources(objects),
  };
}

// The sight polygon a source sees line-of-sight within — its wall-clipped
// visibility polygon, or null when the Scene has no occluders (an unbounded
// sight the caller treats as "everywhere in bounds", so a wall-free Scene skips
// the polygon test exactly as the lighting pipeline does).
function sightPolygon(source, context) {
  return context.segments.length
    ? cachedVisibility(`sight:${source.id}`, source.x, source.y, context.segments, context.segmentsKey, context.bounds)
    : null;
}

// Does `point` fall within THIS source's Vision? It must have line of sight to
// the point (inside the sight polygon, or anywhere when there are no walls) AND
// the point must be lit or within the source's darkvision disc. `sight` is the
// source's pre-solved sight polygon (sightPolygon) so a mask sweep solves it
// once per source, not once per cell.
export function pointVisibleFrom(point, source, sight, context) {
  if (context.segments.length && !pointInPolygon(point, sight)) return false;
  const dv = darkvisionRadiusPixels(context.grid, source.darkvision);
  if (dv > 0 && within(point, source.x, source.y, dv)) return true;
  return pointLit(point, context);
}

// Is `point` currently visible to the party — inside any visible Token's Vision?
// The pure predicate the tests pin behaviour to, and the definition the raster
// fill mirrors. Empty sources (no visible Token) ⇒ nothing is visible, always
// false (CONTEXT.md: "with no visible Token, nothing is currently visible").
// Builds each source's sight polygon on demand; callers sweeping many points
// should hoist `visionContext` and reuse `visionRegions` instead.
export function pointCurrentlyVisible(point, objects, lighting, grid, background) {
  const context = visionContext(objects, lighting, grid, background);
  for (const source of context.sources) {
    if (pointVisibleFrom(point, source, sightPolygon(source, context), context)) return true;
  }
  return false;
}

// The darkvision discs the lighting pipeline paints as grey sight
// (light-canvas.js): one wall-clipped disc per visible Token with darkvision,
// in Scene-Space pixels — the same disc the visibility solve fills (the same
// `sight:` cache entries, even), so what a Token sees in the dark and what the
// players' screen brightens can never disagree. Empty when the Scene is fully
// lit (ambient at/over the threshold): everything is lit, darkvision adds
// nothing and must not grey the picture. `poly` is the Token's cached sight
// polygon (null ⇒ no walls). Deliberately NOT built on visionContext: this
// runs on lighting repaint paths (animation ticks, drag streams), and the
// context's lit-region solves are pure waste here — darkvision needs only the
// occluders and the sources.
export function darkvisionRegions(objects, lighting, grid, background) {
  if (sceneFullyLit(lighting)) return [];
  const segments = blockingSegments(objects);
  const key = segments.length ? segmentsKey(segments) : '';
  const bounds = { x: 0, y: 0, w: background?.w || 1, h: background?.h || 1 };
  const regions = [];
  for (const source of visionSources(objects)) {
    const radius = darkvisionRadiusPixels(grid, source.darkvision);
    if (!(radius > 0)) continue;
    const poly = segments.length
      ? cachedVisibility(`sight:${source.id}`, source.x, source.y, segments, key, bounds)
      : null;
    regions.push({ id: source.id, x: source.x, y: source.y, radius, poly });
  }
  return regions;
}

// The polygons and discs a canvas rasterizer fills to build the visibility
// buffer (vision-canvas.js), one entry per visible Token — the same geometry
// pointCurrentlyVisible tests, so the per-cell fill and the point predicate can
// never disagree. Each entry carries:
//   sight  — the source's wall-clipped sight polygon (null ⇒ no walls, the whole
//            Scene rect is in sight), the outer clip every fill happens inside.
//   lit    — the wall-clipped light discs to fill (empty when the Scene is fully
//            lit — then `fullyLit` says "fill the whole sight polygon").
//   darkvision — { x, y, radius } disc to fill unconditionally, or null.
//   fullyLit — when true, the source sees its entire sight polygon (ambient is
//            at/over the threshold), so the rasterizer fills `sight` outright.
// Nothing to fill (no visible Token) yields an empty list: the buffer stays
// empty and the three-state fog shows Explored-everywhere, never clear.
export function visionRegions(objects, lighting, grid, background) {
  const context = visionContext(objects, lighting, grid, background);
  return context.sources.map((source) => {
    const dv = darkvisionRadiusPixels(grid, source.darkvision);
    return {
      id: source.id,
      sight: sightPolygon(source, context),
      fullyLit: context.fullyLit,
      lit: context.lit,
      darkvision: dv > 0 ? { x: source.x, y: source.y, radius: dv } : null,
    };
  });
}
