// What puts a Scene *document setting* back (issue #105, ADR-0021). The sibling
// of object-undo.js, and pure in the same way: no DOM, no network, no clock —
// given the Scene as it stood before an edit and the message about to be sent,
// this derives the messages Undo and Redo replay. app.js wraps them into the
// opaque commands the stack in undo.js stores.
//
// Three settings belong to the Scene rather than to anything on it: the Grid,
// the Ambient Light (ADR-0009), and the Player Vision toggle (ADR-0013). The
// Camera and the background swap are deliberately not here — they are navigation
// and structural setup, and ADR-0021 keeps both off the rail.
//
// The one thing that differs from an Object edit: a setting inverts **whole**.
// An Object's fields are independent, so its inverse names only the keys the
// patch named; a Grid's are not — `normalizeGrid` folds the offsets into
// [0, cell), so a patch naming only `cell` silently moves them too, and an
// inverse that named only `cell` back would leave them where the patch dropped
// them. Carrying the entire normalized value on both sides fixes that, and buys
// an exactness coalescing needs anyway: a slider drag folds a hundred frames
// into the first `undo` and the newest `redo`, and both being absolute is what
// stops that step drifting from the states it claims to sit between.

import { normalizeGrid } from './grid.js';
import { normalizeLighting } from './light.js';

// The messages this core owns. Callers check it before reaching for the Scene,
// so the outbound path doesn't pay for a lookup on every Camera pan.
const SETTINGS = new Set(['scene/set-grid', 'scene/set-lighting', 'scene/set-player-vision']);

export function isSceneSetting(message) {
  return SETTINGS.has(message?.type);
}

// The action name the Edit menu appends ("Undo Align Grid"), keyed off what the
// patch actually touched — the Grid idiom of object-undo.js's PATCH_VERBS, so
// the menu names the edit the DM just made rather than a generic "Change".
const GRID_VERBS = [
  [['cell'], 'Resize'],
  [['offsetX', 'offsetY'], 'Align'],
  [['type', 'orientation'], 'Reshape'],
  [['feetPerCell', 'unit'], 'Rescale'],
  [['color', 'lineWidth', 'opacity'], 'Restyle'],
];

function gridVerb(patch, next) {
  const keys = Object.keys(patch);
  // The status-bar visibility toggle arrives on its own and reads as an action,
  // not a property — "Undo Hide Grid" rather than "Undo Restyle Grid".
  if (keys.length === 1 && keys[0] === 'showOnViewer') return next.showOnViewer ? 'Show' : 'Hide';
  for (const [names, verb] of GRID_VERBS) {
    if (keys.some((k) => names.includes(k))) return verb;
  }
  return 'Change';
}

// Derive the pair of message lists for a Scene-setting edit, plus the menu
// label. Returns null when there is nothing to record — a message this core
// doesn't own, a missing Scene, or a patch the reducer would refuse because it
// changes nothing (each case below mirrors that reducer's own guard, so the
// stack never gains a step the server didn't take).
export function sceneSettingInverse({ message, scene }) {
  const sceneId = message?.id;
  const type = message?.type;
  if (!sceneId || !scene || !SETTINGS.has(type)) return null;

  if (type === 'scene/set-grid') {
    const patch = message.grid;
    if (!patch || typeof patch !== 'object') return null;
    const was = normalizeGrid(scene.grid);
    const next = normalizeGrid({ ...was, ...patch });
    if (JSON.stringify(next) === JSON.stringify(was)) return null;
    const verb = gridVerb(patch, next);
    return {
      verb,
      label: `${verb} Grid`,
      undo: [{ type, id: sceneId, grid: was }],
      redo: [{ type, id: sceneId, grid: next }],
    };
  }

  if (type === 'scene/set-lighting') {
    const patch = message.lighting;
    if (!patch || typeof patch !== 'object') return null;
    const was = normalizeLighting(scene.lighting);
    const next = normalizeLighting({ ...was, ...patch });
    if (next.level === was.level && next.color === was.color) return null;
    // The two controls under "Ambient Light" are named separately, so the menu
    // names the one the DM reached for: a pick from the swatch row moves the
    // colour alone, everything else is the Light Level slider.
    const recolour = next.level === was.level;
    return {
      verb: recolour ? 'Recolour' : 'Adjust',
      label: recolour ? 'Recolour Ambient Light' : 'Adjust Light Level',
      undo: [{ type, id: sceneId, lighting: was }],
      redo: [{ type, id: sceneId, lighting: next }],
    };
  }

  if (type === 'scene/set-player-vision') {
    // A plain boolean, so both sides are absolute already.
    if (typeof message.playerVision !== 'boolean') return null;
    const was = scene.playerVision === true;
    if (was === message.playerVision) return null;
    const verb = message.playerVision ? 'Enable' : 'Disable';
    return {
      verb,
      label: `${verb} Player Vision`,
      undo: [{ type, id: sceneId, playerVision: was }],
      redo: [{ type, id: sceneId, playerVision: message.playerVision }],
    };
  }

  return null; // not a Scene setting this rail records
}

// Which sends belong to one continuous adjustment — the Light Level slider, the
// Grid offset drag, the colour popover's own sliders — so that a gesture folds
// into a single Cmd-Z instead of one step per frame. Two sends share a key when
// they patch the same fields of the same setting; key order inside the patch is
// irrelevant, so a frame that happens to serialize `{offsetY, offsetX}` doesn't
// split the drag in two. Null for anything discrete: the Player Vision toggle is
// one press and one step, and never merges into a stream.
export function sceneCoalesceKey(message) {
  const type = message?.type;
  const patch = type === 'scene/set-grid' ? message.grid : type === 'scene/set-lighting' ? message.lighting : null;
  if (!patch || typeof patch !== 'object') return null;
  return `${type}:${Object.keys(patch).sort().join(',')}`;
}
