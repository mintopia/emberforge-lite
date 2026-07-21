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

**Status:** done

- [x] Unified selection state; shift-click multi-select; marquee on empty-canvas drag.
- [x] Outline + drag/resize handles for every Object type; combined outline for a group.
- [x] **Rotation** (user, 2026-07-21, during 02): every Object rotates **except the Camera** —
      the usual rotation grabber above the selection; holding a modifier (Shift) snaps to 45°
      increments. Ruler/cone/circle rotate by swinging `end` about `origin` (no schema change);
      squares and overlays need a persisted `rotation` field on the Object (ADR-0007 update +
      reducer + both renderers).
- [x] Fold `selectedOverlayId`/`selectedMeasureId`/`cameraSelected` (from 02) into the one
      selection state; bulk delete replaces 02's dropped "Clear all measurements".
- [x] Group move/delete/lock/show/share/reorder; resize gated to single selection.
- [x] Locked Objects: canvas clicks pass through; pickable only via list row; handles inert.
- [x] Selecting an Object clears the active tool (mutual exclusivity from 02).
- [x] Context section: single vs same-type-multi vs mixed-multi controls.
- [x] `node --test` green; Camera-frame selection/resize under Select preserved.

**Notes (implementation, 2026-07-21):** rotation is gated to a single pick like
resize — group rotation (spinning members about a group centre) is deliberately
out of scope. The rotation grabber is an *arm*: a circular knob on a stem linked
to the Object's centre of rotation, turning with the shape (user feedback during
this ticket); resize handles stay square. Per further user feedback: the edit
chrome (grips + arm) travels live with the shape during move/resize/rotate
drags; a **ruler pivots about its midpoint** (both endpoints swing — cone keeps
its apex, a circle's origin is already its centre); and **Shift while moving or
resizing locks to the Grid** (square grids: the half-cell lattice; hex grids:
hex centres) — Shift on the rotation arm still snaps to 45°. Extras in the same
spirit: Delete/Backspace bulk-deletes the selection, Escape deselects,
shift-click also works on list rows, and the marquee skips hidden Objects.
