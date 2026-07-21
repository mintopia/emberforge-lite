# 08 — Walls never move whole; Alt-click deletes a segment

Type: task
Status: resolved

User ruling after ticket 04 shipped (2026-07-21): "Moving an entire wall at
once should not be possible. Need to be able to delete an entire segment of a
looped / fully connected wall."

- Kill whole-wall translation everywhere: the body drag AND the wall's ride
  on a group move. Walls stay marquee-selectable for bulk delete/hide/lock;
  a group drag leaves their points where they stand.
- Segment delete on the picked wall (both hosting tools): a loop opens at the
  cut (same points, rewound); an open chain trims at an end segment or splits
  in two at an interior one; a 2-point wall's only segment refuses (the list
  row is how a Wall dies).

## Answer

Whole-wall movement is gone: `beginGroupMove` filters walls again (permanent
this time, with the ruling cited), the wall item/paint/send branches came out
of the group-move pipeline, `translateWall` and its test were deleted, and the
line gesture (`beginWallLinePress`, née `beginWallBodyDrag`) treats movement
past the tap threshold as a cancel — the line's cursor is now `pointer`, only
vertex grips wear `move`. Vertex drag, grip tap-delete and line tap-insert are
untouched.

Segment delete is **Alt-click on the picked wall's line** (Alt read at press).
The pure core grew `removeWallSegment(w, segIndex)` returning a plan:
`null` refusal (bad index / the only segment of a 2-point wall), `update`
(loop opened — same points rewound to walk from the cut's far side — or an
end segment trimmed), `split` (interior segment of a chain: the original wall
keeps the head, the tail lands as a new wall, ordered update-then-add on the
socket). 5 new tests; 391 total green. This plan is exactly the split
machinery the Door conversion (ticket 06) will reuse.

Verified against a sandbox copy on :4599 with playwright-cli: body drag is a
no-op (path byte-identical after a 50px drag), Alt-click opened a traced
square into the expected rewound 4-point chain, a second Alt-click on its
interior segment split it into two 2-point walls — console clean throughout.
