# Campaign Export / Import — one zip per Campaign, in and out

Grilled with the user (`/grill-with-docs`, 2026-07-22); this map is the
confirmed design. The format/identity decision lives in **ADR-0015**;
vocabulary in `CONTEXT.md` (new **Campaign Export** term).

## Confirmed decisions (one line each — detail in the tickets)

- **Purpose**: one feature serves backup, machine-to-machine moves, and
  DM-to-DM sharing. Unit is a single **Campaign** — never the whole
  library, never a lone scene.
- **Artifact**: `<CampaignName>.emberforge.zip` — `campaign.json` (campaign
  subtree + versioned envelope) plus `scenes/<sceneId>/` image folders
  mirroring `data/campaigns/`. Adds the project's second dependency (a
  small zip lib).
- **Contents**: everything the Campaign owns, including each scene's
  `fog.png` (painted fog *and* Explored travel). Excluded:
  `presentedSceneId`, `customColors` (workspace config, not campaign
  config).
- **Import identity**: fresh UUIDs throughout, always. Collision is by
  case-insensitive **name** match only.
- **Collision prompt**: no collision → silent import as a new campaign.
  Collision → DM chooses **Keep Both** (default; arrives as "Name (2)",
  incrementing until free) or **Replace**.
- **Replace**: imported campaign takes the old one's library position; old
  subtree + asset folder deleted only *after* the new one fully lands. If
  the replaced campaign held the Presented Scene, `presentedSceneId`
  clears and the Viewer goes blank — the DM re-presents deliberately.
- **All-or-nothing import**: envelope version check, structural validation,
  every referenced asset present in the archive, entry paths sanitised via
  the existing `seg()` guard. Any failure → nothing changes, partial
  writes removed, one clear error to the DM.
- **UI**: Export sits with the existing per-campaign actions (rename/
  delete), downloads via the browser. Import sits at library level next to
  "New Campaign", `.zip` file picker; collision dialog only when needed.
- **API**: `GET /api/campaigns/:id/export`, `POST /api/import`.
- **Deferred**: drag-and-drop import, palette portability, scene-level
  export.

## Tickets

1. `01-export-server-and-ui.md` — zip dep, export endpoint, download action
2. `02-import-server.md` — import endpoint, validation, keep-both/replace
3. `03-import-ui.md` — library-level Import button + collision dialog
