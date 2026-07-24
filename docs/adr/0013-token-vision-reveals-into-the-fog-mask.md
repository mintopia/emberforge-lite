# Token vision computes reveals into the existing Fog mask

> **Status:** Amended by ADR-0021 on the permanence of Explored. The stamping
> mechanism and everything else below stand; but "an accidental token drag
> permanently stamps reveal along its path; the correction is the hide brush, not
> an undo of exploration" is no longer absolute — general Undo now also retracts
> the Explored a reversed edit caused (a vision-affecting edit snapshots the mask
> into its undo entry while Player Vision is on). The hide brush remains the
> correction for reveals not reachable by Undo.

Tokens (party markers with light and 5E-style vision) drive automatic fog reveal when a Scene's Player Vision setting is on. This resolves the deferral in ADR-0004 along the path it reserved: "Explored" is not a new layer — a Token's current Vision stamps reveal into the same persistent raster Fog mask the DM paints, with the DM client remaining the mask's sole author (ADR-0006). Mechanically the stamp is a bulk mask merge on the DM client followed by a throttled (~400 ms) persist of the mask PNG, not per-cell brush strokes over the live relay: the Viewer computes currently-visible locally, so live sight never lags — only the semi-opaque Explored trail can trail a drag by up to one persist cycle. Confirmed as acceptable by the user (2026-07-22). Manual reveals and vision reveals are therefore indistinguishable in the stored mask, and the hide brush always wins over exploration history. The alternative — a separate per-scene vision layer composited with painted fog — was rejected: it doubles the fog model, raises "which layer hides this?" questions for the DM, and buys nothing, since "the party saw it" and "the DM revealed it" mean the same thing to players. Only "currently visible" (the union of visible Tokens' Vision) is new, and it is derived live on each client from synced state, never stored.

Two deliberate simplifications of the 5E rules:

- **Visibility is geometric, not photometric.** A point is "lit" for vision if it lies inside the wall-clipped radius of any emitting Light, or anywhere when Ambient Light Level ≥ 50% (a fixed threshold, not a setting). Sampling the rendered illumination buffer against a luminance threshold was rejected because it makes visibility depend on light colour and falloff curves, which a DM cannot reason about at the table.
- **No bright/dim light tiers, and Devil's Sight is not tracked as an ability.** Lights keep their single radius + falloff; darkvision is a plain distance in feet. (The picker originally offered a Devil's Sight preset that simply set 120 ft; it was dropped on 2026-07-22 as redundant beside the Darkvision 120 chip.) Modelling bright/dim would ripple through the whole lighting engine (ADR-0009) for little visual gain on a projected map.

Consequence: an accidental token drag permanently stamps reveal along its path; the correction is the hide brush, not an undo of exploration. When Player Vision is off, Tokens stamp nothing and the Scene behaves exactly as before this feature.
