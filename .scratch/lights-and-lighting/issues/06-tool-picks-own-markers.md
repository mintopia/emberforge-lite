# 06 — With a tool active, clicking its own Object's interaction point picks it

Type: task
Status: resolved

User feedback (2026-07-21): with a tool selected, clicking on something that
tool creates should select it, not place another — e.g. clicking a Light's
marker with the Light tool active dropped a second Light on top of it. The
pick target is the interaction point only (the marker icon in the centre),
never the whole object (the light's radius stays a placement surface).

This amends the ticket-03 idiom "Click places; Select/row picks": the Light
tool now also picks via markers.

## Answer

- Light markers are pointer-active under the Light tool too
  (`.is-light-edit .light-marker`, app.css); locked markers stay inert.
- The Select-tool marker/grip handler now also runs under the Light tool, so
  a marker press picks (shift-click toggles), drags move, and the ring grip
  resizes — same chrome, same gestures.
- The placement handler skips presses on `[data-light-marker]` /
  `[data-light-grip]`, and placing on empty map drops any stale pick.
- Inspector under the Light tool: a single picked Light shows its selection
  panel (On/Off, emission knobs, delete); otherwise the tool defaults.
- Delete/Backspace removes the pick under the Light tool as well.

Other tools already conform or have no in-tool interaction points: Text
re-opens the words on press (its interaction point is the text itself);
Draw/Measure strokes-shapes expose no points outside Select, and drawing
over them is legitimate; Pings are ephemeral.
