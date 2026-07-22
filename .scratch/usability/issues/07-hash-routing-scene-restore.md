# Hash routing: refresh returns to the scene you were editing

Type: feature
Status: resolved

User request (2026-07-22): "Browser navigation API should be used so
refreshing the page goes to the scene the user was already on."

## Confirmed design

- Hash routing: `#/campaign/<id>/scene/<id>`, pushed via the history API on
  every `openForEditing` — back/forward walk the DM's scene-switch history.
  Zero server changes (the static server of ADR-0001/0002 keeps serving one
  page).
- On load, the hash wins over today's fallback; a stale/unknown id (deleted
  scene) falls back to the existing reconcile (Presented Scene, else first).
- Hash changes from back/forward navigate without pushing (no loops);
  campaign switches update the hash too.
