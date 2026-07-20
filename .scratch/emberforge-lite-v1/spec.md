# Spec: EmberForge Lite v1

Status: ready-for-agent

_Vocabulary follows `CONTEXT.md`. Respects ADR-0001..0004._

## Problem Statement

A DM running a tabletop RPG in a physical room wants to show maps to players on a TV or projector while privately controlling what those players can see. Existing virtual tabletops assume online play, accounts, and cloud hosting; they are heavy to set up for a group sitting around one table. The DM needs to prep maps ahead of time, reveal a map's areas gradually as players explore, frame just the relevant part of the map on the shared screen, and use simple pointing and measurement aids — all from their own laptop, offline, with nothing to log into.

## Solution

A local, account-free virtual tabletop that runs entirely on the DM's laptop. A single local server serves the app and stores everything on disk. The DM works in the **DM View** in their browser and opens a separate **Viewer** window that is dragged onto the projector and fullscreened. The Viewer is a pure output surface: it shows exactly the region of the current scene that the DM's **Camera** frames, in 16:9, with fog, grid, visible overlays, and any shared measurements/pings — and nothing else.

The DM organises maps as **Scenes** inside **Campaigns**. Each Scene has a background image (which defines its coordinate space), optional layered **Overlays**, a configurable **Grid** that also sets the measurement scale, and a hand-painted **Fog** mask. The DM can freely prep and edit any Scene without disturbing what players currently see; only the **Presented Scene** is mirrored to the Viewer, live, over a WebSocket. Everything persistent autosaves continuously.

## User Stories

### Campaigns & Scene library
1. As a DM, I want to create a Campaign, so that I can group the Scenes for one game together.
2. As a DM, I want to rename and delete a Campaign, so that I can keep my library tidy.
3. As a DM, I want to see a list of my Campaigns, so that I can choose which game I'm running.
4. As a DM, I want to create a Scene inside a Campaign, so that I can prepare a map.
5. As a DM, I want to rename, duplicate, and delete a Scene, so that I can manage and reuse my maps.
6. As a DM, I want to reorder Scenes within a Campaign, so that they sit in the order I'll use them.
7. As a DM, I want my whole library to persist on disk, so that it's all there next time I start the app.

### Backgrounds & images
8. As a DM, I want to add a background image to a Scene by drag-drop or file picker, so that I have a map to work on.
9. As a DM, I want the background image's pixel dimensions to define the Scene's coordinate space, so that everything else lines up to it.
10. As a DM, I want to replace a Scene's background, so that I can swap in a better map.
11. As a DM, I want image files copied into the Scene's own storage on disk, so that my library is self-contained and portable.

### Overlays
12. As a DM, I want to add one or more Overlay images on top of the background, so that I can layer props, annotations, or reveal images.
13. As a DM, I want to position, scale, and z-order each Overlay at edit time, so that it sits exactly where I want it.
14. As a DM, I want to toggle each Overlay's visibility during play, so that I can reveal or hide it at the right moment.
15. As a DM, I want an Overlay's visibility change to appear on the Viewer immediately, so that players see the reveal as I trigger it.
16. As a DM, I want Overlay placement to persist per Scene, so that my prep is preserved.

### Grid & scale
17. As a DM, I want to choose a square or hex Grid for a Scene, so that it matches my play style.
18. As a DM, I want to set the Grid's cell size and offset in Scene pixels, so that it aligns to the map's drawn grid.
19. As a DM, I want to set hex orientation (pointy-top or flat-top), so that hex maps render correctly.
20. As a DM, I want to set how much real-world distance one cell represents (default 5 ft), so that measurements read in the right units.
21. As a DM, I want the Grid shown on both the DM View and the Viewer by default, so that players can count movement.
22. As a DM, I want a per-Scene toggle to hide the Grid from the Viewer, so that gridless or artistic maps look clean to players.
23. As a DM, I want the Grid to always show on my DM View, so that I can align things even when players don't see it.

### Camera
24. As a DM, I want to frame a Camera rectangle over the Scene, so that I control which part players see.
25. As a DM, I want the Camera locked to the Viewer's 16:9 aspect ratio, so that players never see distortion or letterboxing.
26. As a DM, I want to move (pan) the Camera, so that I can follow the party across the map.
27. As a DM, I want to resize (zoom) the Camera, so that I can focus tight on a room or pull back for the whole battle.
28. As a DM, I want the Camera constrained within the Scene's bounds, so that players never see empty space off the map.
29. As a DM, I want the Viewer to render exactly the Camera's framed region scaled to fill the screen, so that the shared screen shows precisely what I intend.
30. As a DM, I want the Camera position saved per Scene, so that presenting a Scene resumes where I left it.
31. As a DM, I want Camera changes on the Presented Scene to update the Viewer live, so that panning and zooming are smooth for players.

### Fog of war
32. As a DM, I want each Scene to start fully covered by Fog, so that nothing is revealed before play.
33. As a DM, I want to paint Fog away with a reveal brush, so that I uncover areas as players explore.
34. As a DM, I want to paint Fog back with a hide brush, so that I can re-conceal areas.
35. As a DM, I want to change the brush size, so that I can reveal broad areas or fine detail.
36. As a DM, I want brush edges to have a short soft falloff, so that reveals look natural rather than hard-edged.
37. As a DM, I want to see hidden areas as a translucent tint on my DM View, so that I can prep and see through the Fog.
38. As a DM, I want players to see hidden areas as solid black on the Viewer, so that they learn nothing about unexplored map.
39. As a DM, I want Fog reveals on the Presented Scene to appear on the Viewer immediately, so that exploration feels live.
40. As a DM, I want the Fog mask saved per Scene, so that reveals persist across a restart mid-session.

### DM View vs Viewer
41. As a DM, I want to open the Viewer as a separate window, so that I can put it fullscreen on the projector.
42. As a DM, I want to edit and prep Scenes that are not currently presented, so that I can work ahead without players seeing it.
43. As a DM, I want to choose which Scene is the Presented Scene, so that I control what's on the shared screen.
44. As a DM, I want switching the Presented Scene to update the Viewer instantly, so that transitions between maps are clean.
45. As a DM, I want the Viewer to have no controls of its own, so that a stray click or key on the shared screen can't change what players see.
46. As a DM, I want the Viewer to reconnect and restore the current state if it's reloaded, so that a hiccup doesn't derail the session.

### Measurement tools
47. As a DM, I want a ruler tool that shows distance in feet as I drag, so that I can measure movement and range.
48. As a DM, I want a cone tool sized in feet, so that I can show cone-shaped spell areas.
49. As a DM, I want a circle tool sized by radius in feet, so that I can show radius/sphere spell areas.
50. As a DM, I want a square tool sized in feet, so that I can show cube/square areas.
51. As a DM, I want every measurement sized via the Grid scale, so that a 30 ft cone is actually 30 ft on this map.
52. As a DM, I want to choose per measurement whether it's DM-only or shared to the Viewer, so that I can measure privately or show players a spell area.
53. As a DM, I want shared measurements to appear on the Viewer live, so that players see exactly the area affected.
54. As a DM, I want measurements to be ephemeral and clear on scene change, so that they don't clutter or persist unintentionally.
55. As a DM, I want to dismiss/clear an active measurement, so that I can tidy the screen when done.

### Pings
56. As a DM, I want to drop a Ping on a point, so that I can draw players' eyes to a spot.
57. As a DM, I want the Ping to be an animated expanding ring that auto-expires after a couple of seconds, so that it's noticeable but not permanent.
58. As a DM, I want Pings always shown on the Viewer, so that they serve their purpose of directing player attention.

### Persistence & resilience
59. As a DM, I want every edit to autosave with no save button, so that I never lose prep or in-session reveals and never wonder whether I saved.
60. As a DM, I want to restart the app mid-session and resume exactly, so that a crash or accidental close doesn't cost me the game state.

## Implementation Decisions

### Architecture (see ADR-0001, ADR-0002)
- A single local Node server serves the static client and owns persistence. No accounts, no cloud, no external database.
- Scenes are stored as JSON; background/overlay images and the Fog mask are stored as files on disk, one folder per Scene, nested under its Campaign (e.g. a campaign folder containing scene folders). Layout is server-owned; the client never touches disk directly.
- The DM View and Viewer are the same client bundle, both plain web clients. Sync is a WebSocket to the local server; the server holds the source of truth and broadcasts state changes. No `BroadcastChannel`.
- Client is decoupled from packaging so an Electron shell can wrap it later with no client changes (ADR-0002). Electron is out of scope now.
- Server stack is minimal: Node built-in `http` for static + data, the `ws` library for WebSocket. No web framework unless a concrete need appears.

### Domain core (Seam A)
- A single pure module, importable by both client and server, with no DOM and no Node I/O, holds all logic that can be wrong:
  - **Grid & scale:** cell geometry for square and hex (with orientation and offset); conversions between Scene-Space pixels and real-world feet.
  - **Measurement geometry:** given a tool (ruler/cone/circle/square), an origin, and a drag/target, produce the shape and its size in feet using the Grid scale.
  - **Camera framing:** given the Viewer aspect (16:9) and Scene bounds, produce a valid Camera rect on pan/resize, clamped inside the Scene; produce the Scene→Viewer transform.
  - **Fog mask operations:** apply reveal/hide brush stamps (position, radius, soft falloff) to a plain single-channel buffer.
  - **Scene-state reducer:** apply edits/actions to Scene state; classify state as persistent (background, overlays + visibility, grid, fog, camera) vs ephemeral (measurements, pings).

### Fog (see ADR-0003, ADR-0004)
- Fog is a single-channel 8-bit raster mask stored per Scene as a reduced-resolution PNG (a fraction of the background per axis). Rendering scales it up with bilinear filtering; combined with soft brush stamps this yields the short falloff.
- v1 fog is manual-only. No walls, vision, or dynamic lighting. Fog remains its own independent Scene layer so a future vision layer can compute into a mask without redesigning Scenes/Overlays/Fog.

### Sync protocol (Seam B)
- WebSocket message contract covers: selecting the Presented Scene; live edits to the Presented Scene (camera, fog strokes, overlay visibility, grid-on-viewer toggle); and ephemeral broadcasts (shared measurements, pings). DM-only measurements never leave the DM View.
- On connect/reconnect the server sends the current Presented Scene's full renderable state so a reloaded Viewer restores exactly.
- Editing a non-presented Scene persists but broadcasts nothing.

### Persistence
- Autosave: every persistent edit writes through to disk continuously; there is no explicit save action. Ephemeral state (measurements, pings) is never written to disk.
- Campaign/Scene CRUD and reorder mutate the on-disk store; image import copies uploaded files into the owning Scene's folder.

## Testing Decisions

- **What makes a good test here:** assert external behaviour, not implementation. For the domain core that means: given inputs (grid config, brush stamp, camera pan, measurement drag), assert the returned values (feet, clamped rect, mask buffer contents, shape geometry) — never internal call sequences. For the server that means: drive real WebSocket messages / store operations and assert observable outcomes (files on disk, payloads broadcast), not private methods.
- **Seam A — domain core:** unit tests over the pure module. Highest-value, deterministic, no I/O. Cover square/hex scale conversions, each measurement shape's size-in-feet, camera clamping at Scene edges and on resize (aspect preserved), fog reveal-then-hide round-trips and falloff at stamp edges, and reducer classification of persistent vs ephemeral actions.
- **Seam B — server:** integration tests driving the WebSocket handlers and store against a temp directory. Cover: Scene JSON + Fog + image persistence round-trips; presenting a Scene emits the full state to the Viewer; a live edit to the Presented Scene broadcasts the right payload while an edit to a non-presented Scene broadcasts nothing; a DM-only measurement is not broadcast while a shared one is; reconnect restores current state.
- **Runner:** `node --test` with `node:assert`. No Jest/Vitest/other framework (ADR-0001 minimalism). Temp dirs via `node:fs`/`node:os`.
- **Prior art:** none yet — this is the first code in the repo. These two seams establish the pattern for future tests.
- **Not tested automatically:** canvas pixel rendering (does the Fog/grid/camera actually look right). Verified manually/visually. The math that feeds rendering is covered at Seam A.

## Out of Scope

- Electron packaging (deferred; client kept Electron-ready — ADR-0002).
- Movable tokens / live-dragging Overlays during play (Overlays are static, toggle-only).
- Automatic line-of-sight, dynamic lighting, and walls/doors (deferred — ADR-0004).
- Configurable Viewer aspect ratio (fixed 16:9 for v1).
- Grid snapping for Overlays or measurements.
- Explicit Fog-brush undo/redo (reveal/hide brushes already let the DM correct mistakes).
- Multi-device Viewer setup UI beyond the fact that the WebSocket transport permits it; v1 targets a same-laptop popout on the projector.
- Accounts, networking beyond the local machine/LAN, and any cloud or multi-DM collaboration.
- Initiative tracking, character sheets, dice rolling, or other play aids not listed above.

## Further Notes

- Fixed 16:9 Viewer aspect is a deliberate v1 simplification; a configurable aspect ratio is an easy later addition and a likely first follow-up for non-16:9 projectors.
- The Camera and Fog resolutions are physical-world tuning points: real projectors and maps vary, so cell size and fog resolution should stay adjustable rather than hard-coded magic numbers.
- Because Overlays are static and there are no movable tokens, there is nothing whose movement fog must react to — this is what makes manual-only fog coherent for v1 (ADR-0004).
- The Viewer being control-free (story 45) is a safety property: the shared screen must be immune to accidental input.
