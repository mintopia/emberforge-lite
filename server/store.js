// The server-owned shared state and the rules for changing it.
//
// This is the library domain: Campaigns, the Scenes they own, and which Scene
// is currently the Presented Scene (the one mirrored to the Viewer). It is a
// pure reducer — no DOM, no network, no disk I/O — so the logic that can be
// wrong stays trivial to test and reason about (spec, Seam A). Persistence
// lives alongside in `persistence.js`; the server wires the two together.
//
// The seam is deliberately stable: `getState()` returns a snapshot and
// `apply(message)` returns the new state (or null when nothing changed, so the
// caller can skip a needless broadcast). Later tickets extend a Scene with a
// background, overlays, grid, camera and fog without changing this contract.

import { randomUUID } from 'node:crypto';

import { defaultCamera, clampCamera } from '../public/camera.js';
import { defaultGrid, normalizeGrid } from '../public/grid.js';
import { defaultOverlay } from '../public/overlays.js';
import { measurementPixels } from '../public/measure.js';
import { fogMaskSize } from '../public/fog.js';
import { defaultLighting, normalizeLighting, normalizeLight } from '../public/light.js';
import { effectShapePixels } from '../public/effect.js';
import {
  normalizeObject,
  isFogLayer,
  fogLayer,
  fogIndex,
  migrateLibrary,
  migrateSceneObjects,
  OBJECT_TYPES,
  FOG_LAYER_ID,
} from '../public/objects.js';

// The shape a fresh install starts from, shared with persistence so a missing
// or unreadable save file falls back to exactly what an in-memory Store uses.
export function emptyLibrary() {
  return { campaigns: [], presentedSceneId: null, customColors: [], rev: 0 };
}

// A user-saved palette colour is a plain 6-digit hex. Kept as a small validated
// gate so a stray client message can't wedge junk into the persisted palette.
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
// The one shape a client-minted Object id may take (crypto.randomUUID) — a
// free-form string would ride unescaped into both windows' markup.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function validHex(c) {
  return typeof c === 'string' && HEX_COLOR.test(c);
}

// A Scene carries a name, its background, its Camera, its Grid and its Overlays;
// fog arrives in a later ticket. `background` is null until the DM adds one — when
// set it is `{ file, w, h, mime }`, where the pixel dimensions (w, h) define the
// Scene's Scene Space (spec, story 9). `camera` is the 16:9 rect in Scene Space
// the Viewer frames (spec, story 30); it is null until there is a background to
// bound it, then defaults to the whole Scene and persists per Scene from there.
// `grid` is the square/hex cell overlay and measurement scale (Seam A); it exists
// from the start (a default 5 ft square) so the DM can align it and toggle it per
// Scene, and it is persistent state that mirrors to the Viewer (spec, stories
// 17-23). `objects` is the Scene's content stack (ADR-0007): one ordered array of
// typed Objects (overlays, measurements; text and drawings later) whose array
// order is the z-order (earlier paints underneath), each carrying the common
// visible/shared/locked axes plus its own geometry. The stack also holds the Fog
// layer's z-position as a single non-Object marker row (ADR-0008) — present from
// birth, since it is pure ordering. Image bytes live on disk in the Scene's own
// asset folder; only metadata is part of the library state. Keeping the factory in
// one place means later tickets extend the shape here and duplication/round-trips
// follow for free.
// `fog` is the reduced-resolution Fog mask descriptor (spec, stories 32-40; ADR-
// 0003). Like the Camera it needs Scene Space to size the mask, so it is null
// until a background exists, then becomes { file, w, h, rev }: `w`/`h` the mask
// dimensions, `file` the PNG the DM has painted (null means "not painted yet —
// fully fogged"), and `rev` a counter bumped on every save so clients know to
// re-fetch the authoritative mask (ADR-0006). The pixel bytes live on disk in the
// Scene's asset folder, authored by the browser; only this descriptor is state.
function newScene(id, name) {
  return {
    id,
    name,
    background: null,
    camera: null,
    cameraLocked: false,
    grid: defaultGrid(),
    lighting: defaultLighting(),
    // Player Vision is off by default (ADR-0013): a new Scene behaves exactly as
    // it did before Tokens — nothing gates the Viewer, nothing stamps Explored —
    // until the DM turns it on from the Lighting tab.
    playerVision: false,
    objects: [fogLayer()],
    fog: null,
  };
}

// A fresh, fully-fogged Fog descriptor sized to a background's Scene Space.
function initFog(background) {
  const { w, h } = fogMaskSize(background);
  return { file: null, w, h, rev: 0 };
}

// Validate the background metadata a set-background message carries. The image
// bytes are written to disk by the server before this ever runs; the reducer
// only records the descriptor, so it just checks the shape is sane (a real
// filename and positive pixel dimensions) before trusting it as Scene Space.
function validBackground(bg) {
  return (
    bg &&
    typeof bg === 'object' &&
    isNonEmptyString(bg.file) &&
    Number.isFinite(bg.w) &&
    Number.isFinite(bg.h) &&
    bg.w > 0 &&
    bg.h > 0
  );
}

// Validate a Tile Pyramid descriptor (ADR-0017) before it enters the background.
// The server writes every Tile to disk and only then publishes this block, so the
// reducer just checks the shape is sane — the fixed scheme fields plus a positive
// Level count and a real baseId — and, crucially, PRESERVES it rather than
// dropping it (a dropped descriptor would strand a Scene's Pyramid, forcing a
// re-upload). A missing or malformed block simply isn't stored (a pre-tiling
// background has none), never a reason to reject the whole background.
function validTiles(tiles) {
  return (
    tiles &&
    typeof tiles === 'object' &&
    Number.isFinite(tiles.size) &&
    tiles.size > 0 &&
    Number.isFinite(tiles.overlap) &&
    tiles.overlap >= 0 &&
    isNonEmptyString(tiles.format) &&
    Number.isInteger(tiles.levels) &&
    tiles.levels >= 1 &&
    isNonEmptyString(tiles.baseId)
  );
}

// Locate a scene and the campaign that owns it. Scene ids are globally unique,
// so a scene-scoped message need only carry the scene id.
function locateScene(campaigns, sceneId) {
  for (let ci = 0; ci < campaigns.length; ci++) {
    const scenes = campaigns[ci].scenes;
    const si = scenes.findIndex((s) => s.id === sceneId);
    if (si !== -1) return { ci, si, campaign: campaigns[ci], scene: scenes[si] };
  }
  return null;
}

// An Object's place in the stack, one level deep (ADR-0011): a top-level entry
// or a Group member. Returns the current Object plus `apply(next)`, which
// rebuilds the objects array with the match replaced (a null `next` removes it).
// A replaced member re-normalises its Group so the container stays valid; a
// removed member leaves the Group in place (even empty). Fog is never matched.
// Returns null when the id names nothing — the caller reports "nothing changed".
function locateObject(objects, id) {
  const list = objects ?? [];
  const top = list.findIndex((o) => !isFogLayer(o) && o.id === id);
  if (top !== -1) {
    return {
      object: list[top],
      apply(next) {
        const out = list.slice();
        if (next == null) out.splice(top, 1);
        else out[top] = next;
        return out;
      },
    };
  }
  for (let gi = 0; gi < list.length; gi++) {
    const g = list[gi];
    if (!g || g.type !== 'group' || !Array.isArray(g.children)) continue;
    const ci = g.children.findIndex((c) => c.id === id);
    if (ci === -1) continue;
    return {
      object: g.children[ci],
      apply(next) {
        const children = g.children.slice();
        if (next == null) children.splice(ci, 1);
        else children[ci] = next;
        const out = list.slice();
        out[gi] = normalizeObject({ ...g, children });
        return out;
      },
    };
  }
  return null;
}

// Whether a normalized Object came out empty — a shape with no substance, which
// would sit in the stack invisible and unpickable. Each type has its own idea of
// "nothing", and `object/add` applies these per type as it builds; the two
// commands that take a whole descriptor on trust (`paste` and `restore`) check
// the finished Object against all of them here.
function normalizesToNothing(object) {
  switch (object.type) {
    case 'overlay':
      return !isNonEmptyString(object.file);
    case 'measurement':
      return measurementPixels(object) <= 0;
    case 'text':
      return object.text.trim() === '';
    case 'drawing':
      return object.strokes.length === 0;
    case 'wall':
    case 'door':
      return object.points.length === 0;
    case 'effect':
      return effectShapePixels(object) <= 0;
    default:
      return false;
  }
}

// Drop every id in `movingIds` out of the stack in one pass — from its
// top-level slot and from every Group's children alike — returning a new array
// with the survivors in place (a re-normalised Group when a member left). The
// batch counterpart to locateObject().apply(null): the multi-select move lifts
// the whole selection out before splicing the block back in at the drop.
function liftObjects(objects, movingIds) {
  const list = objects ?? [];
  const out = [];
  for (const o of list) {
    if (movingIds.has(o.id)) continue;
    if (o && o.type === 'group' && Array.isArray(o.children) && o.children.some((c) => movingIds.has(c.id))) {
      const children = o.children.filter((c) => !movingIds.has(c.id));
      out.push(normalizeObject({ ...o, children }));
    } else {
      out.push(o);
    }
  }
  return out;
}

// Move the item with `id` to `toIndex` within `list`, returning a new array —
// or null if the item is missing or already sits at that position (a no-op the
// caller reports as "nothing changed").
function reordered(list, id, toIndex) {
  const from = list.findIndex((item) => item.id === id);
  if (from === -1) return null;
  const to = Math.max(0, Math.min(list.length - 1, toIndex | 0));
  if (from === to) return null;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

// Replace campaign `ci`'s scene list, returning a new campaigns array — the
// immutable "edit one campaign's scenes" move every scene action shares.
function withScenes(campaigns, ci, scenes) {
  const next = campaigns.slice();
  next[ci] = { ...next[ci], scenes };
  return next;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// Validate and normalise an imported campaign subtree before it enters state, or
// return null so the import reducer refuses it (and the endpoint rolls back the
// bytes it wrote). We insist on the same shape a persisted campaign has: an
// object with a real id and name and an array of scenes, each a real object with
// its own id. Then every scene passes through migrateSceneObjects — EXACTLY the
// per-scene gate the Store constructor (via migrateLibrary) runs on every scene
// loaded from disk: it normalises the objects stack, keeps one Fog marker, and
// defaults lighting/playerVision. An imported scene is a loaded-from-disk scene,
// so it earns the same treatment and can never carry a shape the reducers can't
// handle.
function importedCampaign(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isNonEmptyString(raw.id) || !isNonEmptyString(raw.name)) return null;
  if (!Array.isArray(raw.scenes)) return null;
  for (const scene of raw.scenes) {
    if (!scene || typeof scene !== 'object' || !isNonEmptyString(scene.id)) return null;
  }
  return { id: raw.id, name: raw.name.trim(), scenes: raw.scenes.map(migrateSceneObjects) };
}

// Find a free campaign name for a Keep-Both import. If no existing campaign
// already uses this name (case-insensitively), it is free as-is; otherwise
// suffix "(2)", "(3)", … until one doesn't collide — so importing a copy of
// "Ashfall Reach" alongside the original lands as "Ashfall Reach (2)". The
// comparison is case-insensitive at every step so "ashfall reach" can't sneak
// past "Ashfall Reach".
function uniqueCampaignName(campaigns, name) {
  const taken = new Set(campaigns.map((c) => c.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const candidate = `${name} (${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export class Store {
  #state;
  #newId;

  // `newId` is injectable so tests can assert on stable ids; production uses a
  // UUID. Deep-clones the seed so an external reference can't mutate our state,
  // and runs the overlays[] → objects[] migration (ADR-0007) so a legacy
  // library.json is current before the first message; on an already-migrated
  // state the migration is a no-op re-normalisation.
  constructor(state = emptyLibrary(), { newId = randomUUID } = {}) {
    this.#state = migrateLibrary(structuredClone(state));
    this.#newId = newId;
  }

  // A defensive deep copy so callers can't mutate the source of truth in place.
  getState() {
    return structuredClone(this.#state);
  }

  // Restore a previously captured snapshot as the current state. Used only by the
  // import path's rollback: when a post-apply durability step (flush) fails, the
  // in-memory library must return to exactly what getState() returned before the
  // apply, so an aborted import is truly all-or-nothing (disk, memory, and any
  // never-yet-broadcast clients all stay on the pre-import library). Deep-cloned
  // and re-migrated like the constructor so the snapshot can't alias the caller.
  restore(state) {
    this.#state = migrateLibrary(structuredClone(state));
  }

  // Why a client-minted `campaign/create` id would be rejected, or null if the
  // create would be honoured (ADR-0018 §3.9): no id → server mints (ok); a
  // well-formed, non-colliding id → honoured (ok); a malformed or colliding id →
  // a human reason. Shared by the reducer (which returns null to reject) and the
  // public createRejectionReason below (which lets the socket layer echo the reason
  // back — the reducer's bare null is indistinguishable from any other no-op).
  #createIdError(message) {
    if (message.id === undefined) return null;
    if (typeof message.id !== 'string' || !UUID_PATTERN.test(message.id)) {
      return 'That campaign id is not valid.';
    }
    if (this.#state.campaigns.some((c) => c.id === message.id)) {
      return 'That campaign id is already in use.';
    }
    return null;
  }

  // The reason a `campaign/create` would be rejected, or null when it would be
  // honoured. Exposed so the socket layer can send `campaign/create-rejected` to the
  // sender: apply() signals a rejection only by returning null, which a stray/no-op
  // message also does, so the create path checks this first (ADR-0018 §3.9).
  createRejectionReason(message) {
    if (message?.type !== 'campaign/create') return null;
    return this.#createIdError(message);
  }

  // Apply an inbound change message and return the new state. Unknown, malformed
  // or no-op messages are ignored (null is returned, state unchanged) so a stray
  // client can never crash the server or trigger an empty broadcast.
  apply(message) {
    if (!message || typeof message !== 'object') return null;

    const next = this.#reduce(message);
    if (!next) return null;

    next.rev = this.#state.rev + 1;
    this.#state = next;
    return this.getState();
  }

  // Returns the next state (a fresh object) for a handled, effective change, or
  // null otherwise. Never mutates the current state; the caller stamps `rev`.
  #reduce(message) {
    const state = this.#state;
    const campaigns = state.campaigns;

    switch (message.type) {
      case 'campaign/create': {
        // The client may mint the Campaign id and send it (ADR-0018 §3.9), so
        // create/import activation can key on a real id. Honour a well-formed,
        // non-colliding provided id verbatim; REJECT (return null) an invalid or
        // colliding one rather than silently minting a different id — a re-mint
        // would strand the client's pending activation. No id → server mints (legacy).
        if (this.#createIdError(message)) return null;
        const name = isNonEmptyString(message.name) ? message.name.trim() : 'Untitled campaign';
        const id = message.id !== undefined ? message.id : this.#newId();
        return { ...state, campaigns: [...campaigns, { id, name, scenes: [] }] };
      }

      case 'campaign/rename': {
        if (!isNonEmptyString(message.name)) return null;
        const idx = campaigns.findIndex((c) => c.id === message.id);
        if (idx === -1) return null;
        const nextCampaigns = campaigns.slice();
        nextCampaigns[idx] = { ...nextCampaigns[idx], name: message.name.trim() };
        return { ...state, campaigns: nextCampaigns };
      }

      case 'campaign/delete': {
        const target = campaigns.find((c) => c.id === message.id);
        if (!target) return null;
        const nextCampaigns = campaigns.filter((c) => c.id !== message.id);
        // If the Presented Scene lived in this campaign, nothing is on air now.
        const presentedGone = target.scenes.some((s) => s.id === state.presentedSceneId);
        return {
          ...state,
          campaigns: nextCampaigns,
          presentedSceneId: presentedGone ? null : state.presentedSceneId,
        };
      }

      case 'campaign/reorder': {
        const nextCampaigns = reordered(campaigns, message.id, message.toIndex);
        if (!nextCampaigns) return null;
        return { ...state, campaigns: nextCampaigns };
      }

      case 'campaign/import': {
        // Land an imported campaign into the library. The bytes are already on
        // disk and the campaign already carries server-minted fresh ids (the
        // endpoint remaps before writing anything), so this is the pure index
        // move: validate/normalise the subtree, then either take a target's slot
        // (Replace) or append with a deduped name (Keep Both). All-or-nothing —
        // a malformed subtree, or a Replace target that vanished, returns null so
        // the caller rolls the written bytes back and nothing here changes.
        const imported = importedCampaign(message.campaign);
        if (!imported) return null;
        const replaceId = message.replaceId ?? null;
        if (replaceId !== null) {
          const idx = campaigns.findIndex((c) => c.id === replaceId);
          if (idx === -1) return null;
          const old = campaigns[idx];
          const nextCampaigns = campaigns.slice();
          nextCampaigns[idx] = imported; // takes the old slot, keeps the imported name
          // If the Presented Scene lived in the campaign being replaced, it is
          // gone now (the fresh subtree has all-new scene ids) — the Viewer goes
          // blank. If it lived elsewhere, it is untouched.
          const presentedGone = old.scenes.some((s) => s.id === state.presentedSceneId);
          return {
            ...state,
            campaigns: nextCampaigns,
            presentedSceneId: presentedGone ? null : state.presentedSceneId,
          };
        }
        const name = uniqueCampaignName(campaigns, imported.name);
        return { ...state, campaigns: [...campaigns, { ...imported, name }] };
      }

      case 'scene/create': {
        const idx = campaigns.findIndex((c) => c.id === message.campaignId);
        if (idx === -1) return null;
        const name = isNonEmptyString(message.name) ? message.name.trim() : 'Untitled scene';
        const scene = newScene(this.#newId(), name);
        const nextCampaigns = campaigns.slice();
        nextCampaigns[idx] = {
          ...nextCampaigns[idx],
          scenes: [...nextCampaigns[idx].scenes, scene],
        };
        return { ...state, campaigns: nextCampaigns };
      }

      case 'scene/rename': {
        if (!isNonEmptyString(message.name)) return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], name: message.name.trim() };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/duplicate': {
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const copy = {
          ...structuredClone(found.scene),
          id: this.#newId(),
          name: `${found.scene.name} (copy)`,
        };
        const scenes = found.campaign.scenes.slice();
        scenes.splice(found.si + 1, 0, copy); // insert right after the original
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/delete': {
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const scenes = found.campaign.scenes.filter((s) => s.id !== message.id);
        return {
          ...state,
          campaigns: withScenes(campaigns, found.ci, scenes),
          presentedSceneId:
            state.presentedSceneId === message.id ? null : state.presentedSceneId,
        };
      }

      case 'scene/reorder': {
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const scenes = reordered(found.campaign.scenes, message.id, message.toIndex);
        if (!scenes) return null;
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/set-background': {
        // The server writes the image into the Scene's asset folder first, then
        // applies this to record the descriptor — replacing whatever background
        // the Scene had. The (w, h) become the Scene Space (spec, stories 9-11).
        if (!validBackground(message.background)) return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const { file, w, h, mime, tiles } = message.background;
        const background = { file, w: w | 0, h: h | 0, mime: mime ?? '' };
        // A new background's Tile Pyramid descriptor rides along (ADR-0017): the
        // server has already written every Tile and hands it here so it lands
        // atomically with the Scene Space it belongs to. Kept only when
        // well-formed; a pre-tiling upload carries none and simply has no `tiles`.
        if (validTiles(tiles)) background.tiles = tiles;
        // The Camera is bounded by Scene Space, so a new background sets it. With
        // no Camera yet, frame the whole Scene; when replacing, keep the existing
        // framing but re-clamp it to the new dimensions so it can never point off
        // a smaller map (spec, story 28).
        const prevCamera = found.scene.camera;
        const camera = prevCamera ? clampCamera(prevCamera, background) : defaultCamera(background);
        // A new background is new Scene Space, so the Fog mask is re-sized and
        // reset to fully fogged (its old PNG, if any, is retired by the server).
        // The DM re-fogs a swapped map, which is the sane default (spec, story 32).
        const fog = initFog(background);
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], background, camera, fog };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/set-tiles': {
        // Attach a freshly-generated Tile Pyramid to an EXISTING background
        // (ADR-0017, legacy migration): the server tiled a pre-tiling Scene's
        // original on edit-open and publishes the descriptor here. Unlike
        // scene/set-background this is not a new background — it must leave the
        // Camera and Fog exactly as they are; only `background.tiles` is added.
        //
        // The race guard is the whole point: apply ONLY if the Scene's current
        // background still matches what the caller generated against, so a
        // background that was replaced (or a Pyramid that appeared) underneath the
        // async generation is never clobbered. The match is the current filename
        // plus the current Pyramid identity — `expectedBaseId` when the caller saw
        // one, and its absence meaning "I saw a legacy, tileless background". A
        // legacy background has no baseId, so null-expected vs null-current lines
        // up for free; a concurrent generation that already landed a baseId makes
        // current ≠ null-expected and is refused (its Tiles are not orphaned).
        if (!validTiles(message.tiles)) return null;
        const found = locateScene(campaigns, message.id);
        if (!found || !found.scene.background) return null;
        const bg = found.scene.background;
        if (bg.file !== message.expectedFile) return null; // background replaced underneath
        const currentBaseId = bg.tiles?.baseId ?? null;
        const expectedBaseId = message.expectedBaseId ?? null;
        if (currentBaseId !== expectedBaseId) return null; // Pyramid changed/appeared underneath
        const background = { ...bg, tiles: message.tiles };
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], background };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/set-camera': {
        // The DM pans/zooms/rotates the Camera. The client sends a rect it has
        // already clamped with the shared core; the store clamps again as the
        // authority, so a stray or stale message can never leave the Camera off the
        // map or off its aspect — and clampCamera reads `rotation`, so a rotated
        // (9:16) frame is honoured, not "corrected" back to 16:9 (ticket 12). A
        // no-op rect returns null so no needless broadcast fires.
        const cam = message.camera;
        if (!cam || typeof cam !== 'object') return null;
        if (![cam.x, cam.y, cam.w, cam.h].every(Number.isFinite)) return null;
        const found = locateScene(campaigns, message.id);
        if (!found || !found.scene.background) return null;
        const camera = clampCamera(cam, found.scene.background);
        const current = found.scene.camera;
        if (
          current &&
          current.x === camera.x &&
          current.y === camera.y &&
          current.w === camera.w &&
          current.h === camera.h &&
          (current.rotation ?? 0) === camera.rotation
        ) {
          return null;
        }
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], camera };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/set-camera-lock': {
        // Pin or release the Camera frame so it can't be dragged/resized. A DM
        // convenience persisted per Scene; edit-only, so it never changes what the
        // Viewer renders. No-op if the flag is unchanged.
        if (typeof message.locked !== 'boolean') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        if ((found.scene.cameraLocked === true) === message.locked) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], cameraLocked: message.locked };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/set-grid': {
        // The DM configures the Scene's Grid — type, cell size, offset, hex
        // orientation, feet-per-cell, and whether it shows on the Viewer. Messages
        // carry a partial patch; it merges onto the current grid and passes through
        // normalizeGrid, the shared gate that rejects nonsensical values (spec,
        // stories 17-23). A patch that changes nothing returns null so no needless
        // broadcast fires. This is persistent state: it saves and, for the
        // Presented Scene, mirrors to the Viewer like any other live edit.
        const patch = message.grid;
        if (!patch || typeof patch !== 'object') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const current = normalizeGrid(found.scene.grid);
        const grid = normalizeGrid({ ...current, ...patch });
        if (JSON.stringify(grid) === JSON.stringify(current)) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], grid };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/set-lighting': {
        // The DM tunes the Scene's Ambient Light — Light Level and Colour
        // (ADR-0009). Same contract as scene/set-grid: a partial patch merges
        // onto the current value and passes the normalizeLighting gate, an
        // ineffective patch returns null so no needless broadcast fires.
        // Persistent state that mirrors to the Viewer like any other live edit.
        const patch = message.lighting;
        if (!patch || typeof patch !== 'object') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const current = normalizeLighting(found.scene.lighting);
        const lighting = normalizeLighting({ ...current, ...patch });
        if (lighting.level === current.level && lighting.color === current.color) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], lighting };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'scene/set-player-vision': {
        // The DM flips the Scene's Player Vision (ADR-0013), the toggle in the
        // Lighting tab. A plain boolean on the Scene, persisted and synced like
        // the Ambient Light: off is byte-for-byte today's rendering with no
        // Explored stamping, on puts the party's Vision in charge of what
        // players see. An unchanged flag returns null so no needless broadcast
        // fires; the derived currently-visible region and any Explored reveals
        // are the DM client's job (the sole mask author, ADR-0006), not state.
        if (typeof message.playerVision !== 'boolean') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        if ((found.scene.playerVision === true) === message.playerVision) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], playerVision: message.playerVision };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'fog/touch': {
        // The DM has saved a repainted Fog mask. The pixels were written to the
        // Scene's asset folder by the server (the browser authored the PNG); this
        // records the filename and bumps `rev` so every client re-fetches the new
        // authoritative mask (ADR-0006). Needs Scene Space (a fog descriptor) to
        // exist. Always an effective change (rev advances), so it always broadcasts.
        const found = locateScene(campaigns, message.id);
        if (!found || !found.scene.fog) return null;
        const fog = { ...found.scene.fog };
        if (isNonEmptyString(message.file)) fog.file = message.file;
        fog.rev = (fog.rev ?? 0) + 1;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], fog };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/add': {
        // Add an Object to the Scene's stack (ADR-0007). For an overlay, the server
        // has already written the image into the Scene's asset folder; `object`
        // carries the file, its mime, and the image's native pixel size (w, h) —
        // used only to place and aspect-fit it; the stored Object's own w/h are its
        // placed size. For a measurement, the client sends the drawn geometry and
        // the store mints the id. Objects live on Scene Space, so the Scene must
        // already have a background. Each type keeps its pre-migration stacking:
        // overlays slide in just below the Fog marker (the old overlay band),
        // measurements land on top of everything (the old ephemeral band). New
        // Objects default not-shared unless the message says otherwise (ADR-0007:
        // compose privately, then reveal).
        const desc = message.object;
        if (!desc || typeof desc !== 'object') return null;
        const found = locateScene(campaigns, message.id);
        if (!found || !found.scene.background) return null;
        const objects = found.scene.objects ?? [];
        let object;
        let at;
        if (desc.type === 'measurement') {
          const pts = [desc.origin, desc.end];
          if (!pts.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
          object = normalizeObject({ ...desc, id: this.#newId(), type: 'measurement' });
          if (measurementPixels(object) <= 0) return null; // a zero-size draw is nothing
          at = objects.length;
        } else if (desc.type === 'text') {
          // The client commits a Text after its inline edit; a Text with no
          // words (or junk placement) is nothing. Lands on top of the stack,
          // like a drawn Measurement (ticket 04).
          if (typeof desc.text !== 'string' || desc.text.trim() === '') return null;
          if (![desc.x, desc.y].every(Number.isFinite)) return null;
          object = normalizeObject({ ...desc, id: this.#newId(), type: 'text' });
          at = objects.length;
        } else if (desc.type === 'drawing') {
          // A drawing pass appends strokes to one Object across several
          // gestures, so the client mints the id — it must know it before the
          // echo arrives (ticket 05). Accept it only in the shape the client
          // mints (a UUID) and only when it's fresh; anything else gets a
          // server id like the other types. Lands on top of the stack, like a
          // drawn Measurement.
          const id =
            typeof desc.id === 'string' && UUID_PATTERN.test(desc.id) && !objects.some((o) => o.id === desc.id)
              ? desc.id
              : this.#newId();
          object = normalizeObject({ ...desc, id, type: 'drawing' });
          if (object.strokes.length === 0) return null; // a strokeless Drawing is nothing
          at = objects.length;
        } else if (desc.type === 'light') {
          // A Light is a point in Scene Space; everything else has a sane
          // default in the normalizeLight gate. Born Lit and Shared unless the
          // message opts out — the one type that reverses the compose-privately
          // default, because a light is stagecraft aimed at the players' screen
          // and placing one that visibly does nothing reads as broken
          // (ADR-0009). Its stack slot never affects rendering, so it just
          // lands on top.
          if (![desc.x, desc.y].every(Number.isFinite)) return null;
          object = normalizeObject({
            ...desc,
            id: this.#newId(),
            type: 'light',
            shared: desc.shared !== false,
          });
          at = objects.length;
        } else if (desc.type === 'effect') {
          // An Effect Region is a shape-clipped atmosphere Object (ADR-0019).
          // Born Shared like a Light — it is stagecraft aimed at the players'
          // screen, so one placed DM-only by default would read as broken —
          // unless the message opts out. A zero-size region is nothing, refused
          // here like a shapeless Wall. Its z-slot is LIVE (above/below Fog
          // matters), but a freshly placed one just lands on top; the DM
          // re-orders it into the cake.
          object = normalizeObject({
            ...desc,
            id: this.#newId(),
            type: 'effect',
            shared: desc.shared !== false,
          });
          if (effectShapePixels(object) <= 0) return null;
          at = objects.length;
        } else if (desc.type === 'wall') {
          // A Wall is a point chain in Scene Space (ADR-0010). The
          // normalizeWall gate drops junk points and empties a chain below
          // its floor (2 open / 3 closed) — an empty chain is nothing, so it
          // is refused here like a strokeless Drawing. No Shared axis: the
          // normalizeObject gate strips one a stray message carries. Its
          // z-slot never affects rendering (the lines are chrome), so it
          // just lands on top, like a Light.
          object = normalizeObject({ ...desc, id: this.#newId(), type: 'wall' });
          if (object.points.length === 0) return null;
          at = objects.length;
        } else if (desc.type === 'door') {
          // A Door is one segment that opens and closes (ticket 05). The
          // normalizeDoor gate enforces exactly two points (junk drops,
          // extras trim, fewer empties) — an empty Door is refused here like
          // a shapeless Wall. Born Closed: the gate defaults `open` false, so
          // a placed door seals its gap immediately. No Shared axis, like a
          // Wall; z-slot inert, so it lands on top.
          object = normalizeObject({ ...desc, id: this.#newId(), type: 'door' });
          if (object.points.length === 0) return null;
          at = objects.length;
        } else if (desc.type === 'token') {
          // A Token is a chip at a point in Scene Space where the party stands
          // (ADR-0013); everything else has a sane default in the normalizeToken gate
          // (label "P", the ember chip colour, light None, darkvision 0). Like
          // a Light it needs a placement, and like a Wall/Door it has no Shared
          // axis (stripped by the normalizeObject gate). Its z-slot never
          // affects its light, so it just lands on top.
          if (![desc.x, desc.y].every(Number.isFinite)) return null;
          object = normalizeObject({ ...desc, id: this.#newId(), type: 'token' });
          at = objects.length;
        } else if (desc.type === 'group') {
          // A Group gathers Objects into one slot (ADR-0011). normalizeObject
          // recurses each child through the same gate and drops an illegal
          // nest (a Group, Fog, or the Camera), so the one-level rule holds
          // here for free. Its z-slot orders its members within the stack; a
          // freshly created Group lands on top like a drawn annotation, and
          // ticket 06's gather-selection reorders it into place.
          object = normalizeObject({ ...desc, id: this.#newId(), type: 'group' });
          at = objects.length;
        } else if (desc.type === 'overlay' || desc.type === undefined) {
          if (!isNonEmptyString(desc.file)) return null;
          if (![desc.w, desc.h].every(Number.isFinite) || desc.w <= 0 || desc.h <= 0) return null;
          const rect = defaultOverlay(found.scene.background, { w: desc.w, h: desc.h });
          object = normalizeObject({
            id: this.#newId(),
            type: 'overlay',
            file: desc.file,
            mime: desc.mime ?? '',
            ...rect,
            shared: desc.shared,
          });
          at = fogIndex(objects);
        } else {
          return null; // an unknown type is nothing
        }
        const nextObjects = objects.slice();
        nextObjects.splice(at, 0, object);
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/paste': {
        // Land a copied Object (ticket 03). Unlike object/add — which re-derives
        // an overlay's placement and lets each type keep its own birth defaults —
        // a paste trusts the descriptor the DM View already snapshotted: full
        // geometry and every state axis, run once through the shared normalizeObject
        // gate (which sanitizes each type uniformly and strips a Wall/Door's stray
        // Shared axis), then forced unlocked — a paste always arrives unlocked,
        // whatever the copy held (ADR-0011's per-placement lock ruling). The client
        // mints the id so it can pre-select the paste before the echo; that id is
        // accepted only in the crypto.randomUUID shape and only when fresh, like a
        // Drawing pass — anything else gets a server id. Lands on top of the stack,
        // like a drawn annotation. Groups ride this same command in ticket 06.
        const desc = message.object;
        if (!desc || typeof desc !== 'object') return null;
        if (!OBJECT_TYPES.includes(desc.type)) return null; // an unknown type is nothing
        const found = locateScene(campaigns, message.id);
        if (!found || !found.scene.background) return null;
        const objects = found.scene.objects ?? [];
        const id =
          typeof desc.id === 'string' && UUID_PATTERN.test(desc.id) && !objects.some((o) => o.id === desc.id)
            ? desc.id
            : this.#newId();
        // A pasted Group is one Object with a nested stack: its members must get
        // fresh ids too, or two pastes of the same Group would share child ids
        // (ADR-0011 / ticket 05's paste-recursion note). Their lock is stripped
        // like the Group's — a paste always arrives unlocked, top to bottom.
        const pasteDesc =
          desc.type === 'group' && Array.isArray(desc.children)
            ? {
                ...desc,
                children: desc.children.map((c) => ({ ...c, id: this.#newId(), locked: false })),
              }
            : desc;
        const object = normalizeObject({ ...pasteDesc, id, locked: false });
        // Refuse a shape that normalized to nothing — the same emptiness gates
        // object/add enforces per type, so a paste can't wedge an unpickable Object.
        if (normalizesToNothing(object)) return null;
        const nextObjects = [...objects, object];
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/restore': {
        // Put a removed Object back *exactly* as it was — the inverse a delete
        // needs once deleting is undoable (issue #104, ADR-0021). Neither of the
        // two commands that create an Object can do it: `object/add` mints a
        // fresh id, re-derives an overlay's placement and applies each type's
        // birth defaults, and `object/paste` forces unlocked, lands on top, and
        // re-mints a Group's children. Id churn is the real damage — every older
        // entry in the client's Undo History names the ids it edited, so a
        // restore that renames them quietly kills the rest of the stack.
        //
        // So a restore trusts the descriptor whole (one pass through the shared
        // normalizeObject gate, no defaults layered on): its id, its children's
        // ids, its lock, every axis, at the index it came from. The reducer stays
        // pure and history-free — this is an ordinary message that happens to be
        // the one an Undo sends.
        const desc = message.object;
        if (!desc || typeof desc !== 'object') return null;
        if (!OBJECT_TYPES.includes(desc.type)) return null; // an unknown type is nothing
        if (isFogLayer(desc) || desc.id === FOG_LAYER_ID) return null; // Fog is a layer, never restored
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const objects = found.scene.objects ?? [];
        const object = normalizeObject(desc);
        // The same emptiness gate paste enforces, so an Undo can't wedge an
        // invisible, unpickable Object into the stack.
        if (normalizesToNothing(object)) return null;
        // Sweep away any live copy of what we're restoring — the Object itself
        // and, for a Group, each of its members. That is what lets a single
        // restore undo an *ungroup*: the members are sitting loose at the top
        // level, and they leave it as the Group they belong to comes back.
        const sweeping = new Set([object.id, ...(object.children ?? []).map((c) => c.id)]);
        const rest = liftObjects(objects, sweeping);
        const toGroupId = message.toGroupId ?? null;
        if (toGroupId === null) {
          // A stale index (the Object stack shifted under the Undo History) clamps rather
          // than refusing: getting the Object back matters more than its slot.
          const at = Math.max(0, Math.min(rest.length, message.toIndex | 0));
          const nextObjects = rest.slice();
          nextObjects.splice(at, 0, object);
          const scenes = found.campaign.scenes.slice();
          scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
          return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
        }
        // Restoring a member back inside its Group (deleting one member leaves
        // the Group standing, so undo has to reach in). One level only: a Group
        // never nests inside a Group.
        if (object.type === 'group') return null;
        const gi = rest.findIndex((o) => o.id === toGroupId && o.type === 'group');
        if (gi === -1) return null;
        const children = (rest[gi].children ?? []).slice();
        children.splice(Math.max(0, Math.min(children.length, message.toIndex | 0)), 0, object);
        const nextObjects = rest.slice();
        nextObjects[gi] = normalizeObject({ ...rest[gi], children });
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/update': {
        // Edit-time geometry: the DM pans/scales an overlay (any of x/y/w/h) or
        // moves/resizes a measurement (origin/end points, plus its grid-cell
        // highlight flag). The patch merges onto the current Object and passes
        // through normalizeObject (the shared gate), so a stray message can never
        // wedge NaN geometry in. A patch that changes nothing returns null so no
        // needless broadcast fires. The Fog marker carries no geometry — it can
        // only be re-ordered — so it is never matched here.
        const patch = message.patch;
        if (!patch || typeof patch !== 'object') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const objects = found.scene.objects ?? [];
        // The target may be a top-level Object or a Group member (ADR-0011); the
        // Fog marker never matches. A grouped edit rewrites the member and
        // re-normalises its Group through the same locator.
        const located = locateObject(objects, message.objectId);
        if (!located) return null;
        const current = normalizeObject(located.object);
        const merged = { ...current };
        if (current.type === 'overlay') {
          // `rotation` is the spin about the rect's centre (ticket 03); x/y/w/h
          // stay the unrotated placement; `opacity` is the see-through slider.
          for (const k of ['x', 'y', 'w', 'h', 'rotation', 'opacity']) {
            if (Number.isFinite(patch[k])) merged[k] = patch[k];
          }
        } else if (current.type === 'measurement') {
          for (const k of ['origin', 'end']) {
            const p = patch[k];
            if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) merged[k] = { x: p.x, y: p.y };
          }
          if (typeof patch.highlight === 'boolean') merged.highlight = patch.highlight;
          if (Number.isFinite(patch.rotation)) merged.rotation = patch.rotation;
          // The same zero-size gate as object/add: a patch (say, Size set to 0)
          // must not collapse the shape into an invisible, unpickable Object.
          if (measurementPixels(merged) <= 0) return null;
        } else if (current.type === 'text') {
          // Words, box (wrap width; height auto-fits), font scale and the
          // formatting fields — each type-checked here, value-checked by the
          // normalizeObject gate below (unknown font/align fall back there).
          for (const k of ['x', 'y', 'w', 'size', 'outlineWidth', 'rotation', 'opacity']) {
            if (Number.isFinite(patch[k])) merged[k] = patch[k];
          }
          for (const k of ['text', 'font', 'fill', 'outlineColor', 'align']) {
            if (typeof patch[k] === 'string') merged[k] = patch[k];
          }
          if (typeof patch.bold === 'boolean') merged.bold = patch.bold;
          if (typeof patch.litBy === 'boolean') merged.litBy = patch.litBy;
          // The empty-Text gate, like the zero-size one above: a patch may not
          // erase the words (the client deletes the Object instead).
          if (merged.text.trim() === '') return null;
        } else if (current.type === 'drawing') {
          // Strokes replace wholesale (a stroke commit sends the whole run —
          // ticket 05); colour/thickness/rotation ride the same patch. Each is
          // type-checked here, value-checked by the normalizeObject gate below.
          if (Array.isArray(patch.strokes)) merged.strokes = patch.strokes;
          for (const k of ['thickness', 'rotation']) {
            if (Number.isFinite(patch[k])) merged[k] = patch[k];
          }
          if (typeof patch.color === 'string') merged.color = patch.color;
          if (typeof patch.litBy === 'boolean') merged.litBy = patch.litBy;
        } else if (current.type === 'light') {
          // Position and the emission knobs; Lit/Doused rides the same patch
          // (it is a Light-specific field, not one of the common axes). Each
          // is type-checked here, value-checked by the normalizeObject gate
          // below (junk colour/animation fall back there).
          for (const k of ['x', 'y', 'intensity', 'radius', 'falloff', 'speed']) {
            if (Number.isFinite(patch[k])) merged[k] = patch[k];
          }
          for (const k of ['lit', 'flicker']) {
            if (typeof patch[k] === 'boolean') merged[k] = patch[k];
          }
          for (const k of ['color', 'animation']) {
            if (typeof patch[k] === 'string') merged[k] = patch[k];
          }
        } else if (current.type === 'wall') {
          // The whole chain replaces wholesale (a vertex edit sends the full
          // point run — ticket 04); closing or opening the loop rides the
          // same patch. Type-checked here, value-checked by the gate below.
          if (Array.isArray(patch.points)) merged.points = patch.points;
          if (typeof patch.closed === 'boolean') merged.closed = patch.closed;
        } else if (current.type === 'door') {
          // Both endpoints replace wholesale like a wall's chain; the
          // Open/Closed flip — the hottest edit a Door takes — rides the
          // same patch (ticket 05).
          if (Array.isArray(patch.points)) merged.points = patch.points;
          if (typeof patch.open === 'boolean') merged.open = patch.open;
        } else if (current.type === 'effect') {
          // The region's Scene-Space geometry (a circle's centre and radius,
          // sent as a whole-or-partial `shape` patch — a move sends {x,y}, a
          // resize {r}) merges onto the current shape; the edge feather, the
          // colour and the density/speed knobs ride the same patch (ADR-0019).
          // Each is type-checked here, value-checked by the normalizeObject gate
          // below (a junk colour/kind or out-of-range knob falls back there).
          if (patch.shape && typeof patch.shape === 'object') {
            merged.shape = { ...current.shape, ...patch.shape };
          }
          for (const k of ['feather', 'density', 'speed']) {
            if (Number.isFinite(patch[k])) merged[k] = patch[k];
          }
          for (const k of ['color', 'kind']) {
            if (typeof patch[k] === 'string') merged[k] = patch[k];
          }
        } else if (current.type === 'token') {
          // Position (a chip drag), the 1–2 char label, the chip colour, and
          // the darkvision Vision — each type-checked here, value-checked by
          // the normalizeToken gate below (an over-long label, a junk colour or
          // a negative distance fall back there).
          for (const k of ['x', 'y']) {
            if (Number.isFinite(patch[k])) merged[k] = patch[k];
          }
          if (typeof patch.label === 'string') merged.label = patch.label;
          if (typeof patch.color === 'string') merged.color = patch.color;
          if (patch.vision && typeof patch.vision === 'object' && Number.isFinite(patch.vision.darkvision)) {
            merged.vision = { darkvision: patch.vision.darkvision };
          }
          // The embedded light rides the same patch (ADR-0013). `null` is None
          // (the preset picker's None chip, or clearing the light). An object
          // merges onto the current light — a preset chip sends the whole
          // slice, a knob or the On/Off chip a single field — over a default
          // Light when the Token was None, so turning one on from None works.
          // The normalizeToken gate re-runs the Light field logic below.
          if ('light' in patch) {
            if (patch.light === null) merged.light = null;
            else if (patch.light && typeof patch.light === 'object') {
              merged.light = { ...(current.light ?? normalizeLight({})), ...patch.light };
            }
          }
        }
        const object = normalizeObject(merged);
        // The strokeless gate, like the empty-Text one: a patch may not erase
        // every stroke (the client deletes the Object instead).
        if (object.type === 'drawing' && object.strokes.length === 0) return null;
        // The shapeless gate for a Wall: normalizeWall empties a chain below
        // its floor (2 open / 3 closed), and with no undo a patch may not
        // collapse a Wall into nothing (the client deletes it instead). A
        // Door's gate is the same shape — fewer than its two points empties.
        if ((object.type === 'wall' || object.type === 'door') && object.points.length === 0) return null;
        // The same emptiness gate as object/add: a patch (say, radius set to 0)
        // must not collapse the region into an unpickable Object — the client
        // deletes it instead.
        if (object.type === 'effect' && effectShapePixels(object) <= 0) return null;
        if (JSON.stringify(object) === JSON.stringify(current)) return null;
        const nextObjects = located.apply(object);
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/set-visible':
        // The play-time show/hide: hidden means gone from the DM View and the
        // Viewer alike; mirrors to the Viewer immediately for the Presented Scene.
        return this.#setObjectFlag(message, 'visible', message.visible);

      case 'object/set-shared':
        // The reveal axis: shared means the Viewer renders it; DM-only means the
        // players never see it (the DM View shows it in the DM signal instead).
        return this.#setObjectFlag(message, 'shared', message.shared);

      case 'object/set-lock':
        // Pin or release an Object so it can't be dragged/scaled at edit time.
        // Edit-only, so it never reaches the Viewer's rendering.
        return this.#setObjectFlag(message, 'locked', message.locked);

      case 'object/rename': {
        // The DM's own label for an object-list row. An empty (or whitespace)
        // name clears back to the list's derived per-type default; trimming
        // and the length cap live in the normalizeObject gate. The Fog marker
        // is skipped — it carries no name (ADR-0008).
        if (typeof message.name !== 'string') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const located = locateObject(found.scene.objects ?? [], message.objectId);
        if (!located) return null;
        const current = normalizeObject(located.object);
        const object = normalizeObject({ ...current, name: message.name });
        if (object.name === current.name) return null;
        const nextObjects = located.apply(object);
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/reorder': {
        // Change z-order by moving an entry within the Scene's stack (earlier =
        // underneath). The Fog marker rides the same message — dragging Fog up or
        // down is exactly how the DM controls what fog occludes (ADR-0008).
        // `reordered` returns null for a missing id or a no-op move, which we pass
        // straight through as "nothing changed".
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const nextObjects = reordered(found.scene.objects ?? [], message.objectId, message.toIndex);
        if (!nextObjects) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/remove': {
        // Drop an Object from the Scene. The server retires an overlay's image file
        // from disk after this applies (it reads the filename from the pre-change
        // state). No-op if the id is unknown; the Fog marker can never be removed —
        // fog is a permanent layer, only its position moves.
        if (message.objectId === FOG_LAYER_ID) return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        // A top-level id drops that slot — and a Group takes its members with it,
        // since they live inside the one entry (ADR-0011). A member id drops just
        // that member, leaving the Group (even emptied) in place.
        const located = locateObject(found.scene.objects ?? [], message.objectId);
        if (!located) return null;
        const nextObjects = located.apply(null);
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/group': {
        // Gather the named top-level Objects into one new Group (ADR-0011). The
        // members leave the main stack and become the Group's ordered children,
        // and the Group lands at the frontmost member's slot so it keeps the
        // pick's place in the stack. Needs at least two groupable members: Fog
        // and an existing Group can't be gathered (one level only), so a request
        // naming one is refused whole rather than silently dropping the bad id.
        const ids = Array.isArray(message.objectIds) ? message.objectIds : [];
        if (ids.length < 2) return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const objects = found.scene.objects ?? [];
        // Every id must name a distinct, groupable top-level Object.
        const seen = new Set();
        const members = [];
        for (const id of ids) {
          if (seen.has(id)) return null;
          seen.add(id);
          const o = objects.find((x) => x.id === id);
          if (!o || isFogLayer(o) || o.type === 'group') return null;
          members.push(o);
        }
        // Keep the members in their stack order inside the Group, and drop the
        // Group into the frontmost member's slot (the topmost index they hold).
        const memberSet = new Set(ids);
        const ordered = objects.filter((o) => memberSet.has(o.id));
        let slot = 0;
        for (let i = 0; i < objects.length; i++) if (memberSet.has(objects[i].id)) slot = i;
        const group = normalizeObject({ id: this.#newId(), type: 'group', children: ordered });
        // Rebuild the stack: everything not a member, with the Group inserted at
        // the frontmost member's old position (counting the members removed
        // before it so the slot lands where the pick's front sat).
        const before = objects.slice(0, slot).filter((o) => !memberSet.has(o.id));
        const after = objects.slice(slot + 1).filter((o) => !memberSet.has(o.id));
        const nextObjects = [...before, group, ...after];
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/ungroup': {
        // Dissolve a Group in place (ADR-0011): its members splice back into the
        // main stack at the Group's slot, in their child order, and the Group
        // entry disappears. The non-destructive counterpart to deleting a Group.
        // A no-op on anything that isn't a Group.
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const objects = found.scene.objects ?? [];
        const gi = objects.findIndex((o) => o.id === message.objectId && o.type === 'group');
        if (gi === -1) return null;
        const children = objects[gi].children ?? [];
        const nextObjects = [...objects.slice(0, gi), ...children, ...objects.slice(gi + 1)];
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'object/move': {
        // Relocate one or a whole selection of Objects across the two stacks the
        // list drag spans (ADR-0011): out of wherever each lives now (a top-level
        // slot or some Group's children) and into a new home — the main stack when
        // `toGroupId` is null, or a Group's children when it names one. This is the
        // one splice-between-two-stacks move drag-in / drag-out / child-reorder all
        // funnel through; `object/reorder` still owns a pure top-level shuffle.
        //
        // `objectIds` (a multi-select drag) moves the set as one contiguous block,
        // spliced in array order at the destination; the client sends them in
        // stack order (back→front), so the selection's on-screen z-order survives
        // the move. `objectId` is the one-id path. A Group in the batch, or Fog
        // anywhere, refuses the *whole* move into a Group — the drop snaps back
        // rather than land part of the selection wrong.
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const objects = found.scene.objects ?? [];
        const ids = Array.isArray(message.objectIds) ? message.objectIds : [message.objectId];
        // Resolve each id to its live Object, in the order given, skipping unknowns
        // and Fog (a layer, never an Object — it re-orders but never joins a move).
        const moving = [];
        const movingIds = new Set();
        for (const id of ids) {
          if (id === FOG_LAYER_ID || movingIds.has(id)) return null; // Fog can't move; a dup id is malformed
          const located = locateObject(objects, id);
          if (!located) continue;
          movingIds.add(id);
          moving.push(located.object);
        }
        if (moving.length === 0) return null;
        // The destination Group, or null for the main stack. A non-Group target,
        // or a Group that no longer exists, is nothing.
        const toGroupId = message.toGroupId ?? null;
        if (toGroupId !== null) {
          const dest = objects.find((o) => o.id === toGroupId);
          if (!dest || dest.type !== 'group') return null;
          // One level only: a Group never nests inside a Group (ADR-0011). (Fog
          // and the Camera are already refused — Fog above, a Camera isn't in the
          // stack.) One bad member refuses the whole block.
          if (moving.some((o) => o.type === 'group')) return null;
        }
        const toIndex = message.toIndex | 0;
        // Lift the whole moving set out first, then insert it as a block at the
        // destination — computed on the lifted stack so the drop index counts the
        // moved Objects' own slots as already gone (the flat-list drop measures it
        // that way). Lifting drops every moving id from its top-level slot and
        // from every Group's children in one pass.
        const lifted = liftObjects(objects, movingIds);
        let nextObjects;
        if (toGroupId === null) {
          const at = Math.max(0, Math.min(lifted.length, toIndex));
          nextObjects = [...lifted.slice(0, at), ...moving, ...lifted.slice(at)];
        } else {
          const gi = lifted.findIndex((o) => o.id === toGroupId);
          if (gi === -1) return null; // the Group was itself in the lifted set — nothing to drop into
          const g = lifted[gi];
          const kids = (g.children ?? []).slice();
          const at = Math.max(0, Math.min(kids.length, toIndex));
          kids.splice(at, 0, ...moving);
          const out = lifted.slice();
          out[gi] = normalizeObject({ ...g, children: kids });
          nextObjects = out;
        }
        // A move that lands the stack exactly where it stood changes nothing.
        if (JSON.stringify(nextObjects) === JSON.stringify(objects)) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'present': {
        // null clears the Viewer; any other value must name an existing scene.
        const sceneId = message.sceneId ?? null;
        if (sceneId !== null && !locateScene(campaigns, sceneId)) return null;
        if (sceneId === state.presentedSceneId) return null;
        return { ...state, presentedSceneId: sceneId };
      }

      // The DM's saved custom colours — a small app-wide palette (not per Scene),
      // persisted so the swatches survive reloads. Add appends (deduped), update
      // replaces one in place, remove drops one.
      case 'palette/add': {
        if (!validHex(message.color)) return null;
        const colors = state.customColors ?? [];
        const color = message.color.toLowerCase();
        if (colors.includes(color)) return null;
        return { ...state, customColors: [...colors, color] };
      }

      case 'palette/update': {
        const colors = state.customColors ?? [];
        const i = message.index;
        if (!Number.isInteger(i) || i < 0 || i >= colors.length || !validHex(message.color)) return null;
        const color = message.color.toLowerCase();
        if (colors[i] === color) return null;
        const next = colors.slice();
        next[i] = color;
        return { ...state, customColors: next };
      }

      case 'palette/remove': {
        const colors = state.customColors ?? [];
        const i = message.index;
        if (!Number.isInteger(i) || i < 0 || i >= colors.length) return null;
        return { ...state, customColors: colors.filter((_, j) => j !== i) };
      }

      default:
        return null;
    }
  }

  // Flip one of an Object's common axes (visible / shared / locked) — the three
  // object/set-* messages share this shape exactly. Only a real boolean lands;
  // an unchanged flag or an unknown id is a no-op; the Fog marker is skipped —
  // it carries none of the axes (ADR-0008). The flipped Object passes back
  // through the normalizeObject gate, so an axis a type doesn't carry (a
  // Wall's `shared`, ADR-0010) is stripped and reads as "nothing changed".
  #setObjectFlag(message, field, value) {
    if (typeof value !== 'boolean') return null;
    const state = this.#state;
    const found = locateScene(state.campaigns, message.id);
    if (!found) return null;
    // A Group carries its own axes and a member carries its own — the child-row
    // buttons flip the member's, the Group panel flips the Group's (ADR-0011).
    // The locator reaches either, one level deep; the Fog marker never matches.
    const located = locateObject(found.scene.objects ?? [], message.objectId);
    if (!located) return null;
    const current = normalizeObject(located.object);
    const object = normalizeObject({ ...current, [field]: value });
    if (JSON.stringify(object) === JSON.stringify(current)) return null;
    const nextObjects = located.apply(object);
    const scenes = found.campaign.scenes.slice();
    scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
    return { ...state, campaigns: withScenes(state.campaigns, found.ci, scenes) };
  }
}
