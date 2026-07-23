# EmberForge Lite

A local, account-free virtual tabletop for in-person tabletop RPGs.

EmberForge Lite is built for a Dungeon Master running a session at the table: the
DM works on a laptop (the **DM View**) and presents exactly the region they want
onto a TV or projector across the room (the **Viewer**). There are no accounts,
no cloud, and no rules engine — it does map presentation and nothing else. The
goal is a session where reveals, pans, measurements, and pings happen at a
glance, without breaking the table's conversation.

Everything runs on the DM's own machine: a small Node server owns the library
and state on disk, and browser windows connect to it over a WebSocket so the DM
View and the Viewer stay in sync.

## Features

- **DM View and Viewer as separate surfaces.** The DM works in a dark control
  window; the Viewer is a chrome-free output window shown fullscreen on the
  TV/projector, rendering only what players are meant to see.
- **Camera framing.** A Camera rectangle in scene space defines what the Viewer
  shows, locked to a 16:9 aspect ratio. Move it to pan, resize it to zoom, and
  rotate it in fixed 90° steps (a 180° turn faces the map toward players across
  the table).
- **Campaigns and Scenes.** A Campaign is a named collection of ordered Scenes;
  each Scene is a background image plus a grid, a fog layer, and a z-ordered
  stack of Objects.
- **Unified Object model.** Overlays, Text, Drawings, Measurements, Lights,
  Walls, Doors, and Tokens all live in one scene stack, each carrying
  Visible/Hidden, Shared/DM-only, and Locked axes.
- **Grid.** Square or hex grids with configurable cell size and offset; the grid
  also defines the measurement scale (default 5 ft per cell).
- **Fog of war.** A freeform raster mask the DM paints with reveal/hide brushes,
  stored per Scene. The DM sees hidden areas as a translucent tint; the Viewer
  renders them as solid black. Fog is a movable layer in the object stack, so
  its position controls what it hides.
- **Lighting, Walls, and Doors.** Scene lighting with light sources; Walls and
  Doors that block light, with openable Doors.
- **Tokens and Vision.** Tokens can carry embedded light and Vision that reveals
  into the fog mask, driving three-state fog on the Viewer (clear inside vision,
  semi-opaque over explored areas), including darkvision.
- **Grouping, selection, and clipboard.** One-level nested groups, multi-select
  that moves as a block, and copy/paste of Objects.
- **Measurements and pings.** On-map measurement tools and pings for directing
  attention.
- **Campaign Export / Import.** Export a whole Campaign to a single portable
  `<CampaignName>.emberforge.zip` (scenes, settings, objects, images, and fog),
  and import it back with all-or-nothing validation and Keep Both / Replace on
  name collisions.
- **Hash routing and per-scene DM View state.** Refresh and back/forward return
  you to your scene, and DM View chrome is remembered per scene.
- **Local persistence.** The library is plain JSON on disk with per-Scene asset
  folders; writes are atomic and autosaved, and everything survives a restart.

## Tech stack

- **Runtime:** Node.js (>= 22), ES modules.
- **Server:** Node's built-in `http` server plus [`ws`](https://github.com/websockets/ws)
  for WebSocket sync — no web framework. [`adm-zip`](https://github.com/cthackers/adm-zip)
  handles Campaign export/import archives.
- **Client:** A plain browser client (no framework, no build step) served as
  static files from `public/`, rendering to canvas and the DOM.
- **Storage:** Plain JSON (`library.json`) and per-Campaign asset folders under
  `data/`.
- **Tests:** Node's built-in test runner (`node --test`).

## Prerequisites

- Node.js **22 or newer** (see the `engines` field in `package.json`).

## Installation

```sh
npm install
```

## Running the app

```sh
npm start
```

This starts the local server (`node server/index.js`). By default it binds to
`localhost` on port `4173` and prints the DM View URL, for example:

```
EmberForge Lite — DM View: http://localhost:4173/
```

Open that URL for the DM View, then use the **Open Viewer** button to launch the
Viewer window for the TV or projector.

Both the host and port are configurable via environment variables:

```sh
HOST=0.0.0.0 PORT=8080 npm start
```

## Running tests

```sh
npm test
```

This runs the full test suite with Node's built-in test runner (`node --test`)
over the files in `test/`.

## Project structure

```
server/          Local Node server: HTTP + WebSocket, state, and persistence
  index.js         HTTP/WS server, static file serving, API routes, upload/export/import
  store.js         In-memory library/scene state and mutations
  persistence.js   Atomic JSON persistence and per-Scene asset storage on disk
  transfer.js      Shared Campaign export/import core (envelopes, id remap, validation)
public/          Static browser client (DM View + Viewer), no build step
  index.html       DM View shell
  viewer.html      Viewer output surface
  app.js           DM View controller
  *.js             Feature modules (camera, grid, fog, light, wall, door, token, vision, ...)
  app.css          Design-system styles
  fonts/           Bundled web fonts
test/            Node --test suites, one per feature area
data/            Local library data (campaigns, scenes, images, fog) — git-ignored
docs/adr/        Architecture Decision Records
CONTEXT.md       Domain model and ubiquitous language
PRODUCT.md       Product definition and design principles
DESIGN.md        Visual design system
```

The `data/` directory is per-machine and git-ignored: it holds the DM's own
campaigns, scenes, uploaded images, and fog masks.

## License

Released under the [MIT License](LICENSE). Copyright © 2026 Jessica Smith.
