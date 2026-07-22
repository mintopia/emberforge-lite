# Import: endpoint, all-or-nothing validation, Keep Both / Replace

Type: feature
Status: resolved

## Confirmed design

- `POST /api/import` takes the zip body plus a resolution parameter:
  `mode=new` (no collision, or Keep Both) or `mode=replace&target=<id>`.
  The client decides the mode after a collision check (see ticket 03) —
  the server re-verifies before acting.
- Validation, in order, before anything is committed:
  1. Envelope: `format === "emberforge-campaign"`, `version === 1`;
     unknown/newer version → clear "made by a newer version" error.
  2. Structural validation of the campaign subtree (shapes the store
     accepts — reuse/extend the store's existing validators).
  3. Every asset referenced by the subtree (`background.file`, overlay
     `file`s, `fog.file`) exists in the archive; extra archive entries are
     ignored, never written.
  4. Every entry path passes the existing `seg()` sanitiser in
     `server/persistence.js` — no traversal, no absolute paths.
- Fresh UUIDs minted for campaign, scenes, and all objects; asset
  filenames keep their names under the new ids' folders; intra-scene
  object references (group membership) remapped consistently.
- Assets written to `data/campaigns/<newId>/...` first; the campaign
  enters `library.json` only after all bytes are on disk. Any failure →
  partial folder removed, state untouched, one clear error returned.
- **Keep Both**: name suffixed "(2)", "(3)", … until free (case-insensitive
  comparison). Appended to the library list.
- **Replace**: new campaign takes the old one's index in the campaign
  list; old subtree + `data/campaigns/<oldId>/` deleted only after the new
  one has fully landed. If the old campaign held the Presented Scene,
  clear `presentedSceneId` (Viewer goes blank). Single state broadcast.
- Restart the dev server after server-side work; verify Viewer behaviour
  in the :4599 sandbox, not on the live server.
