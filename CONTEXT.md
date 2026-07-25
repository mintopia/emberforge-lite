# EmberForge Lite

A local, account-free virtual tabletop for in-person tabletop RPGs. The DM runs it on a laptop; players see a scene projected on a TV or screen.

## Language

**DM View**:
The control window the DM works in — browses and edits scenes, paints fog, prepares scenes that aren't currently on screen. Only the DM sees this.
_Avoid_: admin, editor, GM screen

**Viewer**:
The separate popout window shown fullscreen on the TV/projector. A pure output surface with no controls of its own — it renders exactly the region the DM's Camera frames, scaled to fill the screen. Displays only what players are meant to see for the Presented Scene.
_Avoid_: player window, projector view, output

**Camera**:
The rectangle in scene space, controlled entirely from the DM View, that defines what the Viewer shows. Locked to the Viewer's 16:9 aspect ratio so players never see distortion or letterboxing. Moving it pans the players' view; resizing it zooms; it can also be rotated in fixed 90° steps — the Viewer turns the framed region accordingly (a 180° turn faces the map toward players across the table), and the frame in the DM View marks which edge is the Viewer's top.
_Avoid_: viewport, frame, window

**Campaign**:
A named collection of Scenes belonging to one game. The top level of the library; each Campaign owns its Scenes and their image files on disk.
_Avoid_: game, project, folder

**Campaign Export**:
A single portable file (`<CampaignName>.emberforge.zip`) that captures one Campaign completely — its name and its Scenes in order, with every Scene's settings, Objects, images, and Fog (Explored history included, since it lives in the Fog mask). It carries nothing the Campaign doesn't own: the colour palette and the Presented Scene stay behind. Importing one always creates a Campaign with fresh identity; when its name matches an existing Campaign the DM chooses **Keep Both** (it arrives as "Name (2)") or **Replace** (the old Campaign is removed only after the new one has fully landed — and if it held the Presented Scene, the Viewer goes blank). Import is all-or-nothing: a damaged or foreign file changes nothing.
_Avoid_: backup, save file, archive, bundle

**Scene**:
A single prepared map belonging to a Campaign: one background image, a grid, and an ordered stack of Objects (Overlays, Text, Drawings, Measurements) interleaved with the Fog layer. The unit the DM creates, edits, and presents.
_Avoid_: map, board, level

**Object**:
A discrete, persisted, z-ordered thing that lives in a Scene's stack — an Overlay, a Text, a Drawing, a Measurement, a Light, a Wall, a Door, or a Token. Every Object carries a lock and up to two independent axes, whatever its type:
- **Visible / Hidden** — Hidden removes it from both the DM View and the Viewer (for a Wall or Door, it also stops blocking light; for a Token, it also stops its light and its Vision). A hidden Light, Door, or Token keeps a faded ghost of its marker in the DM View, whatever tool is active; a hidden Wall shows nothing.
- **Shared / DM-only** — Shared means players see it (when visible); DM-only means only the DM does. DM-only is the counterpart to Shared and carries the DM's own signal colour, distinct from the azure Shared signal. Walls, Doors, and Tokens have no Shared axis: they are invisible to players by nature and always take effect on both views.
- **Locked** — a Locked Object can't be moved or resized on the map; it's still shown, and can only be picked by its row in the object list — except a locked Light, Door, or Token, whose marker can still be clicked on the map to reach its On/Off or Open/Closed control (locking pins geometry, not state).
The Fog is a layer in the same stack but is not an Object: it can't be hidden, locked, or shared, only re-ordered.
_Avoid_: item, element, shape, entity

**Scene Space**:
The coordinate system for a Scene, defined as the background image's native pixel dimensions. Overlays, the grid, the fog mask, and the Camera are all expressed in these pixels; the Camera is bounded within them.
_Avoid_: world space, canvas coords, map coordinates

**Tile**:
A single square piece of a Scene's background image that the DM View and Viewer load and decode independently of the rest, so neither ever handles the whole background at once. Every Tile is positioned in Scene Space. Tiles are never authored or hand-edited — they are generated from the background original (see Tile Pyramid).
_Avoid_: chunk, block, square (the Grid owns "cell")

**Tile Pyramid**:
The complete set of a Scene background's Tiles across a stack of Pyramid Levels, each Level half the resolution of the one below, all derived from the background original. A per-Scene derived cache: it is regenerated from the original whenever missing — on background upload, on Campaign import, or the first time a pre-tiling Scene is opened to edit — is never authored by hand, and is never carried in a Campaign Export (an Export ships the background original alone; the Pyramid is rebuilt on import). The DM View and Viewer always render a Scene's background from its Tile Pyramid, drawing Tiles from the Pyramid Level that matches the current Camera zoom.
_Avoid_: mipmap, LOD, tileset

**Pyramid Level**:
One resolution tier of a Tile Pyramid — the whole background at a given scale, cut into Tiles. The top Level is the background's native resolution; each Level below halves it, down to the Level at which the whole background fits a single Tile. The renderer picks the Level whose resolution matches what is on screen, so it decodes roughly one screen's worth of pixels at any zoom.
_Avoid_: zoom level (ambiguous with the Camera's zoom %), mip, LOD

**Grid**:
The cell overlay on a Scene. Square or hex (hex carries an orientation); configurable cell size and offset, all in Scene Space pixels. Also defines the Scene's measurement scale: one cell equals a configurable real-world distance (default 5 ft).
_Avoid_: mesh, tiles, squares

**Fog**:
A freeform raster mask over a Scene's Scene Space that hides map areas. The DM paints it with reveal and hide brushes of varying size; brush edges have a short soft falloff. Stored per Scene as a reduced-resolution 8-bit PNG. The DM sees hidden areas as a translucent tint (so they can prep through it); the Viewer renders hidden areas as solid black. When the Scene's Player Vision is on, revealed areas split further: areas inside a Token's current Vision render clear, Explored areas outside it render under semi-opaque fog on the Viewer (a reduced-strength tint in the DM View). Fog is a single layer positioned within the Scene's Object stack: Objects below it are occluded by fog on the Viewer, Objects above it float over fog — so dragging Fog up or down in the object list is how the DM controls what fog hides. Fog itself is never hidden, locked, or shared.
_Avoid_: fog of war (in code), mask (ambiguous), cover

**Overlay**:
An Object whose content is an image layered on the background within Scene Space. Positioned, scaled, and z-ordered by the DM at edit time. Like every Object it carries Visible, Shared, and Locked; a Shared, visible Overlay appears on the Viewer.
_Avoid_: token, sprite, layer

**Text**:
An Object that renders a run of words on the map in Scene Space. The DM types the words in place and formats them (font, fill, outline, size, alignment, weight). Sized and z-ordered like any Object; Shared Text appears to players. Unaffected by scene lighting unless its per-instance "affected by lighting" option is on.
_Avoid_: label, caption, note, annotation

**Drawing**:
An Object made of freehand strokes the DM draws in Scene Space with a chosen colour and thickness. One Drawing collects every stroke made in a single drawing pass; z-ordered, movable, and scalable like any Object; a Shared Drawing appears to players. Unaffected by scene lighting unless its per-instance "affected by lighting" option is on.
_Avoid_: sketch, scribble, ink, annotation

**Measurement**:
An Object that reports a distance or area the DM lays out in Scene Space (ruler, cone, circle, square), sized in real-world distance via the Grid scale (a 30 ft cone is really 30 ft on this map). Persisted and z-ordered like any Object. Its Shared axis is what the azure/DM signal was built for: a Shared Measurement shows on the Viewer in the Shared colour, a DM-only one shows only to the DM in the DM signal colour (a Measurement never dims when DM-only — it changes colour instead).
_Avoid_: template, annotation, ruler (that's one kind)

**Ambient Light**:
The scene-wide light every point of a Scene receives before any placed Light is counted. Two knobs, set in the Scene's settings: **Light Level** (its brightness; 100% with a white Colour reproduces the unlit-feature look) and **Colour** (steel-blue for moonlight, amber for dusk). Illumination at a point is the Ambient Light plus every lit Light reaching it, summed and capped at full — lighting can darken or tint the map but never brighten it past its native pixels.
_Avoid_: global light, environment, shade, darkness

**Light**:
An Object that emits light from a point in Scene Space, with a colour, intensity, radius, and falloff. Carries the universal Object axes (Visible, Shared, Locked) plus a Light-specific **On / Off** toggle: a Light that is Off keeps its marker in the DM View but emits nothing anywhere. A DM-only Light illuminates the DM View only; a Shared Light illuminates both views. Its position in the Object stack does not affect how its light renders.
_Avoid_: light source, lamp, glow, emitter, lit/doused (too prose-like)

**Wall**:
An Object that blocks light: a chain of straight segments in Scene Space, open or closed, that placed Lights cannot illuminate past (Ambient Light is never blocked). The wall line itself is DM chrome — players never see it, only its effect as shadow. A Wall carries Visible and Locked but no Shared axis: when visible it occludes both views, and when hidden it blocks nothing. A wall that can block or unblock is not a Wall — it's a Door.
_Avoid_: barrier, occluder, obstacle, line-of-sight blocker

**Door**:
An Object that is a single blocking segment with an **Open / Closed** state: Closed blocks light exactly like a Wall segment; Open blocks nothing while keeping its marker in the DM View. Like a Wall, it is invisible to players and has no Shared axis. Converting a Wall segment into a Door splits that Wall; a new Door starts Closed.
_Avoid_: gate, portal, opening, passage

**Token**:
An Object that stands where one or more party members stand in a Scene. It renders only in the DM View — a circular, grid-cell-sized chip with a short configurable label (1–2 characters, default "P") and a configurable colour; players never see the chip. A Token carries an embedded light — the same fields, presets, and On/Off toggle as a Light, defaulting to None — whose light illuminates both views and is blocked by Walls and closed Doors like any Light. It also carries a Vision. Like Walls and Doors it has no Shared axis; Hidden stops everything it does; Locked pins its position but leaves its marker controls clickable.
_Avoid_: party marker, pawn, mini, character, piece

**Vision**:
What a Token currently sees: every point with an unobstructed line of sight from the Token's chip centre (Walls and closed Doors block sight exactly as they block light) that is either lit or within the Token's darkvision distance. A point is lit when it lies inside the wall-clipped radius of any emitting Light players can see — a Shared placed Light or any Token's light, never a DM-only Light — or anywhere at all when the Scene's Ambient Light Level is 50% or higher. Sight into lit areas has no distance limit. Darkvision is a distance in feet (0 = none); presets: Normal, Darkvision 60, Darkvision 120 (Devil's Sight is not a distinct preset or ability — 120 ft covers it).
_Avoid_: line of sight (only the occlusion half), sight radius, field of view

**Player Vision**:
A per-Scene setting (default off, set in the Lighting tab) that puts the party's Vision in charge of what players see. Off: the Viewer behaves classically — painted Fog, lighting, and wall shadows only; Tokens don't gate visibility (their light still shines) and nothing is stamped Explored. On: players see only what Tokens currently see — unexplored areas solid black, Explored-but-unseen areas semi-opaque, currently visible areas clear; with no visible Token, nothing is currently visible. On the Viewer the three bands are dimmed by different layers, and one rule keeps them in order: ground the party can see right now never renders darker than ground it merely remembers. Without it the falloff rim of every pool of light — currently visible, but lit by almost nothing — meets the fixed brightness of the Explored band at a cliff, drawing a dark ring around the party.
_Avoid_: fog of war mode, vision mode, visibility toggle

**Explored**:
The parts of a Scene that have ever been inside any Token's Vision while Player Vision is on. Entering a Token's Vision stamps reveal into the Scene's Fog mask — the same mask the DM paints — the moment the Vision reaches it (a drag, a Door opening, a Light turning on). Explored reveal is permanent, with one exception: Undo of the edit that caused a reveal also retracts the Explored it stamped (a vision-affecting edit snapshots the mask into its undo entry while Player Vision is on). The hide brush also re-hides Explored areas; manual paint always wins over history.
_Avoid_: discovered, memory, seen (ambiguous with currently visible)

**Group**:
An Object that gathers other Objects into one named entry in a Scene's stack. One level deep — a Group never contains a Group; Fog and the Camera can never be grouped. Members keep their own order inside it, and the Group's Lock / Shared / Visible act as overrides: the restrictive side wins for every member (locked, DM-only, or hidden Group), the permissive side defers to each member's own setting. On the map a member is picked directly, as if ungrouped; the Group itself is picked by its row.
_Avoid_: folder, container, layer group

**Ping**:
An ephemeral attention marker the DM drops on a point to draw players' eyes — an animated expanding ring that auto-expires after a couple of seconds. Always shared to the Viewer.
_Avoid_: marker, beacon, pointer

**Presented Scene**:
The one Scene currently pushed to the Viewer. The DM can edit other Scenes without changing what players see. From the DM View, the Presented Scene always belongs to the Active Campaign: leaving that Campaign — Closing it or switching to another — ends the presentation and blanks the Viewer, and deleting the Campaign or Scene that holds it does the same. Editing other Scenes *within* the Active Campaign never changes what players see.
_Avoid_: active scene, live scene

**Active Campaign**:
The one Campaign the DM View currently has open. The sidebar shows only its Scenes; every other Campaign is reachable only through the application menu (Open Campaign / Recent Campaigns), never a sidebar switcher. Exactly one Campaign is active at a time, or none (the Landing state). Which Campaign is active is DM-View-local — it is never shared and never changes what players see — but it is remembered across launches, and on launch a surviving Presented Scene forces its own Campaign active so players' view is never interrupted.
_Avoid_: open campaign, current campaign, selected campaign

**Landing**:
The neutral state of the DM View when no Campaign is active: no sidebar Scenes and no stage, only the affordances to create, Open, Import, or reopen a Recent Campaign. Where Closing a Campaign leaves the DM, and where launch lands when there is no Presented Scene and no remembered Active Campaign to resume.
_Avoid_: home, dashboard, empty state, start screen

**Undo History**:
The per-Scene record of the DM's own edits to the Scene being edited, walked back by Undo and forward by Redo (standard hotkeys; an Edit entry in the application menu). It covers edits to the Scene document — Objects (add, remove, move, resize, rotate, edit, reorder, group, ungroup, paste, and the Visible / Shared / Locked axes), the Grid, the Lighting, Player Vision, and Fog (painted strokes and the Explored a vision-affecting edit stamped) — as one interleaved timeline in the order the edits happened. It does **not** cover the Camera (pan, zoom, 90° rotate, lock — that is navigation, not an edit), a background image swap, or any library-structural action (create / delete / rename / reorder a Campaign or Scene, Present, Import, palette — those keep their own confirmations). It is DM-View-local (the family of ADR-0012 state) and lives only in memory: it survives switching Scenes and back, and is dropped on reload, on Scene delete or reimport, on a background swap, and when another window changes the Scene's Objects or settings. A Fog stroke from another window is the one foreign change it survives — a Fog step puts back the cells it painted, not the whole mask, so it stays valid alongside somebody else's painting. Undo/Redo apply live and without ceremony even to the Presented Scene.
_Avoid_: history (ambiguous), version history, revisions, timeline (the Object stack owns "order")
