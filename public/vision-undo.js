// What Undo has to take back when the edit it reverses stamped Explored (issue
// #107, ADR-0021 amending ADR-0013). The fourth sibling of object-undo.js,
// scene-undo.js and fog-undo.js, and pure in the same way: a message and an
// Object stack in, a verdict out. The live mask is app.js's, the diff itself is
// fog-undo.js's.
//
// ADR-0013 held Explored permanent and the hide brush the only correction. A
// general Undo changes that bargain: Cmd-Z on an accidental Token drag should
// return the Token *and* re-hide the corridor its sight swept, in one step,
// rather than leave the DM hunting with a brush. So a vision-affecting edit
// carries a Fog snapshot on its undo entry, Undo puts the pre-edit mask back
// alongside reversing the edit, and Redo puts the post-edit mask forward again.
//
// **What counts is the Object's type, not the fields a patch names.** Vision is
// solved (vision.js) from four kinds of Object — a Token both sees and emits, a
// Light lights, a Wall and a closed Door block — plus the Scene's own two vision
// settings, the Ambient Light and the Player Vision toggle. Asking "did this
// patch touch a field the solve reads?" would mean this module tracking every
// key of every type, and going quietly wrong the day one is added. Asking "is
// this a kind of Object the party can see by?" over-captures instead: renaming a
// Token takes a snapshot that diffs to nothing. That is the right way round to
// be wrong — a false yes costs one mask copy, a false no leaves Explored that
// Undo cannot reach.
//
// **Player Vision off ⇒ nothing here runs.** Nothing is stamped, so there is
// nothing to retract; the caller skips the snapshot entirely and those edits stay
// plain message-replay entries with no mask overhead (ADR-0021).

import { locate } from './object-undo.js';

// The Object types the vision solve reads. Everything else on the map — an
// Overlay, a Text, a Drawing, a Measurement, an Effect region — is paint: it
// neither sees, lights, nor blocks, so editing it can't explore anything.
export const VISION_OBJECT_TYPES = ['token', 'light', 'wall', 'door'];

const VISION_TYPES = new Set(VISION_OBJECT_TYPES);

// The Scene's own settings that move what the party can see: the Ambient Light
// (at or over the threshold the whole Scene is lit for vision) and the Player
// Vision toggle itself (turning it on stamps everything currently in sight).
// The Grid is deliberately not here — ADR-0021's list of vision-affecting edits
// doesn't carry it, and it is the Scene's measure, not its lighting.
const SCENE_VISION = new Set(['scene/set-lighting', 'scene/set-player-vision']);

// Does this Object take part in the vision solve? A Group is asked of its
// members: ADR-0011 dissolves a Group before anything paints or solves, so a
// Group holding one Wall blocks exactly as that Wall does, and grouping or
// hiding it moves what the party sees.
export function isVisionObject(object) {
  if (!object || typeof object !== 'object') return false;
  if (VISION_TYPES.has(object.type)) return true;
  const children = Array.isArray(object.children) ? object.children : [];
  return children.some(isVisionObject);
}

// Do any of these ids name something the party can see by? The shape the
// gesture-committed entries use, where there is no message to read — a move drag
// knows the ids it moved, not the command that moved them. The lookup is
// object-undo.js's, so an id is resolved through Groups here exactly as it is
// when the same edit's inverse is derived (ADR-0011: a member is edited by its
// own id).
export function touchesVision(objects, ids) {
  const list = Array.isArray(objects) ? objects : [];
  return (Array.isArray(ids) ? ids : []).some((id) => isVisionObject(locate(list, id)?.object));
}

// Would this message change what the party can see? True for the two Scene
// settings, and for any Object command aimed at a Token, a Light, a Wall or a
// Door — whether it names them by id (update, remove, reorder, the state axes,
// group, move) or carries the descriptor itself (add, paste, restore, where the
// Object may not be in the stack yet, or may no longer be).
export function isVisionAffecting(message, objects) {
  const type = message?.type;
  if (typeof type !== 'string') return false;
  if (SCENE_VISION.has(type)) return true;
  if (!type.startsWith('object/')) return false;
  if (isVisionObject(message.object)) return true;
  const ids = Array.isArray(message.objectIds) ? message.objectIds : message.objectId ? [message.objectId] : [];
  return touchesVision(objects, ids);
}

// Does this edit need a Fog snapshot on its undo entry? Both halves of the
// question in one place: it has to change what the party can see, *and* Player
// Vision has to be on once it lands — off, nothing is stamped, so there is
// nothing to retract and the entry stays a plain message replay (ADR-0021).
//
// `playerVision` is the Scene's current setting, and the toggle is the one edit
// that can't be judged by it: every entry is recorded on the outbound path, so
// when the toggle turns Player Vision *on* the Scene still reads off — and
// skipping the snapshot on that reading would skip it for the edit that reveals
// the most, a whole Scene's worth of sight at once. Read from its own message
// instead.
export function needsVisionSnapshot(message, objects, playerVision) {
  if (!isVisionAffecting(message, objects)) return false;
  if (message.type === 'scene/set-player-vision') return message.playerVision === true;
  return playerVision === true;
}

// Hang a Fog snapshot off an entry that changes what the party can see. The
// entry keeps doing exactly what it did — replaying its messages — and each
// direction now also writes the mask back the way that direction leaves it, so
// one Cmd-Z returns the Token and re-hides its trail as a single step.
//
// `snapshot` is a mutable box rather than a value because the Explored an edit
// stamps is not known when the entry is recorded: the edit has to reach the
// server and come back before the vision pass re-runs and the trail lands in the
// mask. The caller seals the box later; until it does — and for ever, if the
// edit turned out to explore nothing — the entry is its own plain self and the
// mask is left alone.
//
// The message goes first in both directions. It is the edit; the mask is its
// consequence, and restoring the mask before the Object had moved would hand the
// settling vision pass a Scene that still justifies the reveal it just took back.
export function withMaskRestore(entry, snapshot, restore) {
  const side = (direction) => () => {
    entry[direction]();
    if (snapshot.diff) restore(snapshot.diff, direction);
  };
  return { label: entry.label, undo: side('undo'), redo: side('redo') };
}
