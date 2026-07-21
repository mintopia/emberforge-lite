# 04 — Text tool

**What to build:** A **Text** Object and its tool. With the Text tool active, drag a box on the
map to create a Text Object and immediately **edit its words inline** (double-click an existing
Text to re-edit); rendered as SVG `<text>` when idle so it scales on the DM View and crops on the
Viewer like every layer, with a temporary positioned HTML editor during typing. **Resize:** corner
handles scale the font (the inspector `size` updates live), side edges set wrap width, height
auto-fits. The context section (top of inspector, Text tool or selected Text) formats it: **font**
(bundled three + 2–3 themed display faces sourced as woff2 at build), **fill** (existing colour
picker), **outline** (colour + width), **size** (Scene-Space px), **alignment** (L/C/R), **bold**
(heavier bundled weight). New Text defaults not-shared. Geometry (box, wrap, font-scale) lives in a
pure `text.js` core behind Seam A.

**Blocked by:** 03.

**Status:** todo

- [ ] Text tool: drag-to-create box → inline edit; double-click to re-edit; commit on click-away/Esc.
- [ ] SVG `<text>` render (idle) + HTML editor overlay (editing); scales on DM, crops on Viewer.
- [ ] Corner = font scale (size updates live); edges = wrap width; height auto-fits.
- [ ] Formatting panel: font / fill / outline (colour+width) / size / alignment / bold.
- [ ] Bundled display faces added as woff2 and loaded in both windows.
- [ ] Two-axis rendering honoured (DM-only ⇒ semi-opaque); new Text defaults not-shared.
- [ ] `text.js` Seam-A core + tests (box scale, wrap, font-size from corner drag).
- [ ] `node --test` green.
