# Walls and Doors are light-blocking Objects with no Shared axis; ambient is never occluded; walls fuse endpoint-to-endpoint only

Walls and Doors are the sixth and seventh Object types in the unified
`objects[]` stack (ADR-0007): `{ id, type: 'wall', visible, locked, points,
closed }` and `{ id, type: 'door', visible, locked, points, open }`. A Wall is
a chain of straight segments in Scene Space — open or closed, infinitely thin,
minimum 2 points open / 3 closed. A Door is exactly one segment with an
Open/Closed state; a new Door is born Closed, because a door dropped into a
doorway should seal it immediately. This picks up the future direction ADR-0004
deferred and supersedes the "occlusion is out of scope" clauses of ADR-0004 and
ADR-0009. Like Lights, their z-slot is inert — occlusion doesn't stack.

The surprising part: **they are the first Objects without the Shared axis.**
Wall and Door lines are DM chrome — players never see the geometry, only its
effect as shadow — so azure/DM-signal semantics ("what can players see?") have
nothing to attach to. A visible Wall (or Closed Door) always occludes *both*
views; Hidden removes the line and the blocking together. We considered
mirroring Light's symmetry (a DM-only Wall occluding the DM View only) and
rejected it: an occluder players can't see but the DM's lighting ignores has no
table use, and the axis would exist only to confuse. Fog already established
that a stack-dweller may carry fewer axes than the glossary default. Because
walls are never player-visible, their DM-View colours deliberately avoid the
azure/DM signal palette (dedicated wall and door hues; an Open Door renders
gapped), and a view-local, never-persisted "show wall lines" toggle declutters
the DM View without touching behaviour — the Wall/Door tools force lines back
on while active, since editing invisible geometry is a trap.

**Occlusion clips placed Lights only; Ambient Light is never blocked.** Ambient
is by definition positionless — "the light every point receives" — so nothing
can stand between it and a point; a sealed room under steel-blue moonlight
stays steel-blue. The rejected alternative (closed polygons create
ambient-free interiors) drags inside/outside polygon math into the model and is
undefined for open chains, which the Door-split operation produces routinely.
The table idiom instead: to model daylight that stops at the walls, place
wide-radius Lights *outside* — the walls do the rest. Shadows are hard-edged
(soft penumbras would mostly blur away in the reduced-resolution lighting
buffer of ADR-0009), computed as per-Light visibility clips inside the existing
lighting layer. The exemption matrix of ADR-0009 is untouched: walls change
illumination, not who receives it. Vision, when it arrives (ADR-0004), reuses
these same occluders.

**Topology is deliberately dumb: endpoint-to-endpoint fusing at draw-finish
only.** Finishing a wall whose end lands on another wall's open end fuses the
chains into one Wall (the older wall's id, name, and axes survive); landing
both ends on the two open ends of the same wall closes it. There is no
T-junction welding — a wall drawn into the middle of another's segment stays a
separate Object, because light-blocking doesn't care and 3-way vertices would
wreck the flat points-array schema. Vertex-drag never fuses (editing stays
side-effect-free), and Locked walls never merge (fusing is an edit).
Converting a Wall segment into a Door (Door tool, click the segment) splits
the Wall — a closed loop becomes one open chain, an open chain becomes two —
and deleting that Door leaves the gap: a known, accepted asymmetry. The repair
is the feature itself — draw a bridging wall across the gap and the chains
fuse back. Nothing enforces that a Door actually plugs its doorway; that's the
same trust we extend to hand-painted Fog, aided by ~10-screen-pixel endpoint
snapping in both tools.
