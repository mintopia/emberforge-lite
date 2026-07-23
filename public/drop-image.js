// Pure helpers for OS drag-and-drop image import (ticket #75).
//
// Extracted so they can be unit-tested with `node --test` without a DOM. The
// drop handler in app.js imports these and wires them to the upload functions.

// MIME types the server accepts for backgrounds and overlays (server/index.js ~50).
export const SUPPORTED_DROP_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_DROP_BYTES = 64 * 1024 * 1024; // must match server MAX_UPLOAD_BYTES

// Partition a FileList (or array of Files) into accepted and rejected groups.
// A file is accepted if its MIME type is in SUPPORTED_DROP_MIMES AND its size
// is within the upload ceiling.
//
// Returns { accepted: File[], rejected: File[] }.
export function filterDropFiles(files) {
  const accepted = [];
  const rejected = [];
  for (const f of files) {
    if (SUPPORTED_DROP_MIMES.has(f.type) && f.size <= MAX_DROP_BYTES) {
      accepted.push(f);
    } else {
      rejected.push(f);
    }
  }
  return { accepted, rejected };
}

// Decide whether to upload the first accepted file as the background or as an
// overlay, based on whether the Scene already has a background.
//
// Rule: if `sceneHasBackground` is false, the first accepted file becomes the
// background (so a DM can set a map by simply dropping it). Once a background
// exists every dropped file is added as an overlay instead — the DM chose the
// background deliberately via pick-bg or a prior drop, so subsequent drops
// augment rather than replace.
//
// Returns an array of { file, route } objects, where route is 'background' or
// 'overlay'. Empty when `accepted` is empty.
export function dropRoute(accepted, sceneHasBackground) {
  if (accepted.length === 0) return [];
  const result = [];
  let remainingAsOverlays = sceneHasBackground;
  for (let i = 0; i < accepted.length; i++) {
    if (i === 0 && !remainingAsOverlays) {
      result.push({ file: accepted[i], route: 'background' });
      remainingAsOverlays = true; // subsequent files in this drop → overlays
    } else {
      result.push({ file: accepted[i], route: 'overlay' });
    }
  }
  return result;
}

// Build a human-readable rejection message for files that were not accepted.
// Matches the language used by task.fail() in the upload functions.
export function rejectionMessage(rejected) {
  if (rejected.length === 0) return null;
  const names = rejected.map((f) => f.name).join(', ');
  const tooLarge = rejected.filter((f) => f.size > MAX_DROP_BYTES);
  if (tooLarge.length > 0 && tooLarge.length === rejected.length) {
    return `File too large (max 64 MB): ${names}`;
  }
  if (tooLarge.length > 0) {
    return `Unsupported or too-large files skipped: ${names}`;
  }
  return `Unsupported file type: ${names}`;
}
