# Lights are Objects with an inert z-slot; lighting multiplies, never brightens, and spares the signals

A Light is a fifth Object type in the unified `objects[]` stack (ADR-0007):
`{ id, type: 'light', visible, shared, locked, lit, x, y, color, intensity,
radius, falloff, flicker, animation, speed }`. It gets the list row, rename,
selection, and the common axes for free — but its **stack position does not
affect rendering**. Illumination composites into a single lighting layer
regardless of the Light's z-slot, because light-vs-object stacking is occlusion,
and occlusion (walls/doors) is explicitly out of scope for now. We accepted an
Object whose z-order is inert rather than reintroduce a parallel collection,
which ADR-0007 exists to prevent.

`lit` (the On/Off toggle; the field keeps its name) is Light-specific and
deliberately distinct from `visible`: a Light that is Off keeps its DM-View
marker (the "torch in a sconce" the DM re-lights mid-session) while emitting
nothing anywhere; Hidden removes
marker and glow from both views, as Visible means for every Object. `shared`
keeps its universal meaning: a DM-only Light illuminates the DM View only.
Unlike other new Objects (ADR-0007 defaults `shared:false`), a new Light is
born **Shared** and Lit: a light is stagecraft aimed at the players' screen,
and placing one that visibly does nothing would read as broken.

The lighting model: each Scene has an Ambient Light (Light Level 0–100% +
Colour). Illumination at a point = ambient + every lit Light reaching it
(radius in feet via the Grid scale, falloff a softness percentage), summed per
colour channel and **clamped at full**, then **multiplied** over the map's
native pixels. So lighting darkens or tints but can never brighten past the
native map — no bloom, "the map is the star". A red Light genuinely paints its
area red where there is channel headroom (e.g. under blue moonlight); at 100%
white ambient, Lights have no visible effect, by design. Radius-in-feet was
chosen over Scene-Space pixels (torch = 20 ft is the table's language), and
single-radius + softness over the 5e bright/dim dual radius (stagecraft, not a
rules engine).

The exemption matrix — the part a future reader will trip over: lighting
darkens **map content only** (background, Overlays). **Measurements and Pings
are never darkened** — they are signals, and the azure/violet trust contract
(Principle 3) must stay legible in a dark scene. **Text and Drawings are
unaffected by default**, each instance carrying an opt-in "affected by
lighting" flag. Fog sits above lighting and remains the final authority on
hiding — which carries one implementation-forced corollary: an Object dragged
*above* the Fog layer escapes darkening too (the lighting layer cannot reach
over fog without darkening the fog itself), so a deliberate float-over-fog is
also a float-over-darkness. The rejected alternative — darken everything for
photographic cohesion — sacrificed signal legibility for atmosphere.

Two display styles, one datum (the fog precedent, ADR-0003): the Viewer renders
lighting at full strength (0% ambient is genuinely pitch dark); the DM View
floors the darkness so the map stays workable ("prep through it"), with a
view-local, never-persisted full-strength preview toggle. Animations (flicker
plus one of pulse/ripple/wave/colour-wave, one shared speed) run on local
client clocks — never synced frame-by-frame over the WebSocket — and every
animation has a reduced-motion fallback (static light at base intensity).
