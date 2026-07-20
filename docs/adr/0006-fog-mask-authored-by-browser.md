# The Fog mask PNG is authored by the browser; the server stores and relays

The reduced-resolution Fog mask (ADR-0003) is produced and consumed as a PNG by
the client, exactly as background and overlay images already are: the DM View
holds the live single-channel mask buffer, stamps brush strokes into it through
the pure Fog core (`public/fog.js`, Seam A), and `PUT`s the encoded PNG to the
server, which stores it as an opaque per-Scene asset and serves it back. The
server never decodes or re-encodes the mask — it owns no PNG codec.

Two channels carry Fog to the Viewer, matching the two things it needs:

- **Live** — while the DM paints, the DM View sends `fog/stroke` messages (scene-
  space brush stamps) which the server relays to every other client. Each client
  replays the stamp through the same pure core, so a reveal appears on the
  presented Viewer immediately without shipping the whole mask per frame.
- **Authoritative** — on brush-up the DM `PUT`s the full mask PNG; the store bumps
  a per-Scene `fog.rev`, and the resulting `state` broadcast tells every client to
  re-fetch the persisted PNG. That fetch is the convergence point: a Viewer that
  joined mid-stroke, or drifted through a dropped relay, snaps back to exactly what
  the DM has, and the mask is what restores after a restart.

Chosen because browsers encode/decode PNG natively (`canvas.toBlob`, `<img>` +
`getImageData`), so making the client the mask's author reuses the exact
image-upload path already built for backgrounds and overlays and keeps a PNG codec
out of the minimal Node server (ADR-0001). The store still owns the Fog *descriptor*
(`{ file, w, h, rev }`) as ordinary persistent Scene state; only the pixel bytes
live outside it, on disk, like every other image. The mild cost is that the raw
mask bytes are not clamped by the server the way the Camera rect is — acceptable
because a wrong Fog stamp only mis-paints a soft mask (the Viewer renders fog black
regardless), whereas a wrong Camera would show players off-map. A future reader
wondering why Fog has both a stroke-relay and a PNG re-fetch, or why the server
treats the mask as an opaque blob, should find the reason here.
