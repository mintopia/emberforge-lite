# 02 — Walking skeleton (server + WebSocket + DM View/Viewer windows)

**What to build:** Prove the whole runtime pipe end to end on a trivial payload. The local server serves the client; the DM View can open the Viewer as a separate window; the server holds a small shared state and broadcasts changes to all clients over a WebSocket; the Viewer reflects them live; reloading either window restores the current state from the server. This establishes the sync architecture (ADR-0002) and the `node --test` harness for the server/protocol seam (Seam B).

**Blocked by:** None — can start immediately.

**Status:** ready-for-agent

- [ ] Running the server and opening the app serves the DM View in a browser.
- [ ] The DM View can open the Viewer in a separate window.
- [ ] A change made in the DM View appears in the Viewer over the WebSocket without a reload.
- [ ] Reloading the Viewer (or DM View) restores the current shared state from the server.
- [ ] `node --test` runs; a Seam B test asserts a connecting client receives current state and that a change is broadcast to other clients.
