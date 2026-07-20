# Fog is a reduced-resolution feathered raster mask

Fog is stored as a single-channel 8-bit PNG at a fraction of the background's resolution (e.g. ¼ per axis), not at full scene resolution and not as grid cells. The DM paints it with soft round brushes, so the stored alpha carries a short falloff at stroke edges for free; rendering scales the low-res mask up under bilinear filtering, which reinforces the smooth edge.

Chosen because a full-resolution mask for a large background (tens of megapixels) is wasteful to store, transmit over the WebSocket, and repaint every brush stroke, while grid-cell fog can't do the freeform brush drawing the brief requires. The trade-off is that fog boundaries are intentionally soft rather than pixel-crisp — acceptable and even desirable for fog, but a future reader wondering why the mask looks blurry or is smaller than the background should find the reason here.
