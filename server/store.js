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
import { defaultOverlay, normalizeOverlay } from '../public/overlays.js';
import { fogMaskSize } from '../public/fog.js';

// The shape a fresh install starts from, shared with persistence so a missing
// or unreadable save file falls back to exactly what an in-memory Store uses.
export function emptyLibrary() {
  return { campaigns: [], presentedSceneId: null, customColors: [], rev: 0 };
}

// A user-saved palette colour is a plain 6-digit hex. Kept as a small validated
// gate so a stray client message can't wedge junk into the persisted palette.
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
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
// 17-23). `overlays` is an ordered list of layered images (spec, stories 12-16);
// array order is the z-order (earlier paints underneath), each carries its own
// placement and a play-time `visible` toggle. Image bytes live on disk in the
// Scene's own asset folder; only this metadata is part of the library state.
// Keeping the factory in one place means later tickets extend the shape here and
// duplication/round-trips follow for free.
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
    overlays: [],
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

export class Store {
  #state;
  #newId;

  // `newId` is injectable so tests can assert on stable ids; production uses a
  // UUID. Deep-clones the seed so an external reference can't mutate our state.
  constructor(state = emptyLibrary(), { newId = randomUUID } = {}) {
    this.#state = structuredClone(state);
    this.#newId = newId;
  }

  // A defensive deep copy so callers can't mutate the source of truth in place.
  getState() {
    return structuredClone(this.#state);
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
        const name = isNonEmptyString(message.name) ? message.name.trim() : 'Untitled campaign';
        const campaign = { id: this.#newId(), name, scenes: [] };
        return { ...state, campaigns: [...campaigns, campaign] };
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
        const { file, w, h, mime } = message.background;
        const background = { file, w: w | 0, h: h | 0, mime: mime ?? '' };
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

      case 'scene/set-camera': {
        // The DM pans/zooms the Camera. The client sends a rect it has already
        // clamped with the shared core; the store clamps again as the authority,
        // so a stray or stale message can never leave the Camera off the map or
        // off 16:9. A no-op rect returns null so no needless broadcast fires.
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
          current.h === camera.h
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

      case 'overlay/add': {
        // The server writes the image into the Scene's asset folder first, then
        // applies this to record the descriptor. `overlay` carries the file, its
        // mime, and the image's native pixel size (w, h) — used only to place and
        // aspect-fit it; the stored overlay's own w/h are its placed size. Overlays
        // layer on Scene Space, so the Scene must already have a background.
        const desc = message.overlay;
        if (!desc || typeof desc !== 'object' || !isNonEmptyString(desc.file)) return null;
        if (![desc.w, desc.h].every(Number.isFinite) || desc.w <= 0 || desc.h <= 0) return null;
        const found = locateScene(campaigns, message.id);
        if (!found || !found.scene.background) return null;
        const rect = defaultOverlay(found.scene.background, { w: desc.w, h: desc.h });
        const overlay = normalizeOverlay({
          id: this.#newId(),
          file: desc.file,
          mime: desc.mime ?? '',
          ...rect,
          visible: true,
        });
        const overlays = [...(found.scene.overlays ?? []), overlay];
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], overlays };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'overlay/update': {
        // Edit-time placement: the DM pans/scales an overlay. The patch carries any
        // of x/y/w/h in Scene Space; it merges onto the current overlay and passes
        // through normalizeOverlay (the shared gate). A patch that changes nothing
        // returns null so no needless broadcast fires. Never repositions during
        // play — the client only sends this from the edit surface (spec, story 13).
        const patch = message.patch;
        if (!patch || typeof patch !== 'object') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const overlays = found.scene.overlays ?? [];
        const oi = overlays.findIndex((o) => o.id === message.overlayId);
        if (oi === -1) return null;
        const current = normalizeOverlay(overlays[oi]);
        const merged = { ...current };
        for (const k of ['x', 'y', 'w', 'h']) {
          if (Number.isFinite(patch[k])) merged[k] = patch[k];
        }
        const overlay = normalizeOverlay(merged);
        if (JSON.stringify(overlay) === JSON.stringify(current)) return null;
        const nextOverlays = overlays.slice();
        nextOverlays[oi] = overlay;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], overlays: nextOverlays };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'overlay/set-visible': {
        // The one overlay edit that happens live during play: toggling visibility,
        // which mirrors to the Viewer immediately for the Presented Scene (spec,
        // stories 14-15). Persistent per Scene like any other overlay state.
        if (typeof message.visible !== 'boolean') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const overlays = found.scene.overlays ?? [];
        const oi = overlays.findIndex((o) => o.id === message.overlayId);
        if (oi === -1) return null;
        const current = normalizeOverlay(overlays[oi]);
        if (current.visible === message.visible) return null;
        const nextOverlays = overlays.slice();
        nextOverlays[oi] = { ...current, visible: message.visible };
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], overlays: nextOverlays };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'overlay/set-lock': {
        // Pin or release an overlay so it can't be dragged/scaled at edit time.
        // Persistent per Scene like visibility; edit-only, so it never reaches the
        // Viewer's rendering. No-op for a missing id or an unchanged flag.
        if (typeof message.locked !== 'boolean') return null;
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const overlays = found.scene.overlays ?? [];
        const oi = overlays.findIndex((o) => o.id === message.overlayId);
        if (oi === -1) return null;
        const current = normalizeOverlay(overlays[oi]);
        if (current.locked === message.locked) return null;
        const nextOverlays = overlays.slice();
        nextOverlays[oi] = { ...current, locked: message.locked };
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], overlays: nextOverlays };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'overlay/reorder': {
        // Change z-order by moving an overlay within the Scene's list (earlier =
        // underneath). Edit-time only. `reordered` returns null for a missing id or
        // a no-op move, which we pass straight through as "nothing changed".
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const nextOverlays = reordered(found.scene.overlays ?? [], message.overlayId, message.toIndex);
        if (!nextOverlays) return null;
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], overlays: nextOverlays };
        return { ...state, campaigns: withScenes(campaigns, found.ci, scenes) };
      }

      case 'overlay/remove': {
        // Drop an overlay from the Scene. The server retires the image file from
        // disk after this applies (it reads the file to remove from the pre-change
        // state). No-op if the id is unknown.
        const found = locateScene(campaigns, message.id);
        if (!found) return null;
        const overlays = found.scene.overlays ?? [];
        if (!overlays.some((o) => o.id === message.overlayId)) return null;
        const nextOverlays = overlays.filter((o) => o.id !== message.overlayId);
        const scenes = found.campaign.scenes.slice();
        scenes[found.si] = { ...scenes[found.si], overlays: nextOverlays };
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
}
