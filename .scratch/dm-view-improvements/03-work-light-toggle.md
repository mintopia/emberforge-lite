# Work light: a status-bar display toggle for prep-bench viewing

Type: task
Status: resolved

User request (2026-07-21): "Need a statusbar display option that completely
hides fog and sets uniform white lighting for the scene for the DM."

## Answer

A **Work light** toggle (☀) joins Grid and Darkness in the status bar — the
display-controls home. View-local, never persisted or synced: the Viewer keeps
its honest fog and darkness.

The mechanism is pure CSS: `is-work-light` on the scene canvas hides the DM
fog canvas (`[data-fog]`) and the lighting buffer (`[data-light]`). Since the
lighting layer is a multiply buffer, not painting it at all IS uniform white
light — no repaint, no special "white" mode in the compositor.

Details that matter:

- **The Fog and Light tools peek through** (`:not(.is-fog-edit)` /
  `:not(.is-light-edit)`): painting fog or rigging lights into an invisible
  layer is a trap, the show-wall-lines rule. Fog shows while a fog brush is
  active; darkness and glows show while the Light tool is; both vanish again
  on the way back to Select.
- **Darkness disables while the work light is on** — honest darkness can't
  show through a hidden buffer, so the toggle rests rather than lying.
- **The light animation clock idles** while its canvas is hidden (no rAF work
  under the work light); toggling off repaints the buffer and rearms it.
- The toggle flips the class on the live canvas in place — no re-render — and
  `renderStage` carries it through every rebuild.

Verified against a sandbox copy on :4599 with playwright-cli: both layers
`display:none` when on, fog visible under the fog tool while lighting stays
hidden (and vice versa under the Light tool), full restore + Darkness
re-enabled when off, console clean. Client-only change — no server restart
needed.
