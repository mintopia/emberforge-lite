# 09 — An end drawn onto any wall vertex connects

Type: task
Status: resolved

User request (2026-07-22): "Need to be able to join an end of a wall onto any
vertex of another wall and have them connect."

Before, the trace snap only offered *open ends of open walls* — an interior
corner or a closed loop's vertex couldn't be hit exactly, so walls drawn
"into" a room corner left hairline gaps (and lights leaked through them).

## Answer

The Wall tool's snap cascade gains a rung: **open end → any wall vertex →
Shift grid → raw**. The core grew `wallVertices` (every vertex of every
visible wall — ends, interiors, and loop corners alike; locked walls offer
all of theirs since the weld edits only the new chain; hidden offer none) and
`nearestWallVertex` (same contract as `nearestOpenEnd`: strictly nearer wins,
dead ties keep the older wall). Every click while tracing resolves through
it, not just the final end, and the existing snap ring marks the landing.

**Connect means weld, not merge.** Landing on an interior vertex puts the
exact same 0.01-px-rounded coordinates in both chains — which is everything
occlusion cares about — while the Objects stay separate: the flat points
array cannot branch at a T-junction (ADR-0010's "no T-junction welding"
stands; fusing remains endpoint-to-endpoint at draw-finish, unchanged, and
open ends outrank vertices in the cascade because a fuse is the stronger
connect). ADR-0010's snap clause ("~10-screen-pixel endpoint snapping")
widens in practice to all vertices; the ADR's object-model decisions are
untouched.

3 new tests, 397 green. Verified on a sandbox copy: a click ~4 screen px off
a loop's corner stored the weld byte-identical to the corner
(2363.92, 2053.6), Objects separate, console clean.

## Comments

**Drag welds too (user: "Yes", 2026-07-22).** A dragged vertex now sticks to
other walls' vertices within the same 10-screen-px reach (own wall excluded);
weld first, Shift grid as the fallback. Still never a fuse — merging stays a
draw-finish move (ADR-0010).

**Pick-priority hard lesson (same day).** The first cut let any vertex snap
outrank the Wall tool's pick. On a hand-traced wall dense with corners
(Icespire's 73-vertex perimeter), nearly every point of the line is within
snap reach of some corner — the wall became unpickable and presses spawned
phantom traces. Now only an **open end** (fuse aim, carries `which`) outranks
the pick; a plain vertex weld doesn't. To start a welded trace at a corner,
press just OFF the line — the weld reaches 10px, the hit stroke only 7.
Verified: dense wall picks fine mid-line; drag released ~6px from another
wall's end stored byte-identical coordinates.
