# EmberForge Lite — Design System

The durable visual language for EmberForge Lite. Ticket 01 established it as a
throwaway clickable prototype (`.scratch/emberforge-lite-v1/prototype/`); this
file is the part meant to **last**. Every client-facing ticket (Camera, Fog,
Overlays, Grid, Measurement, Ping, Viewer) should adopt these tokens rather than
reinvent them. Vocabulary follows `CONTEXT.md`.

## The scene it's designed for

A Dungeon Master at a table in a dimly-lit room at night. Their laptop shows the
**DM View**; a TV or projector across the room shows the **Viewer**. That
physical scene forces the core choices:

- **Dark UI.** A control surface used for hours in low ambient light shouldn't
  blast a room with white. Dark also lets the map imagery be the brightest thing
  on screen, which is where the DM's attention belongs.
- **Ember carries the brand.** "EmberForge" is firelight and the forge. A single
  warm ember-orange is the primary color; the neutrals stay near-black so the
  ember reads as glow, not decoration. (This is the "put warmth in the brand
  color, not the surface" rule: neutrals are a whisper of warm tint at most.)
- **Azure is a signal, not an accent.** The whole product turns on one
  distinction: is a thing **DM-only** or **shared to the Viewer**? A cool azure
  means "this is live to the players' screen" (shared measurements, pings, the
  Viewer-live indicator, the "show grid on Viewer" state). It is never used
  decoratively.

## Color (OKLCH)

All colors are OKLCH so lightness is perceptually even across the ramp.

### Neutrals — near-black stone, warm tint ≈ chroma 0.006

| Token | OKLCH | Role |
|---|---|---|
| `--bg` | `0.16 0.005 45` | App void, stage backdrop |
| `--surface` | `0.205 0.006 45` | Panels (library, inspector, top bar) |
| `--surface-2` | `0.245 0.007 45` | Inputs, raised rows |
| `--surface-3` | `0.295 0.008 45` | Hover |
| `--surface-glass` | `surface / 0.85` | Translucent chips/bars floating over the map |
| `--border` | `0.33 0.008 45` | Hairlines, dividers |
| `--border-strong` | `0.44 0.010 45` | Emphasised borders, scrollbars |
| `--ink` | `0.965 0.004 60` | Primary text |
| `--ink-muted` | `0.80 0.006 60` | Secondary text (≥4.5:1 on `--surface`) |
| `--ink-faint` | `0.66 0.007 60` | Labels, meta — large or non-body only |

### Ember — the brand (primary actions, active tool, selection, camera)

| Token | OKLCH | Role |
|---|---|---|
| `--ember` | `0.72 0.165 47` | Primary |
| `--ember-bright` | `0.80 0.150 55` | Hover, glow, on-canvas strokes |
| `--ember-dim` | `0.56 0.120 42` | Pressed, muted borders |
| `--ember-ink` | `0.20 0.05 45` | Text/icon on an ember fill |
| `--ember-tint` | `ember / 0.15` | Selection & active-tool backgrounds |
| `--ember-glow` | `ember / 0.40` | Shadows, focus glow |

### Azure — "live / shared to the Viewer"

| Token | OKLCH | Role |
|---|---|---|
| `--live` | `0.78 0.125 225` | Shared/live indicators, shared measurements |
| `--live-tint` | `live / 0.16` | Backgrounds for shared/live chips & fills |
| `--live-glow` | `live / 0.45` | Glow on live elements |

### Violet — "DM-only / for your eyes" (the second signal)

Azure means *shared to players*; violet is its deliberate counterpart — *DM-only*, the
thing players can't see. It is the one colour that reads as "yours, not theirs," so it
never decorates and never competes with ember (brand/selection) or the semantics.

| Token | OKLCH | Role |
|---|---|---|
| `--dm` | `0.72 0.16 305` | DM-only Measurements, DM-only signal on object rows/handles |
| `--dm-tint` | `dm / 0.16` | Backgrounds for DM-only chips & fills |
| `--dm-glow` | `dm / 0.45` | Glow on DM-only elements |

Every persisted **Object** carries two axes — **Visible** and **Shared** — surfaced in
the object list and on the canvas:
- **Hidden** — gone from both DM View and Viewer.
- **Visible + Shared** — rendered normally on both; azure signal on its row.
- **Visible + DM-only** — the Viewer never sees it; the DM sees it **semi-opaque**, *except*
  a **Measurement**, which stays full-strength and switches to `--dm` violet (a ruler you
  can't read is useless). DM-only shows the violet signal on its row.

### Semantic & fog

`--success 0.78 0.14 155` · `--warning 0.82 0.135 85` · `--danger 0.68 0.175 25`.

Fog is a first-class layer with two renderings of the **same mask**:
`--fog-dm` (`0.30 0.035 275 / 0.68`, a translucent cool tint the DM preps
through) and `--fog-viewer` (solid black — players learn nothing).

**Contrast.** Body text hits ≥4.5:1 on its surface; `--ink-faint` is reserved
for uppercase labels and meta (large/non-body), never paragraph text.

## Typography

One UI family, one display face used only for the wordmark, one mono for numbers.

- **UI — Hanken Grotesk.** A humanist grotesk with more warmth and character
  than the default UI sans, still clean and legible at 13–14px in dense panels.
- **Display — Cinzel** (wordmark only). Inscriptional roman caps that read as
  *engraved / forged*. A brand moment in the top-bar lockup, never in UI labels.
- **Mono — JetBrains Mono.** Every number the DM reads as a measurement:
  feet, pixel coordinates, zoom %, cell size. Tabular, unambiguous.

Fixed rem scale (product UIs view at consistent DPI; no fluid headings):

| Token | Size | Use |
|---|---|---|
| `--text-xs` | 11px | Micro labels, chips, meta |
| `--text-sm` | 13px | Secondary text, dense UI |
| `--text-base` | 14px | UI default |
| `--text-md` | 16px | Panel titles |
| `--text-lg` | 20px | Section headings |
| `--text-xl` | 24px | Rare |

Line-height: `--lh-tight 1.15` for headings, `--lh-normal 1.5` for body. Cap
prose at 65–75ch.

## Spacing, radius, elevation

- **Spacing** — 4px base: `--sp-1`…`--sp-12` = 4, 8, 12, 16, 20, 24, 32, 40, 48.
  Vary it for rhythm; panels breathe at 16–24, dense rows at 8–12.
- **Radius** — `--r-sm 6` · `--r-md 9` · `--r-lg 13` · `--r-full 999`.
- **Elevation** — three dark shadows (`--shadow-1/2/3`) plus `--ring-focus`
  (2px bg gap + 2px ember ring). Floating stage controls add `backdrop-filter`
  blur over a translucent surface.

## Motion & interaction language

Product motion: **conveys state, never decorates.** 120–240ms, ease-out only.

- `--ease-out: cubic-bezier(0.22, 1, 0.36, 1)` (exponential ease-out; no bounce).
- Durations: `--dur-fast 120ms` (hover/press), `--dur 180ms` (toggles, panels),
  `--dur-slow 240ms`.
- **The two literal, domain motions** are allowed to loop because they *are* the
  feature: the **ping** (an expanding ring that auto-expires ~2s, matching the
  spec) and the **live pulse** dot on the "Viewer live" indicator.
- Every animation has a `prefers-reduced-motion: reduce` fallback (crossfade or
  instant). Looping ambient motion collapses to a static state.

## Z-index scale

Semantic, never arbitrary: `--z-canvas 0` → `controls 10` → `panel 20` →
`dropdown 30` → `sticky 40` → `modal-backdrop 50` → `modal 60` → `toast 70` →
`tooltip 80`.

## Layout conventions

- **DM View** — a three-column app grid: `library | stage | inspector`, with a
  52px top bar spanning the top. The tool palette is a **floating rail** docked
  to the stage's inner-left edge (Figma/Excalidraw idiom), so tools sit over the
  canvas they act on. A contextual toolbar (top) and status strip (bottom) float
  over the stage. The inspector is **contextual**. Config is the one exception —
  a tabbed multi-panel (Scene / Grid). Every other (non-config) mode is a
  two-part panel: a **context section** on top + an **object-list accordion**
  below. Tool and selection are mutually exclusive, so the context section shows
  exactly one thing — the active creation/brush tool's settings, or the selected
  Object's config (one Object → its panel; a multi-selection → the group panel:
  shared per-type controls for a same-type pick, the common axes for a mixed
  one), or nothing (neutral pointer, no selection). The object list is
  the vector-tool layer list: one draggable row per Object (plus the pinned
  Camera row at top and the Fog row in place), each with an eye (visible), a
  padlock (locked), and the azure/violet shared signal. Selected Objects get a
  clear outline + drag/resize handles on the canvas (resize is single-pick
  only; a group wears one combined dashed outline and moves together);
  shift-click adds/removes a pick and an empty-canvas drag is the marquee (pan
  is Space/middle-drag under Select). A single pick grows a **rotation arm** —
  a circular grabber linked by a stem to the Object's centre of rotation
  (a ruler pivots about its midpoint, a cone about its apex), turning with the
  shape (resize handles stay square; round is reserved for the grabber) —
  every Object rotates except the Camera. All edit chrome travels live with
  the shape mid-drag. **Shift** is the precision modifier: on the arm it snaps
  to 45°; while moving or resizing it locks to the Grid (square grids snap to
  the half-cell lattice, hex grids to hex centres).
  Locked Objects are pickable only from their row, clicks on the
  canvas pass through them, and their handles stay inert until unlocked.
- **The stage is a stack of layers** in Scene Space, bottom to top: map →
  grid → Objects-below-fog → **fog** → Objects-above-fog → ephemeral pings →
  camera frame. The grid sits directly on the map — content covers it, fog
  swallows it. The Object band (Overlays, Text, Drawings, Measurements) is one
  reorderable z-stack that Fog sits inside as a movable layer; the DM drags
  things above or below Fog to control what it hides. Pings stay ephemeral above
  the lot; the camera frame is DM-only edit chrome pinned on top. Each layer is
  an SVG with `viewBox="0 0 1600 1000"` so it scales with the frame.
- **Viewer** — a pure output surface. No chrome, no controls, `cursor: none`. It
  renders **exactly the Camera crop** by giving every layer the same
  `viewBox="<cam x y w h>"`, so cropping is declarative and identical across
  layers. Fog fills black. Only shared/ephemeral elements appear.

## Component vocabulary

Standardised, consistent screen to screen:

- **Buttons** — `.btn` (default), `.btn--primary` (ember gradient, for the one
  primary action like *Open Viewer*), `.btn--ghost`, `.btn--icon`.
- **Segmented control** — the canonical binary/enum picker. Carries a `data-tone`
  so the selected segment can glow ember (reveal/hide, grid type) or azure
  (DM-only / **Shared**).
- **Chips** — `.chip--live` (azure, "Viewer live"), `.chip--presented` (ember,
  "On air"), `.chip--dm` (violet, "DM-only" — the `--dm` signal as a chip).
- **Switch** — on/off (overlay visibility, show-grid-on-Viewer). **Range** with a
  mono readout (brush size, zoom, falloff). **Tooltip** on `.tip[data-tip]`.
- Every interactive element ships default / hover / focus-visible / active /
  disabled states.

## What this is not

The prototype is throwaway and not wired to a server; these tokens and layout
conventions are the reusable output. When real code lands, lift the token block
from the prototype's `styles.css` into the client's stylesheet verbatim.
