# Arrow keys nudge the selection; the toolbar loses arrow navigation

Type: feature
Status: resolved
Needs: 01

User request (2026-07-22): "With an unlocked item selected, arrow keys should
move it."

## Confirmed design

- Arrows nudge outright — toolbar arrow/Home/End tool navigation is removed
  (user decision; tools stay clickable and keep their letter shortcuts).
- Step follows the snap mode (ticket 01): snap on → one snap step (the
  statusbar fraction of a grid cell), snap off → 1 Scene Space pixel; Shift
  inverts, same rulebook as dragging.
- Mixed selections nudge unlocked members only (same as drag); Walls and
  Doors sit out of translation (standing ruling). A selected Group row (05)
  nudges its members under the same rules.
