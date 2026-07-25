# Effect Regions are Objects that play a shape-clipped, edge-feathered atmosphere; their z-order is live and they animate on local clocks

An **Effect** is a new Object type in the unified `objects[]` stack (ADR-0007):
`{ id, type:'effect', visible, shared, locked, kind, shape, feather, color, density, speed }`.
Like every Object it gets the list row, rename, selection, and the
Visible/Shared/Locked axes for free; and like a Light (ADR-0009) it is **born
Shared** — an Effect is stagecraft aimed at the players' screen, so one placed
DM-only by default would read as broken. `kind` is the effect variety (the
flagship is `arcane` — a slow shimmer of orbiting glints, runic glow, and
drifting dust); further kinds (embers, mist, …) ride the same rails without
touching the model.

`shape` is the region the effect fills, discriminated: **`polygon`** (a
Scene-Space point chain, traced like a Wall), **`rect`** (`x,y,w,h,rotation`,
reusing the Overlay resize/rotate paths verbatim), or **`circle`** (`x,y,r`).
`feather` is the soft inset over which the effect fades to nothing at the
boundary — a gradient-alpha mask, never a hard clip, so a region never shows a
cut line. The freeform polygon is the load-bearing shape (its own
bounds/selection/handles); rect and circle are fixed primitives that follow
nearly for free.

**Unlike a Light, an Effect's z-slot is live.** A Light composites into one
lighting buffer regardless of its stack index (ADR-0009); an Effect is a painted
layer with a real place in the cake, rendered at its own index in the Object
stack (the `layer(o)` closure, not a fixed global slot). The DM drags it above or
below the Fog and other Objects to decide what it sits over — the movable-layer
model Fog already uses (ADR-0008). Below Fog it is hidden where Fog hides (solid
black on the Viewer); above Fog it plays over concealed ground.

**Rendering models on `light-canvas.js`, on both surfaces.** That module already
unifies what an animated, shape-clipped layer needs: an animation clock, a
Scene-Space→buffer scale, paint clipped to an arbitrary Scene-Space polygon, warm
cross-frame canvases, a DM path that paints a live on-stage `<canvas>`, and a
Viewer path that encodes a data-URL `<image>` inside the shared camera-cropped SVG
(so the Effect inherits the crop for free). Particles are authored in **Scene
Space**, so DM and Viewer crop them identically (the shared-viewBox invariant).
Animation runs on **independent local client clocks per surface and is never
streamed frame-by-frame** over the WebSocket (ADR-0009): DM and Viewer are two
screens seen by different people, so their shimmer need not match frame-for-frame,
and the socket carries only the Effect's shape and settings. A self-terminating
rAF loop mirrors `dmLightTick`/`ensureLightLoop` — it dies when idle, yields
during drags, and under `prefers-reduced-motion` renders a **still** field (a real
intended visual, not a broken one). Canvas 2D is chosen over WebGL for the
flagship: in-idiom, unit-testable behind the fog/light "Seam A" split, and enough
for the effect; WebGL stays a later upgrade if particle counts ever demand it.

**One deviation from the Light two-display rule.** Lighting floors its darkness on
the DM View and shows true strength only on the Viewer (ADR-0009). An Effect
instead renders at **true strength on both** — an atmospheric layer is something
the DM is *composing*, not prepping through, so they must see it as players will.
A DM-only Effect still follows the universal rule: on the DM View (semi-opaque),
never on the Viewer.

**Extension surface.** The type is registered once in the `GEOMETRY` registry
(`public/objects.js`) — the master switch every object passes through; an
unregistered type is silently coerced to `overlay`, so that entry plus a
`normalizeEffect` core (`public/effect.js`, mirroring `light.js`) is mandatory.
The server's `object/add` and `object/update` reducers are per-type ladders that
each need an `effect` branch. The Object is **pure data** (no asset `.file`), so
campaign export/import needs nothing — it round-trips through the same normalize
gate. A future reader wondering why Effects animate un-synced, why reduced motion
shows a static shimmer, or why an Effect's z-order changes what Fog hides should
find the reason here.

**Amendment (2026-07-24, #101) — the rect resize free-stretches by default.**
The rect shape's placement, rotation and *rotate handle* reuse the Overlay paths
verbatim as above, but its **resize does not aspect-lock by default**. An Overlay
locks aspect so a photo never distorts (`scaleOverlay`); a feathered atmosphere
region has no such constraint, and free-stretch (a side handle moves one axis, a
corner both — `resizeEffectRect`) is the more useful default for shaping a beam or
a broad wash. Holding the **constrain modifier (Shift)** — the same key that grid-
snaps a move and 45°-snaps a rotation — falls back to the Overlay aspect-locked
scale verbatim. So "reuses the Overlay resize/rotate paths verbatim" holds for the
rotate path and the *locked* resize; the unlocked default is the one deliberate
divergence, because the region isn't a photo.

**Amendment (2026-07-24, #102) — the kind library expands cheaply, and the kind
picker lives in the inspector.** A kind is a pure `*Field(effect, seconds)` in
`effect.js` returning the shared `{ glowStops, glints, dust }` shape, painted by
one glow + particle pass in `effect-canvas.js`. Kinds are declared in ONE registry,
`EFFECT_KIND_SPECS` (`{ arcane: { label, color, field }, … }`): the published sets
(`EFFECT_KINDS`, `EFFECT_ANIMATED_KINDS`, the labels and default colours) all
derive from it, and `effectField` dispatches off its `field` (null = a still kind).
So adding a kind is one registry entry plus writing its `*Field` — nothing in the
model, the server, the renderer, or any per-kind switch. This landed four kinds:
`arcane` (the flagship),
`embers` (rising warm motes over a bloom, cooling as they climb — the sparks ride
the `glints` slot, a dim bed the `dust` slot), `mist` (slow cool banks in the
`dust` slot, no hot sparks), and `glow` (a **still** kind — absent from
`EFFECT_ANIMATED_KINDS`, so it paints the placeholder glow with zero per-frame
work, making that dormant path first-class). Each kind carries a signature colour
(`EFFECT_KIND_DEFAULTS`); switching kind adopts it only when the region wears a
kind default (`effectColorForKind`), so embers arrive warm and mist cool without
ever clobbering a hand-picked hue — the Light-preset "matches" idiom.

A region's kind is chosen from a **`<select>` in the Effect inspector** (the tool
panel for the next-placed region, the selection panel for a picked one — the
`applyEffectSetting` path colour/feather already ride), styled like the Light
`animation` picker. This **deviates from ADR-0020's extension-surface note**, which
anticipated kinds reusing the *toolbar* variant-dropdown alongside shapes. The
inspector was chosen instead because kind is a per-region **property** (like
colour or feather), not a placement **tool**: the toolbar family machinery
activates tools (`data-tool-tab` → `setActiveTool`), which a kind is not, and a
property picker belongs beside the region's other knobs where it retunes a picked
region live. Shapes stay the Effect tool's toolbar variant-dropdown (they *are*
tools); kinds are an inspector control. See ADR-0020's amendment.
