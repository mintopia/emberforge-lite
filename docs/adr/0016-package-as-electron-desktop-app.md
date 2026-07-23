# Package EmberForge Lite as an Electron desktop app, loopback-only, with the existing server in the main process

EmberForge Lite ships as a native desktop app for Windows, macOS, and Linux
built on **Electron**, running the existing Node `http`+`ws` server **in the
main process** and pointing two `BrowserWindow`s (DM View, Viewer) at it over
`http://127.0.0.1:<ephemeral-port>`. The backend is packaged unchanged — the
`isMain` bootstrap in `server/index.js` is refactored into a shared
`startServer({ host, dataDir })` that both `npm start` (dev, binds `0.0.0.0`
for in-browser testing) and Electron (binds `127.0.0.1`) call. The renderers
stay pure web content (`contextIsolation: true`, `nodeIntegration: false`,
thin preload bridge); the library moves off the read-only app bundle to
`app.getPath('userData')/data`. The Viewer becomes a native window: one
display shows a normal resizable window, two-or-more displays prompt the DM to
pick a monitor (with an Identify helper and last-choice memory) then go
fullscreen and chrome-free there. Native affordances layered on top: native
Export/Import dialogs, an app menu with shortcuts, `powerSaveBlocker` during a
session, remembered DM window bounds, OS drag-and-drop of images onto the map,
recent campaigns, a single-instance lock, and a `before-quit` flush of the
debounced save.

Why: the app is already a Node server plus a web client, so **Electron packages
it with zero backend porting and renders the canvas-heavy fog/lighting/vision
views identically across all three OSes**. The genuinely smaller shells (Tauri,
Wails) were rejected: they do not run Node, so they would demand either a
bundled Node sidecar — which erases most of the size win — or a full rewrite of
`store`/`persistence`/`transfer`/`ws` into Rust/Go, plus a per-OS system-WebView
that risks the Canvas2D rendering. "Binaries as small as possible" is therefore
reinterpreted as "as small as a Chromium app reasonably gets" and pursued by
trimming *within* Electron (asar, a `files` allowlist excluding `test/`/`docs/`/
`data/`, pruning to `ws`+`adm-zip`, stripping non-en-US Chromium locales, max
compression, one architecture per artifact — never a universal build).
**Loopback-only** over preserving today's LAN Viewer because the dominant table
setup is an HDMI second display, and binding only `127.0.0.1` removes the open
network port (no pairing/token to build or secure) and lets the Viewer be a real
native window rather than a URL juggled onto another device. Keeping the HTTP+WS
transport (over a portless custom-protocol + IPC rewrite) because a loopback
ephemeral port is invisible to the user and leaves `sync.js` and every
upload/export/import route working verbatim.

Consequences: each release carries an ~100–150 MB-per-platform Chromium floor
that no trimming removes — accepted as the cost of render consistency and zero
porting. v1 ships **unsigned** (documented one-time bypass: macOS right-click →
Open; Windows SmartScreen → Run anyway; Linux AppImage needs none); code signing
+ notarization is a drop-in fast-follow requiring only certs and a notarize step,
and **real auto-update is blocked until then** (Squirrel.Mac refuses unsigned
updates), so v1 uses **manual updates** via a Help → "Check for updates…" link.
Builds run in **GitHub Actions** (matrix: `ubuntu`→AppImage x64, `windows`→NSIS
x64, `macos-14`→arm64 DMG, `macos-13`→x64 DMG) because macOS DMGs can only be
produced on macOS; on a version tag the workflow uploads the binaries to
**Cloudflare R2** at `https://files.emberforge.mintopia.net/releases/<semver>/
<filename>` and creates a **GitHub Release carrying notes + R2 links only** (R2
is the single source of truth; R2's S3 compatibility is also what a future
`electron-updater` feed will read). Publishing needs only four repo secrets —
`R2_S3_API` (the full endpoint, which embeds the account id), `R2_BUCKET`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` — with the region hardcoded to `auto`
in the workflow; the local `.env` holding them is git-ignored. The loopback bind means
the packaged app can no longer serve a Viewer to a separate device — a
deliberate capability drop; `.emberforge.zip` file association is deferred.
