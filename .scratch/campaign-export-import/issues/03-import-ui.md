# Import UI: library-level button, file picker, collision dialog

Type: feature
Status: resolved

## Confirmed design

- An **Import** action at library level, next to "New Campaign" (it also
  produces a new campaign). Opens a file picker filtered to `.zip`.
- Client reads the campaign name from the chosen file's `campaign.json`
  (or asks the server to peek) and checks it against existing campaign
  names, case-insensitively:
  - No match → `POST /api/import` with `mode=new`, no dialog.
  - Match → modal with the collision choice:
    - **Keep Both** (default): "imports as \"<Name> (2)\"".
    - **Replace "<Name>"**: explicit, clearly-worded destructive option —
      states the existing campaign and all its scenes will be deleted.
  - Cancel closes with no effect.
- On success the library re-renders from the state broadcast; the imported
  campaign is visible (appended, or in the replaced campaign's position).
- On failure show the server's single clear error ("This file isn't a
  valid EmberForge export" / "made by a newer version of EmberForge").
- Deferred: drag-and-drop of a zip onto the library.
- Chrome must register with the select dispatcher / respect the existing
  gesture traps (stage-gesture and button-focus rulings) like any new
  DM View chrome.
