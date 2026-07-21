# 01 — Wall Object core: schema, store, render, list row

Type: task
Status: ready-for-agent

The foundation slice: a Wall injected over the sync socket shows up as an
orange chain in the DM View and a normal row in the object list — and the
Viewer shows nothing at all.

- New Object type `wall`: `{ id, type:'wall', visible, locked, name,
  points:[{x,y}…], closed }` in Scene Space. **No `shared` field** — the
  normalizer strips one if sent (ADR-0010), and every Shared/DM-only control
  (selection-header chip, list affordances) must not render for a Wall.
- Pure core module (Seam-A): normalize (clamp junk points field-by-field,
  enforce min 2 open / 3 closed), plus the geometry helpers later tickets
  lean on (segment list from points+closed, point-near-segment, bounds).
- Store reducer accepts walls through the existing `object/add` / `object/update`
  / `object/set-visible` / `object/set-lock` / `object/rename` /
  `object/reorder` / `object/remove` messages — no new message types.
- DM View: render each visible Wall as its segment chain in the dedicated
  wall colour (orange/red family — never azure/DM violet), closed loops
  drawn closed. Z-slot inert, like Lights.
- Viewer: renders no wall geometry under any circumstances.
- Object list row: name/rename, Visible toggle, Lock, delete, drag-reorder.

Blocked by: None — can start immediately.

Done when:

- [ ] `object/add` with a wall payload renders the chain in the DM View and a
      list row; the Viewer DOM contains no trace of it
- [ ] Hidden removes the line from the DM View; Locked survives normalization
- [ ] A wall payload carrying `shared` comes out of the normalizer without it,
      and no Shared chip appears anywhere for a selected Wall
- [ ] Junk points / below-minimum payloads are rejected or clamped by the
      normalizer, `node --test` coverage green
