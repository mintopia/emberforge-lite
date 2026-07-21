# Snap size: a status-bar fraction choice for the Shift-snap lattice

Type: task
Status: resolved

User request (2026-07-21): "Need to be able to adjust the snap to grid size,
I need one size smaller than now, for drawing walls, but want this to be
selectable by DMs, express as a fraction of current rendered grid
(1/8, 1/4, 1/2, 1)."

## Answer

A **⌗ ⅛ ¼ ½ 1** segmented group joins the status bar (after Work light).
View-local, never persisted or synced — the same class of bench control as
zoom and the work light. ½ is the historic default and stays it.

The pure core carries the meaning: `snapPointToGrid(grid, p, fraction = 0.5)`
and `snapLengthToGrid(grid, len, fraction = 0.5)` take a lattice pitch of
`fraction × cell` on square grids; `SNAP_FRACTIONS = [1, ½, ¼, ⅛]` is the
legal set and junk coerces to ½ (degrade to the historic behaviour, never a
zero step). **Hex grids ignore the fraction** — centres are the only lattice
a staggered layout honestly offers, so the control is inert on hex Scenes.

All six Shift-snap call sites pass the live view-local `snapFraction`: group
move, overlay Shift-resize (snapLengthToGrid), Measurement grip drag, Light
drag, the Wall tool's trace resolve, and the wall vertex drag. Reading it
live means switching sizes mid-gesture takes effect on the next pointer move.

The default parameter keeps the server (store.js imports the grid core) and
every old caller byte-identical; server restarted anyway per the shared-core
rule. 3 new tests, 394 green.

Verified against a sandbox copy on :4599 with playwright-cli: with ¼ chosen,
a Shift-traced wall's stored points landed exactly on the 35 px quarter-cell
lattice of a 140 px grid — positions that the old half-cell lattice cannot
produce.
