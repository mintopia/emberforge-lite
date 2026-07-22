# Camera rotation in 90° steps

Type: feature
Status: resolved

User request (2026-07-22): "Allow camera viewport to be rotated — suggest
fixed 90 degree increments."

## Confirmed design

- Camera grows `rotation ∈ {0, 90, 180, 270}` (default 0). Rotating steps
  about the rect centre; at 90/270 width and height swap (the Scene Space
  rect becomes 9:16) so the Viewer always fills its 16:9 screen undistorted.
- Controls: Rotate CW / CCW chips in the Camera's selection panel (the chip
  idiom). No free rotation.
- The Camera frame in the DM View marks which edge is the Viewer's top, so
  orientation is always legible; the DM View itself never rotates.
- The Viewer turns the framed region accordingly — 180° faces the map toward
  players across the table.
- camera-core (ADR-0005) owns the pure model: rotate step (centre-preserving
  w/h swap + clamp), and `cameraViewBox`/`projectToViewer` grow the
  rotation; the server's defensive clamp learns the swapped aspect so it
  can't "correct" a rotated camera back to 16:9.
