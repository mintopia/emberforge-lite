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

**Status:** todo

- [ ] Non-config inspector = context section + object-list accordion.
- [ ] Object rows: eye / padlock / shared signal, in z-order, top = front.
- [ ] Pinned Camera row (eye hides DM frame, padlock = cameraLocked, no share/drag).
- [ ] Fog row in its stack slot: draggable only.
- [ ] Drag-reorder rows → `object/reorder`; cross-fog drag re-parents above/below fog.
- [ ] Context section switches on active tool vs current selection (mutually exclusive); empty in neutral.
- [ ] Old Overlays tool retired; "add image" upload action; Select = neutral pointer.
- [ ] `node --test` green; hotkeys and Config tabs unaffected.
