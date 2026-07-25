// Campaign Export/Import — the pure, I/O-free heart of the transfer feature.
//
// The server endpoints (index.js) and the store's import reducer lean on these
// helpers, but nothing here touches disk, the network, or the clock — every
// input arrives as an argument. That keeps the archive format, the asset walk,
// and the filename rules unit-testable in isolation, and keeps the one place
// that decides "which files does a campaign reference" from drifting between
// export (this ticket) and import (later tickets that extend this same file).
//
// A campaign exports as `<Name>.emberforge.zip`:
//   campaign.json          — the envelope below, wrapping the campaign subtree
//   scenes/<sceneId>/<file> — one entry per asset the subtree references
//
// Ticket 02 ADDs the import half — remapCampaignIds / parseImport /
// IMPORT_ERROR_MESSAGES — below the export helpers, so both directions share one
// module and one definition of "which files a subtree references".

import { randomUUID } from 'node:crypto';
import AdmZip from 'adm-zip';

// The envelope's format tag and version. A reader checks these first so a file
// from an unrelated app — or a future, incompatible EmberForge — is rejected
// before anything is trusted.
export const EXPORT_FORMAT = 'emberforge-campaign';
export const EXPORT_VERSION = 1;

// Walk a campaign subtree and return every asset it references as
// `[{ sceneId, file }]`, deduped on the exact pair. `sceneId` is the id AS IT
// APPEARS IN THE SUBTREE (original ids on export), which is also the on-disk
// folder name — so the caller can read the bytes and name the zip entry from
// the same pair.
//
// Per scene we collect, in order:
//   - the background image (`scene.background.file`)
//   - the fog mask (`scene.fog.file`) — only when truthy; a null fog file means
//     the Scene was never painted, so there is no mask on disk to carry
//   - every object carrying a `.file`, RECURSING into `group.children` (an
//     overlay can be a group member). The fog-layer marker is a bare
//     `{ id:'fog', type:'fog' }` row with no `.file`, so it falls out naturally
//     — but we skip it explicitly so intent is on the page, not implied.
export function collectAssetRefs(campaign) {
  const refs = [];
  const seen = new Set(); // `${sceneId}\u0000${file}` — dedup exact pairs
  const add = (sceneId, file) => {
    if (!file) return;
    const key = `${sceneId}\u0000${file}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ sceneId, file });
  };

  for (const scene of campaign?.scenes ?? []) {
    if (!scene || typeof scene !== 'object') continue;
    const sceneId = scene.id;
    add(sceneId, scene.background?.file);
    if (scene.fog?.file) add(sceneId, scene.fog.file);
    collectFromObjects(scene.objects, sceneId, add);
  }
  return refs;
}

// Recurse the content stack: any object with a `.file` is an asset; a group
// carries no file of its own but its children may. The fog-layer marker has no
// `.file`, so `add`'s falsy guard drops it — we don't special-case its id here.
function collectFromObjects(objects, sceneId, add) {
  for (const object of objects ?? []) {
    if (!object || typeof object !== 'object') continue;
    if (object.file) add(sceneId, object.file);
    if (object.type === 'group') collectFromObjects(object.children, sceneId, add);
  }
}

// Wrap a campaign subtree in the versioned envelope written to campaign.json.
// The campaign is embedded verbatim (id, name, scenes in order) — the caller
// hands us exactly the subtree from library.json; library-level fields
// (presentedSceneId, customColors) aren't part of a campaign object and so
// never appear. `exportedAt` is injected (an ISO 8601 string) so this stays
// pure and the endpoint owns the clock.
export function buildEnvelope(campaign, exportedAt) {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt,
    appName: 'EmberForge Lite',
    campaign,
  };
}

// Return a copy of a campaign subtree with every Scene's Tile Pyramid descriptor
// removed (ADR-0017). The Pyramid is a purely-local derived cache, never carried
// in a Campaign Export: export ships the background original alone and import
// rebuilds the Pyramid from it. Used on both ends — export strips the descriptor
// it would otherwise embed, and import discards any `tiles` block an older or
// tampered archive carries before regenerating. Pure: the input is untouched.
export function stripTiles(campaign) {
  const out = structuredClone(campaign);
  for (const scene of out?.scenes ?? []) {
    if (scene?.background?.tiles) delete scene.background.tiles;
  }
  return out;
}

// Turn a campaign name into a filesystem-safe download base (NO extension — the
// caller appends `.emberforge.zip`). The campaign name inside the JSON stays
// exact; this only sanitises the suggested filename. Any char outside the
// conservative `[A-Za-z0-9-_ .]` set becomes a dash; runs of dashes collapse to
// one, and leading/trailing dashes (and surrounding whitespace) are trimmed. An
// empty or all-unsafe name falls back to `campaign` so there is always a name.
export function safeDownloadName(name) {
  const base = String(name ?? '')
    .replace(/[^A-Za-z0-9\-_ .]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-\s]+|[-\s]+$/g, '');
  return base || 'campaign';
}

// --- Import half (ticket 02) -----------------------------------------------

// Collapse a path segment to something that can't traverse the tree: no
// separators, no '..'. This is the SAME rule persistence.js's `seg` enforces on
// the one client-controlled path segment (an asset filename) — kept duplicated
// here (rather than reaching across into the I/O module) so this stays a pure,
// import-free unit and the two definitions read identically. If one changes,
// the other must: an asset filename is safe only when `file === seg(file)`.
function seg(value) {
  return String(value).replace(/[/\\]/g, '').replace(/\.\.+/g, '.');
}

// Give an imported campaign an all-fresh identity so it can live alongside the
// one it was exported from (or any other copy) without an id collision. We mint
// a new id for the campaign, every scene, every object, and every group child —
// via the injected `newId()` so tests can assert on stable ids. Nothing else is
// touched: group membership is positional (children sit inside their group's
// entry, no id cross-references), so remapping each entity's own `id` keeps the
// tree self-consistent for free. Asset FILENAMES are kept verbatim — only the
// scene-FOLDER id changes — so `assetOps` pairs each referenced file's old scene
// id (its current on-disk folder / zip entry) with the fresh one to write under.
export function remapCampaignIds(campaign, newId = randomUUID) {
  const refs = collectAssetRefs(campaign); // files, keyed by ORIGINAL scene id
  const fresh = structuredClone(campaign);
  fresh.id = newId();

  const sceneIdMap = new Map(); // original scene id → fresh scene id
  for (const scene of fresh.scenes ?? []) {
    if (!scene || typeof scene !== 'object') continue;
    const nextId = newId();
    sceneIdMap.set(scene.id, nextId);
    scene.id = nextId;
    remapObjectIds(scene.objects, newId);
  }

  const assetOps = refs.map((ref) => ({
    oldSceneId: ref.sceneId,
    newSceneId: sceneIdMap.get(ref.sceneId),
    file: ref.file,
  }));
  return { campaign: fresh, assetOps };
}

// Mint a fresh id for every object in a stack, recursing group children — the
// same one-level shape collectAssetRefs walks. The Fog marker is a plain
// { id:'fog', type:'fog' } row; its id is a fixed sentinel the reducer keys on,
// so we leave it (a fresh uuid there would break isFogLayer). It carries no
// file, so it isn't an asset ref either — nothing downstream depends on its id.
function remapObjectIds(objects, newId) {
  for (const object of objects ?? []) {
    if (!object || typeof object !== 'object') continue;
    if (object.type === 'fog') continue; // the Fog marker keeps its sentinel id
    object.id = newId();
    if (object.type === 'group') remapObjectIds(object.children, newId);
  }
}

// Parse and validate an uploaded `.emberforge.zip`, returning the ORIGINAL-id
// campaign subtree from its envelope (`{ campaign }`) or the first failure code
// (`{ error }`). Pure: it inspects the buffer only — the caller remaps ids and
// writes bytes. The steps run in order and short-circuit to the first problem,
// so the error a user sees names the earliest thing wrong.
export function parseImport(zipBuffer) {
  // 1. It must be a zip that carries a parseable campaign.json envelope. Any
  //    failure to open, read, or JSON-parse it reads as "not one of ours".
  let zip;
  let envelope;
  try {
    zip = new AdmZip(zipBuffer);
    const entry = zip.getEntry('campaign.json');
    if (!entry) return { error: 'not-emberforge' };
    envelope = JSON.parse(entry.getData().toString('utf8'));
  } catch {
    return { error: 'not-emberforge' };
  }
  if (!envelope || typeof envelope !== 'object') return { error: 'not-emberforge' };

  // 2. Envelope format + version. A wrong (or missing) format tag is another
  //    app's file; a numeric version above ours is a newer EmberForge we can't
  //    safely read; any other non-1 version is malformed, not merely newer.
  if (envelope.format !== EXPORT_FORMAT) return { error: 'not-emberforge' };
  if (typeof envelope.version === 'number' && envelope.version > EXPORT_VERSION) {
    return { error: 'newer-version' };
  }
  if (envelope.version !== EXPORT_VERSION) return { error: 'not-emberforge' };

  // 3. The campaign subtree's own shape: an object with a real name and a
  //    scenes array. (The store's importedCampaign gate re-checks this before
  //    it touches state; catching it here turns it into the right user message.)
  const campaign = envelope.campaign;
  if (
    !campaign ||
    typeof campaign !== 'object' ||
    typeof campaign.name !== 'string' ||
    campaign.name.trim() === '' ||
    !Array.isArray(campaign.scenes)
  ) {
    return { error: 'invalid' };
  }

  // 4. Every asset the subtree references must be a plain, safe filename and
  //    must actually be present in the archive. An unsafe name (a separator or
  //    '..') could escape a Scene folder on write; a missing entry means the
  //    archive is incomplete. Extra zip entries are ignored — never written.
  for (const ref of collectAssetRefs(campaign)) {
    if (ref.file !== seg(ref.file)) return { error: 'invalid' };
    if (!zip.getEntry(`scenes/${ref.sceneId}/${ref.file}`)) return { error: 'invalid' };
  }

  return { campaign };
}

// The user-facing message for each import failure code. The server sends the
// mapped string as `{ error }`; the client shows it verbatim, so the wording
// lives here (one place) rather than being reinvented per call site.
export const IMPORT_ERROR_MESSAGES = {
  'not-emberforge': "This file isn't a valid EmberForge export.",
  'newer-version': 'This file was made by a newer version of EmberForge.',
  invalid: 'This EmberForge export is damaged or incomplete.',
};
