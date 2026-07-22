# Hidden Grid hides everywhere — no DM-only ghost

Type: task
Status: resolved

User ruling (2026-07-21): "Hiding the grid should completely hide it."

Before: the status-bar Grid toggle drove `grid.showOnViewer` — the Viewer
hid the grid, but the DM View kept rendering it as a muted dashed "DM-only"
ghost (spec story 23). That residue is exactly what the user was looking at
when they filed this.

## Answer

`gridLayer` now renders nothing at all when the Grid is hidden — both
screens agree. One exception, the show-wall-lines rule: while the **Grid
config tab** is open, a hidden Grid ghosts through in the old muted dashed
style, because dragging cell size and offsets against an invisible lattice
is a trap. Switching config tabs repaints the stage so the ghost comes and
goes with the tab; leaving the Config tool re-renders anyway.

The stored field keeps its historic `showOnViewer` name (schema churn for a
rename isn't worth it) — comments in grid.js/app.js record that off now
means off everywhere. Status-bar title and Grid-tab hint updated to say so.
Snap is geometry, not display: Shift-snap still works with the Grid hidden.

Supersedes spec story 23's "still shows here, muted" clause.

Verified against a sandbox copy on :4599 with playwright-cli: hidden → no
`.grid-layer` element at all on the DM stage (the scene under test had its
grid hidden already — the ghost the user saw is gone); Grid tab open →
`[data-dm-only]` ghost present; any other tab → gone again; toggle on →
normal layer back. Console clean. 394 tests green (client-only behaviour;
grid.js change is a comment).
