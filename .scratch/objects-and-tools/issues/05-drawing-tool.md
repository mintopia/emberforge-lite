# 05 — Drawing tool

**What to build:** A **Drawing** Object and its tool. With the Drawing tool active, freehand
strokes are captured as smoothed SVG polyline(s) with the chosen stroke colour + Scene-Space
thickness; raw points are **simplified before persisting**. **One Drawing Object per drawing pass**
— every stroke joins the current Drawing until the DM switches tool or changes colour/thickness,
which starts a new one. The context section (Drawing tool, or a selected Drawing) carries the
colour (existing picker) + thickness (range). Selected via Select, a Drawing shows an outline +
handles; **resize scales the path (thickness scales with it)**. New Drawings default not-shared. v1:
no eraser and no node editing — delete + redraw; no new global undo beyond today's fog undo.
Geometry (capture → simplify → path, bounding box, scale) lives in a pure `drawing.js` core behind
Seam A.

**Blocked by:** 04 (shares the tool/creation + selection patterns; independent of Text otherwise).

**Status:** done

- [x] Drawing tool: freehand capture → smoothed, simplified SVG path(s).
- [x] One Object per pass; new pass on tool switch or colour/thickness change.
- [x] Context panel: stroke colour (picker) + thickness (Scene-Space range).
- [x] Select → outline + handles; resize scales the path incl. thickness.
- [x] Two-axis rendering honoured (DM-only ⇒ semi-opaque); new Drawing defaults not-shared.
- [x] `drawing.js` Seam-A core + tests (simplify, bounding box, scale).
- [x] `node --test` green.
