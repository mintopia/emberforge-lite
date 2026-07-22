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
import { defaultLighting, normalizeLighting } from '../public/light.js';
import {
  normalizeObject,
  isFogLayer,
  fogLayer,
  fogIndex,
  migrateLibrary,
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
        const object = normalizeObject({ ...desc, id, locked: false });
        // Refuse a shape that normalized to nothing — the same emptiness gates
        // object/add enforces per type, so a paste can't wedge an unpickable Object.
        if (object.type === 'overlay' && !isNonEmptyString(object.file)) return null;
        if (object.type === 'measurement' && measurementPixels(object) <= 0) return null;
        if (object.type === 'text' && object.text.trim() === '') return null;
        if (object.type === 'drawing' && object.strokes.length === 0) return null;
        if ((object.type === 'wall' || object.type === 'door') && object.points.length === 0) return null;
        const nextObjects = [...objects, object];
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
        const oi = objects.findIndex((o) => !isFogLayer(o) && o.id === message.objectId);
        if (oi === -1) return null;
        const current = normalizeObject(objects[oi]);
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
        if (JSON.stringify(object) === JSON.stringify(current)) return null;
        const nextObjects = objects.slice();
        nextObjects[oi] = object;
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
        const objects = found.scene.objects ?? [];
        const oi = objects.findIndex((o) => !isFogLayer(o) && o.id === message.objectId);
        if (oi === -1) return null;
        const current = normalizeObject(objects[oi]);
        const object = normalizeObject({ ...current, name: message.name });
        if (object.name === current.name) return null;
        const nextObjects = objects.slice();
        nextObjects[oi] = object;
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
        const objects = found.scene.objects ?? [];
        if (!objects.some((o) => !isFogLayer(o) && o.id === message.objectId)) return null;
        const nextObjects = objects.filter((o) => isFogLayer(o) || o.id !== message.objectId);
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
    const objects = found.scene.objects ?? [];
    const oi = objects.findIndex((o) => !isFogLayer(o) && o.id === message.objectId);
    if (oi === -1) return null;
    const current = normalizeObject(objects[oi]);
    const object = normalizeObject({ ...current, [field]: value });
    if (JSON.stringify(object) === JSON.stringify(current)) return null;
    const nextObjects = objects.slice();
    nextObjects[oi] = object;
    const scenes = found.campaign.scenes.slice();
    scenes[found.si] = { ...scenes[found.si], objects: nextObjects };
    return { ...state, campaigns: withScenes(state.campaigns, found.ci, scenes) };
  }
}
