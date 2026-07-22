# Snap to Grid: a statusbar mode that inverts the snap default

Type: feature
Status: resolved

User request (2026-07-22): "Have a Snap to Grid option in statusbar. With it
enabled, by default, all movement, rotation, etc. is snapped to the grid
(override with shift). With it disabled — the opposite (current behaviour)."

## Confirmed design

- New statusbar toggle beside the existing snap-size selector. It flips the
  *default* of every snappable gesture; **Shift always yields the opposite of
  the current mode** (so Shift keeps meaning "the other thing" in both modes).
- Covered gestures: object move/drag, resize, rotate (45° steps — today's
  Shift-rotate), Wall/Door vertex placement and vertex drag, and arrow nudge
  (ticket 02).
- The snap-size fraction (½/¼/⅛ cell) keeps defining the lattice; the toggle
  only decides whether you get it without Shift.
- Default **off** for scenes with no remembered state — today's feel. The
  choice is remembered per scene (ticket 08).

## Notes

- Wall tool snap cascade (open end → any vertex → grid → raw) keeps its
  ordering; the toggle only changes whether the grid tier needs Shift.
