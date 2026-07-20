# 03 — Campaign/Scene library + present

**What to build:** The DM can build and manage their library: create, rename, delete, and reorder Campaigns and the Scenes within them, all persisted as JSON on disk (ADR-0001) and restored on restart. The DM selects one Scene as the Presented Scene, which broadcasts to the Viewer. Editing a non-presented Scene changes nothing on the Viewer. Adopt the look-and-feel from ticket 01 where available.

**Blocked by:** 02.

**Status:** ready-for-agent

- [ ] Create, rename, delete, and reorder Campaigns; changes persist on disk and survive a restart.
- [ ] Create, rename, duplicate, delete, and reorder Scenes within a Campaign; changes persist.
- [ ] Selecting a Presented Scene broadcasts it to the Viewer; the Viewer reflects the change.
- [ ] `node --test` covers a store JSON round-trip and the present broadcast.
