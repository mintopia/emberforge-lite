# A Scene's content is one ordered list of typed Objects; Measurements persist

Overlays, Text, Drawings, and Measurements are stored as a single ordered
`objects[]` array on a Scene, each entry a typed record
`{ id, type: overlay|text|drawing|measurement, visible, shared, locked, …typeSpecific }`.
Array order **is** the z-order (last paints on top). This supersedes the old
separate `overlays[]` array and, notably, makes **Measurements persistent** —
reversing their previous definition as ephemeral, relay-only shapes cleared on
scene change (spec story 44, old `CONTEXT.md`).

The alternative was per-type arrays (`overlays[]`, `texts[]`, `drawings[]`,
`measurements[]`) each carrying an explicit `z` field, merged and sorted for
rendering and for the inspector's object list. We rejected it: the product's UX
is a single flat, freely-interleaved layer list (a drawing can sit between two
overlays), so with per-type arrays the "one stack" becomes a computed merge and
every reorder has to rewrite `z` across four arrays to keep a total order. One
array makes order intrinsic (an array splice), makes the common axes
(`visible`, `shared`, `locked`) and the reducer messages uniform, and lets the
inspector list *be* the array. The type discriminator keeps geometry
type-specific: a shared list-core owns the common fields and reorder, while the
existing per-type cores (`overlays.js`, new `text.js`/`drawing.js`, `measure.js`)
each normalise their own geometry behind the same Seam-A contract (ADR-0005).

The `overlay/*` reducer messages generalise to `object/*`
(`add`/`update`/`set-visible`/`set-shared`/`set-lock`/`reorder`/`remove`).

Rotation (added with the unified selection, ticket 03): Overlays and square
Measurements carry a persisted `rotation` in degrees, wrapped to [0, 360) and
rendered by both views as a spin about the shape's centre — `x/y/w/h` (and the
square's `origin`/`end`) stay the unrotated placement. Ruler, cone and circle
Measurements do **not** carry the field meaningfully: their orientation already
lives in the `origin`→`end` vector, so the rotation gesture swings those points
about the shape's natural pivot instead of writing a second, redundant angle —
a ruler about its midpoint (both endpoints move), a cone about its apex, a
circle about its centre (its origin). The Camera never rotates (the Viewer is
an axis-aligned crop).
Every Object gains two independent axes — `visible` (off ⇒ hidden on both DM and
Viewer) and `shared` (off ⇒ Viewer never sees it; the DM sees it semi-opaque,
except a Measurement, which recolours to the DM signal instead). Existing
Overlays migrate in place as `type:'overlay', shared:true`, preserving today's
"a visible overlay is on the players' screen" behaviour; new Objects default
`shared:false` so the DM composes privately then reveals.

Chosen because the whole feature set — a vector-tool object list with drag
reorder, per-row visible/lock/share, unified selection and handles — is far
simpler over one ordered, uniformly-shaped collection than over four parallel
ones, and because promoting Measurements to Objects is what the object list
asked for: the same lock/visible/share/reorder controls can't sensibly act on a
shape that evaporates on scene change. The cost is a real data migration (the
persisted `overlays[]` becomes `objects[]`) and overturning a deliberate earlier
decision; we accept it because ephemerality was never load-bearing for
Measurements beyond "don't clutter" — and the object list gives the DM explicit
control over clutter instead. Pings stay ephemeral (ADR-0002 relay channel):
they auto-expire and are never managed in the list, so they are not Objects. A
future reader wondering why Measurements now save to disk, or why there is one
`objects[]` array instead of a tidy array per type, should find the reason here.
