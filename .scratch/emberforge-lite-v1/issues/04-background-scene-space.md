# 04 — Background image + Scene Space

**What to build:** The DM adds or replaces a Scene's background by drag-drop or file picker; the server copies the file into that Scene's own storage on disk so the library is self-contained. The background's pixel dimensions define the Scene's Scene Space. The Viewer renders the Presented Scene's background filling the screen (no Camera framing yet). Adopt the look-and-feel from ticket 01 where available.

**Blocked by:** 03.

**Status:** ready-for-agent

- [ ] Drag-drop or file-pick a background; the image is copied into the Scene's storage on disk and persists across restart.
- [ ] Replacing the background updates the Scene.
- [ ] Scene Space equals the background's native pixel dimensions.
- [ ] The Viewer renders the Presented Scene's background.
