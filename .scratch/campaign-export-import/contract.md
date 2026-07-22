# Campaign Export/Import — LOCKED implementation contract

Single source of truth for the three tickets. Agents MUST follow this exactly so
the shared surfaces (archive format, endpoints, store message, asset layout) line
up. Dependency chain: 01 (export + shared transfer helpers) → 02 (import server) →
03 (import UI). Dep already installed: `adm-zip@^0.6.0` (sync read+write).

## Archive format — `<CampaignName>.emberforge.zip`

- `campaign.json` (UTF-8 JSON):
  ```json
  {
    "format": "emberforge-campaign",
    "version": 1,
    "exportedAt": "<ISO 8601 string>",
    "appName": "EmberForge Lite",
    "campaign": { "id": "...", "name": "...", "scenes": [ ...verbatim subtree... ] }
  }
  ```
  `campaign` is the campaign object copied verbatim from `library.json`. It never
  contains `presentedSceneId` or `customColors` (those are library-level and are
  not part of a campaign object anyway).
- `scenes/<sceneId>/<filename>` — one entry per asset the subtree references,
  bytes copied as-is from `data/campaigns/<campaignId>/scenes/<sceneId>/<filename>`.
  `<sceneId>` here is the id AS IT APPEARS IN THE EXPORTED SUBTREE (original ids).

### Which files a subtree references (walk every scene)
- `scene.background?.file`
- `scene.fog?.file` (only when truthy — a null fog file means "unpainted")
- every object with a `.file`, **recursing into `group.children`** (an overlay can
  be a group member). Objects are in `scene.objects[]`; skip the fog-layer marker
  (`type: 'fog'` / id `'fog'`, no `.file`).

## Shared pure module — `server/transfer.js` (created in ticket 01, extended in 02)

Pure, no I/O, unit-testable. Exports:
- `EXPORT_FORMAT = 'emberforge-campaign'`, `EXPORT_VERSION = 1`.
- `collectAssetRefs(campaign)` → `[{ sceneId, file }]` (dedup exact pairs; walks
  scenes per rules above, recursing groups).
- `buildEnvelope(campaign, exportedAt)` → the campaign.json object above.
- `safeDownloadName(name)` → filesystem-safe base (no extension). Replace any char
  not in `[A-Za-z0-9-_ .]` with `-`, collapse repeats, trim; fallback `campaign`.
- (ticket 02 adds) `remapCampaignIds(campaign, newId)` → `{ campaign: <fresh-id
  subtree>, assetOps: [{ oldSceneId, newSceneId, file }] }`. Mints a fresh id for
  the campaign, every scene, every object, and every `group.children[].id` via the
  injected `newId()` factory (defaults to `crypto.randomUUID`). Group membership is
  positional (no id cross-refs) so ONLY each entity's own `id` changes. Asset
  filenames are kept; only the scene-folder id changes.
- (ticket 02 adds) `parseImport(zipBuffer)` → `{ campaign, error }` where `campaign`
  is the original-id subtree from the envelope, or `error` is one of the codes
  below. Steps, in order, short-circuiting to the first error:
  - zip won't parse / no `campaign.json` / bad JSON → `error: 'not-emberforge'`
  - `format !== EXPORT_FORMAT` → `error: 'not-emberforge'`
  - `version` is a number > EXPORT_VERSION → `error: 'newer-version'`;
    any other non-1 → `error: 'not-emberforge'`
  - `campaign` not an object, or `name` not a non-empty string, or `scenes` not an
    array → `error: 'invalid'`
  - some referenced `file` is not a plain safe filename (`file !== seg(file)`; import
    `seg` or re-implement the same collapse) → `error: 'invalid'`
  - a referenced `scenes/<sceneId>/<file>` entry is missing from the zip →
    `error: 'invalid'` (extra zip entries are ignored, never written)
- (ticket 02 adds) `IMPORT_ERROR_MESSAGES` map: `not-emberforge` → "This file isn't
  a valid EmberForge export.", `newer-version` → "This file was made by a newer
  version of EmberForge.", `invalid` → "This EmberForge export is damaged or
  incomplete." Server sends `{ error: <message> }`; client shows it verbatim.

## persistence.js — asset store additions

- (ticket 01) `read(campaignId, sceneId, filename)` → `Promise<Buffer|null>` (null
  on ENOENT). Reads `sceneDir(...)/seg(filename)`.
- (ticket 02) `removeCampaign(campaignId)` → `Promise<void>`. `rm(join(base,
  seg(campaignId)), { recursive: true, force: true })`. Used for import rollback and
  for deleting the replaced campaign's folder.

## server/index.js — endpoints (in `handleApi`, same regex-dispatch style)

### `GET /api/campaigns/:id/export` (ticket 01)
- `store.getState()`; find campaign by id → 404 `{ error: 'unknown campaign' }` if absent.
- `refs = collectAssetRefs(campaign)`. Build an `AdmZip()`; add `campaign.json`
  (`buildEnvelope(campaign, new Date().toISOString())`, pretty JSON). For each ref,
  `const bytes = await assets.read(campaign.id, ref.sceneId, ref.file)`; if non-null,
  `zip.addFile('scenes/' + ref.sceneId + '/' + ref.file, bytes)`. (A missing file is
  skipped, not a 500 — export reflects what's on disk.)
- Respond 200, headers: `Content-Type: application/zip`,
  `Content-Disposition: attachment; filename="<safeDownloadName(name)>.emberforge.zip"`.
  Body = `zip.toBuffer()`.

### `POST /api/import/peek` (ticket 02)
- Read body via `readBody(req, MAX_UPLOAD_BYTES)`. `parseImport(body)`.
- On error → `sendJson(res, 400, { error: IMPORT_ERROR_MESSAGES[error] })`.
- Else find a case-insensitive campaign-name match in `store.getState()`. Respond
  200 `{ ok: true, name, collisionId: <matchingCampaignId | null> }`. Writes NOTHING.

### `POST /api/import` (ticket 02) — commit
- Query `mode`: `new` (append / Keep Both) or `replace` with `target=<campaignId>`.
- `readBody` → `parseImport(body)`; on error → 400 with the mapped message.
- For `mode=replace`: verify `target` still names a campaign in current state; if
  not → 409 `{ error: 'The campaign to replace no longer exists.' }` (nothing written).
- `remapCampaignIds(campaign, randomUUID)` → `{ campaign: fresh, assetOps }`.
- Write assets FIRST, all-or-nothing: for each op, read zip entry
  `scenes/<oldSceneId>/<file>` and `await assets.save(fresh.id, newSceneId, file,
  bytes)`. Wrap in try/catch; on ANY failure → `await assets.removeCampaign(fresh.id)`
  then 500 `{ error: 'Import failed while writing files; nothing was changed.' }`.
- Only after all bytes land, apply the store message:
  - `new`:     `store.apply({ type: 'campaign/import', campaign: fresh })`
  - `replace`: `store.apply({ type: 'campaign/import', campaign: fresh, replaceId: target })`
  - If apply returns null → `await assets.removeCampaign(fresh.id)`; 409
    `{ error: 'Could not import this campaign.' }`.
- `commit(nextState)` (broadcasts + autosaves — the one funnel).
- For `replace` only, AFTER a successful apply+commit: `await assets.removeCampaign(target)`.
- Respond 200 `{ ok: true, campaignId: fresh.id }`.

## server/store.js — new reducer case `campaign/import` (ticket 02)

Add to `#reduce`. `message` = `{ type:'campaign/import', campaign, replaceId? }`.
The campaign already carries server-minted fresh ids.
```
case 'campaign/import': {
  const imported = importedCampaign(message.campaign); // validate+normalize, or null
  if (!imported) return null;
  const replaceId = message.replaceId ?? null;
  if (replaceId !== null) {
    const idx = campaigns.findIndex((c) => c.id === replaceId);
    if (idx === -1) return null;
    const old = campaigns[idx];
    const nextCampaigns = campaigns.slice();
    nextCampaigns[idx] = imported;                 // takes the old slot, keeps imported name
    const presentedGone = old.scenes.some((s) => s.id === state.presentedSceneId);
    return { ...state, campaigns: nextCampaigns,
             presentedSceneId: presentedGone ? null : state.presentedSceneId };
  }
  const name = uniqueCampaignName(campaigns, imported.name);
  return { ...state, campaigns: [...campaigns, { ...imported, name }] };
}
```
Helpers (module-scope in store.js; import `migrateSceneObjects` from objects.js —
add it to the existing objects.js import):
- `importedCampaign(raw)`: return null unless `raw` is an object, `raw.id` is a
  non-empty string, `raw.name` is a non-empty string, `raw.scenes` is an array, and
  every scene is an object with a non-empty string `id`. Otherwise return
  `{ id: raw.id, name: raw.name.trim(), scenes: raw.scenes.map(migrateSceneObjects) }`.
  (`migrateSceneObjects` is EXACTLY the per-scene gate the Store constructor already
  applies to every persisted scene — it normalises objects, keeps one fog marker,
  defaults lighting/playerVision. Same treatment a loaded-from-disk scene gets.)
- `uniqueCampaignName(campaigns, name)`: if no case-insensitive match among existing
  campaign names, return `name`; else return the first free `` `${name} (${n})` ``
  for n = 2, 3, … (case-insensitive comparison each time).

## Client — public/app.js + public/index.html

### Export button (ticket 01)
- In `renderCampaign()` `.row-actions` (index around app.js:1616, beside
  `campaign-rename`/`campaign-delete`), add FIRST a button:
  `data-action="campaign-export" data-id="${campaign.id}" title="Export campaign"
  aria-label="Export campaign …"` with a new `ICON_DOWNLOAD` inline SVG (tray+down
  arrow; match the stroke style of ICON_EDIT/ICON_TRASH near app.js:2800).
- Handle in the library delegated click switch (app.js ~4408): fetch
  `/api/campaigns/${encodeURIComponent(id)}/export`; if not ok, surface a brief error;
  else `blob()` → object URL → temp `<a download>` (name from the response
  `Content-Disposition`, fallback `${name}.emberforge.zip`) → click → revoke.
- The existing `summary .row-actions` guard already stops the `<details>` toggle;
  no new gesture wiring needed for a row button.

### Import button + collision dialog (ticket 03)
- Add an **Import** button in `.panel-head-actions` (index.html:38, BEFORE
  `#library-collapse`), `data-action="import-campaign"`, an upload/tray-up inline SVG,
  title/aria "Import campaign".
- New `<dialog class="modal" id="import-modal">` in index.html following the
  confirm-modal markup (`<form method="dialog">`, `value="…"` buttons, `returnValue`).
  Three outcomes via distinct button values: **Keep Both** (`value="keep"`,
  `btn--primary`, the default/autofocus), **Replace** (`value="replace"`,
  `btn--danger`, label `Replace "<Name>"`, body states the existing campaign and all
  its scenes will be permanently deleted), and Cancel (`value="cancel"`). A
  `collisionDialog({ name })` helper (mirror `confirmDialog`) resolves to
  `'keep' | 'replace' | null`.
- Wire the button in app.js (near the `new-campaign` handler ~4468, NOT in the
  library delegated switch since it lives in the header): open a hidden
  `<input type="file" accept=".zip">`; on change POST the file to
  `/api/import/peek`. On error → surface the server message. Else if `collisionId`
  is null → `POST /api/import?mode=new`. Else open `collisionDialog`: `keep` →
  `mode=new`; `replace` → `mode=replace&target=<collisionId>`; null → do nothing.
  Re-render comes from the state broadcast; on a commit error show the server message.
- Respect the button-focus ruling (blur a header button after a pointer click so it
  can't swallow Space+drag pan) and register any new stage-adjacent chrome with the
  select dispatcher if applicable — a header button + a modal generally don't touch
  the stage, but follow the existing header buttons' pattern.

## Tests (`node --test`; pattern in test/store.test.js — `seededStore`, `drive`)
- Ticket 01: `transfer.js` unit (collectAssetRefs walks groups + fog; safeDownloadName);
  export endpoint via `createServer` + temp dir asset store → zip has `campaign.json`
  with the envelope and a `scenes/<id>/<file>` per asset; 404 for unknown id.
- Ticket 02: store `campaign/import` — append dedupes name to "(2)"; replace takes
  the slot and clears `presentedSceneId` when the old campaign held it; rejects
  garbage (null). `remapCampaignIds` mints fresh ids incl. group children + returns
  assetOps. `parseImport` error codes. Full round-trip: export → import(new) yields a
  second campaign with all-fresh ids and assets on disk under the new folder.

## Working rules (from project memory)
- Commit each ticket straight to `main` (no feature branch). Integrator (main
  thread) reviews, runs `npm test`, restarts the live server after server/shared-core
  edits, and sandbox-verifies the Viewer on :4599 for the replace-clears-presented
  path before committing. Agents implement + add tests; they DO NOT commit or restart
  the live server.
