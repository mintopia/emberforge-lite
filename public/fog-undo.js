// What puts a Fog stroke back (issue #106, ADR-0021). The third sibling of
// object-undo.js and scene-undo.js, and pure in the same way: no DOM, no
// network, no clock — masks in, a record of what changed out.
//
// Fog is the one edit on the rail with no message to invert. An Object edit or a
// Scene setting is a patch, so its inverse is another patch of the old values; a
// stroke is a raster edit to the mask (ADR-0003/0006), and the only honest
// inverse is the pixels it overwrote. So a Fog entry is a **snapshot command**:
// it carries the cells the stroke moved and the byte each held on either side of
// it, and Undo/Redo write them back into the live mask and PUT the result, which
// bumps `fog.rev` and re-syncs the Viewer. This is the entry kind #103's
// abstraction reserved by keeping commands opaque — the stack stores it exactly
// as it stores a message replay, so Fog joins one interleaved timeline.
//
// **Changed cells, not two whole masks.** The obvious record is a copy of the
// mask before and after. Two reasons this one is sparse instead:
//
//   *Size.* A mask is up to 1024px on its longest side (fog.js FOG_MAX_DIM), so
//   a pair of copies is over a megabyte, and the stack holds fifty of them per
//   Scene, for every Scene the DM edits in a session. A stroke touches the area
//   under the brush, and that is all this keeps.
//
//   *The mask has a second writer.* While Player Vision is on, a Token's Vision
//   stamps Explored into the same mask the DM paints (ADR-0013), continuously
//   and outside the Undo History. Restoring a whole mask would silently roll
//   back everything that landed after the stroke; restoring the stroke's own
//   cells reverses the stroke and leaves the rest of the mask alone.

// The record of one raster change: which cells moved (`at`, indices into the
// mask's row-major data), and what they held before (`from`) and after (`to`).
// `w`/`h` are the mask shape it was taken against, so a mask that has since been
// resized — a background swap, deliberately outside Undo (ADR-0021) — is refused
// rather than half-written.
//
// Null when there is nothing to record: an unchanged mask (a press that painted
// nothing), a missing mask, or two masks of different shapes.
export function maskDiff(before, after) {
  if (!before?.data || !after?.data) return null;
  if (before.w !== after.w || before.h !== after.h || before.data.length !== after.data.length) return null;

  const a = before.data;
  const b = after.data;
  // Two passes: count, then fill exactly-sized typed arrays. Cheaper than
  // growing three arrays cell by cell, and the buffers end up no larger than
  // the change they describe.
  let cells = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) cells++;
  if (cells === 0) return null;

  const at = new Uint32Array(cells);
  const from = new Uint8Array(cells);
  const to = new Uint8Array(cells);
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    at[n] = i;
    from[n] = a[i];
    to[n] = b[i];
    n++;
  }
  return { w: before.w, h: before.h, at, from, to };
}

// Write one side of a diff back into a live mask, mutating it: 'undo' restores
// the values from before the change, 'redo' the values after it. Returns whether
// it applied, so a caller can tell a real step from one whose mask has gone (the
// Scene's fog was resized under it, or there is no mask loaded at all) — and the
// shape is checked before anything is written, so a refusal never leaves the
// mask part-way between two states.
export function applyMaskDiff(mask, diff, direction) {
  if (!mask?.data || !diff) return false;
  if (mask.w !== diff.w || mask.h !== diff.h) return false;
  const values = direction === 'redo' ? diff.to : diff.from;
  const { at } = diff;
  for (let n = 0; n < at.length; n++) mask.data[at[n]] = values[n];
  return true;
}

// The action name the Edit menu appends ("Undo Reveal Fog"), naming the brush the
// DM painted with. 'hide' hides; anything else reveals, the same rule stampFog
// applies to a stamp's mode.
export function fogStrokeLabel(mode) {
  return mode === 'hide' ? 'Hide Fog' : 'Reveal Fog';
}
