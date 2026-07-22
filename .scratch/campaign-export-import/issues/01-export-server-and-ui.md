# Export: zip endpoint + download action on the campaign row

Type: feature
Status: resolved

User request (2026-07-22): "Export and Import of a campaign and all its
scenes and configuration."

## Confirmed design

- Add one small zip dependency (`yazl`, or `adm-zip` if we want a single
  dep for both directions) — the project's second dependency after `ws`.
- `GET /api/campaigns/:id/export` streams a zip:
  - `campaign.json` — envelope `{ format: "emberforge-campaign",
    version: 1, exportedAt, appName }` wrapping the campaign's
    `library.json` subtree verbatim (name, scenes in order, objects).
    `presentedSceneId` and `customColors` never appear.
  - `scenes/<sceneId>/<file>` for every background, overlay image, and
    `fog.png` referenced by the subtree — bytes copied as-is from
    `data/campaigns/<campaignId>/scenes/<sceneId>/`.
  - `Content-Disposition: attachment;
    filename="<CampaignName>.emberforge.zip"` (name sanitised for the
    filesystem, campaign name inside the JSON stays exact).
- Export is read-only — exports whatever is currently saved on disk.
- DM View: an **Export** action alongside the existing campaign-row
  actions (rename/delete) — same chrome language, no new metaphors
  (door-state design ruling). Triggers a plain browser download; nothing
  modal, no options.
