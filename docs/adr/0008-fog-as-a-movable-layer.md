# Fog is a movable layer inside the Object stack, not a fixed top layer

Fog occupies a position **within** a Scene's ordered Object stack (ADR-0007)
rather than the fixed slot it held in the original layer cake (map → overlays →
grid → fog → ephemeral → camera). The DM can drag Fog up or down among the
Objects in the inspector's object list; Objects ordered below Fog are occluded by
it, Objects above it float over it. Fog's raster payload still lives where it
always did — the per-Scene `{ file, w, h, rev }` descriptor plus the PNG on disk
(ADR-0003, ADR-0006); only its **z-position** joins the stack, stored as its
place in the ordering. Fog is a layer, not an Object: it can't be hidden, locked,
or shared, only re-ordered.

This matters most on the Viewer, where fog is solid black. With Fog fixed on top,
every shared annotation was forced under it, so a shared Text or Drawing in a
not-yet-revealed area would still be swallowed by fog — the DM could never place a
"you are here" marker or a route arrow that reads over an unexplored region. With
Fog as a movable layer, the DM decides per-annotation: keep a secret label below
Fog (revealed only as the map is uncovered, so it can't leak room names into the
dark) or lift a live marker above Fog to float over everything. The DM View is
unaffected either way — fog is a translucent tint there, so the DM always sees
through it.

The rejected alternative was a per-Object "above fog" boolean. It expresses the
same power but adds a second occlusion branch to reason about on every Object and
a control that only makes sense relative to a layer the DM can't see in the
stack. Making Fog a visible, draggable row instead means occlusion is just
z-order — the same mental model as everything else in the list, and no new
per-Object state. The cost is that Fog is now a slightly special row (draggable
but without the eye/lock/share affordances its neighbours have) and that the
ordering must carry a non-Object marker for Fog's slot; both are contained. A
future reader wondering why Fog sits in the object list at all, or why occlusion
is controlled by dragging rather than a flag, should find the reason here.
