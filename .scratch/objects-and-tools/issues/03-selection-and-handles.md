# 03 — Selection & handles

**What to build:** Unified selection across every Object type (replacing the separate
overlay/measurement selection), with **multi-select**: shift-click to add/remove, and a
**marquee** on empty-canvas drag (pan stays space/middle-drag). A selected Object shows a
clear outline + drag/resize handles on the canvas; a multi-selection shows a combined outline.
Group actions on a multi-selection: **move, delete, lock, show/hide, share/unshare, reorder**.
**Resize is single-object only** — scale handles appear only when exactly one Object is
selected (per-type: overlay image rect, text corner-scale/edge-wrap, drawing path scale,
measurement extent). Selecting an Object drops any active tool; **Locked** Objects can't be
picked on the canvas (clicks pass to the topmost unlocked Object beneath) — they're selectable
only via their list row, and their handles stay inert until unlocked. The context section
reflects the selection: one Object → its config; a same-type multi → shared controls; a mixed
multi → the common axes (visible/shared/lock/delete).

**Blocked by:** 02.

**Status:** todo

- [ ] Unified selection state; shift-click multi-select; marquee on empty-canvas drag.
- [ ] Outline + drag/resize handles for every Object type; combined outline for a group.
- [ ] Group move/delete/lock/show/share/reorder; resize gated to single selection.
- [ ] Locked Objects: canvas clicks pass through; pickable only via list row; handles inert.
- [ ] Selecting an Object clears the active tool (mutual exclusivity from 02).
- [ ] Context section: single vs same-type-multi vs mixed-multi controls.
- [ ] `node --test` green; Camera-frame selection/resize under Select preserved.
