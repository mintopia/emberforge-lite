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
The rectangle in scene space, controlled entirely from the DM View, that defines what the Viewer shows. Locked to the Viewer's 16:9 aspect ratio so players never see distortion or letterboxing. Moving it pans the players' view; resizing it zooms.
_Avoid_: viewport, frame, window

**Campaign**:
A named collection of Scenes belonging to one game. The top level of the library; each Campaign owns its Scenes and their image files on disk.
_Avoid_: game, project, folder

**Scene**:
A single prepared map belonging to a Campaign: one background image, zero or more overlay images, a grid, and a fog mask. The unit the DM creates, edits, and presents.
_Avoid_: map, board, level

**Scene Space**:
The coordinate system for a Scene, defined as the background image's native pixel dimensions. Overlays, the grid, the fog mask, and the Camera are all expressed in these pixels; the Camera is bounded within them.
_Avoid_: world space, canvas coords, map coordinates

**Grid**:
The cell overlay on a Scene. Square or hex (hex carries an orientation); configurable cell size and offset, all in Scene Space pixels. Also defines the Scene's measurement scale: one cell equals a configurable real-world distance (default 5 ft).
_Avoid_: mesh, tiles, squares

**Fog**:
A freeform raster mask over a Scene's Scene Space that hides map areas. The DM paints it with reveal and hide brushes of varying size; brush edges have a short soft falloff. Stored per Scene as a reduced-resolution 8-bit PNG. The DM sees hidden areas as a translucent tint (so they can prep through it); the Viewer renders hidden areas as solid black.
_Avoid_: fog of war (in code), mask (ambiguous), cover

**Overlay**:
An image layered on the background within Scene Space. Positioned, scaled, and z-ordered by the DM at edit time. During play the DM only toggles its visibility, which broadcasts to the Viewer — overlays are never dragged or repositioned live.
_Avoid_: token, sprite, layer

**Measurement**:
An ephemeral distance/area shape the DM draws in Scene Space (e.g. ruler, cone, square), sized in real-world distance via the Grid scale. Each instance is either DM-only or shared to the Viewer, chosen as it's drawn. Never persisted; cleared on scene change.
_Avoid_: template, annotation, ruler (that's one kind)

**Ping**:
An ephemeral attention marker the DM drops on a point to draw players' eyes — an animated expanding ring that auto-expires after a couple of seconds. Always shared to the Viewer.
_Avoid_: marker, beacon, pointer

**Presented Scene**:
The one Scene currently pushed to the Viewer. The DM can edit other scenes without changing what players see.
_Avoid_: active scene, live scene
