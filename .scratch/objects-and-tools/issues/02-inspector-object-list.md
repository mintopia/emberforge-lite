# 02 — Inspector object list

**What to build:** The two-section non-config inspector. Below the context section sits an
**object-list accordion**: one row per Object in z-order (**top of list = front**), a pinned
**Camera** row at the top, and the **Fog** row in its stack position. Each Object row has an
eye (visible), a padlock (locked), and the shared signal (azure Shared / violet DM-only
label or highlight). Rows **drag to reorder** (rewrites `objects[]` order via `object/reorder`);
dragging across the Fog row moves an Object above/below fog. The Camera row: eye = hide the
DM-stage frame, padlock = `cameraLocked`, no share, no drag. The Fog row: draggable only —
no eye/lock/share. The context section shows the active creation/brush tool's settings, or the
selected Object's config, or nothing (tool and selection are mutually exclusive). Config keeps
its tabbed panel; Select becomes the neutral pointer; the old Overlays tool is gone (adding an
image is an upload action).

**Blocked by:** 01.

**Status:** done

- [x] Non-config inspector = context section + object-list accordion.
- [x] Object rows: eye / padlock / shared signal, in z-order, top = front.
- [x] Pinned Camera row (eye hides DM frame, padlock = cameraLocked, no share/drag).
- [x] Fog row in its stack slot: draggable only.
- [x] Drag-reorder rows → `object/reorder`; cross-fog drag re-parents above/below fog.
- [x] Context section switches on active tool vs current selection (mutually exclusive); empty in neutral.
- [x] Old Overlays tool retired; "add image" upload action; Select = neutral pointer.
- [x] `node --test` green; hotkeys and Config tabs unaffected.

## Comments

User amendments during implementation (2026-07-21), all landed with this ticket:

- Select has **no toolbar button** — it's the implicit neutral state; clicking the active
  tool (or pressing V) returns to it.
- Measurements grew **endpoint resize grips** when selected (square grips sit on the
  rendered corners via `measurementAnchors`); hide/share left their selection panel — the
  list rows own those now.
- The **Camera is selectable** (frame grab or list row): resize handles only when selected
  and unlocked; selection highlights frame and pinned row together; its row is indented to
  align with the stack rows.
- **Rotation** (all Objects except Camera, grabber + Shift-snap 45°) was requested and
  queued into ticket 03 — it needs a persisted `rotation` field (ADR-0007 update).
