// Pure Undo History core (issue #103, ADR-0021). No DOM, no network, no server
// state — the stack itself, the hotkey decision, the text-field guard, and the
// staleness guard that says "somebody else edited this Scene under me".
//
// The Undo History is DM-View-local (the ADR-0012 family) and lives only in
// memory: per Scene, so it survives switching Scenes and back, and dies with the
// window. Undo/Redo apply by re-sending ordinary messages, so the server reducer
// stays pure and history-free and the change reaches the Viewer for free.
//
// An entry is a pair of **commands** — `{ label, undo, redo }` — and the stack
// treats undo/redo as opaque: it stores them and hands them back, it never calls
// them. app.js decides what a command is — a closure that re-sends a message, or
// (issue #106) one that restores the cells a Fog stroke painted and PUTs the mask.
// Keeping them opaque is what lets those two kinds share one interleaved
// timeline. `label` is the action name the Edit menu appends ("Move Token" →
// "Undo Move Token").

// The per-Scene cap, shared by every kind of entry — a Fog stroke included, since
// #106 folded the standalone Fog stack in. Deep enough to walk back a whole prep
// sequence, bounded so a long session can't grow without limit.
export const UNDO_MAX = 50;

// How long after one of our own sends an echo still counts as ours. A message
// takes a round trip through the loopback server before it comes back as state,
// so the window covers the settling of our own change — a little longer than
// app.js's optimistic-echo TTL, because guessing "ours" is the safe way to be
// wrong here (a missed foreign edit for a second and a half, rather than a
// stack thrown away because our own echo was late).
export const LOCAL_EDIT_QUIET_MS = 1500;

// Which messages edit the Scene document — ADR-0021's "In" list, plus a
// background swap, which changes it while being deliberately out of scope. Two
// callers need the same answer: a new edit clears the redo stack, and a change we
// sent ourselves must not read as another window's.
//
// `fog/stroke` counts, even though it is not the message a Fog step replays: a
// stroke streams these while it paints and only records its step on release
// (issue #106), so this is what abandons a held redo branch the moment the brush
// touches the map rather than a beat later.
//
// Deliberately NOT here: the Camera (`scene/set-camera`, `set-camera-lock`) is
// navigation, `scene/set-tiles` is a derived cache, and every library-structural
// action (create / delete / rename / reorder / present / import) sits outside the
// Scene document.
export function isSceneEdit(message) {
  const type = message?.type;
  if (typeof type !== 'string') return false;
  if (type.startsWith('object/')) return true;
  return (
    type === 'scene/set-grid' ||
    type === 'scene/set-lighting' ||
    type === 'scene/set-player-vision' ||
    type === 'scene/set-background' ||
    type === 'fog/stroke'
  );
}

// A per-Scene undo/redo stack. `done` is what Undo walks back (newest last);
// `undone` is what Redo walks forward (newest last).
export function createUndoHistory({ max = UNDO_MAX } = {}) {
  const scenes = new Map();

  const slot = (sceneId) => (sceneId ? scenes.get(sceneId) : null);

  function ensure(sceneId) {
    let s = scenes.get(sceneId);
    if (!s) {
      s = { done: [], undone: [] };
      scenes.set(sceneId, s);
    }
    return s;
  }

  return {
    // Record a completed edit. One continuous gesture is one entry — the caller
    // coalesces (capture at pointerdown, push at pointerup), not the stack. A new
    // edit abandons the branch Redo was holding, the standard rule.
    push(sceneId, entry) {
      if (!sceneId || !entry) return;
      const s = ensure(sceneId);
      s.done.push(entry);
      s.undone.length = 0;
      if (s.done.length > max) s.done.splice(0, s.done.length - max);
    },

    // Hand back the newest entry and move it to the redo side, or null when
    // there's nothing to walk back. The caller applies `entry.undo`.
    undo(sceneId) {
      const s = slot(sceneId);
      if (!s?.done.length) return null;
      const entry = s.done.pop();
      s.undone.push(entry);
      return entry;
    },

    // The mirror: hand back the last-undone entry and move it back to the done
    // side. The caller applies `entry.redo`.
    redo(sceneId) {
      const s = slot(sceneId);
      if (!s?.undone.length) return null;
      const entry = s.undone.pop();
      s.done.push(entry);
      return entry;
    },

    // What the Edit menu renders: availability plus the action name at the top of
    // each side. Labels are null when that side is empty, so the menu can fall
    // back to a bare "Undo" / "Redo".
    state(sceneId) {
      const s = slot(sceneId);
      const done = s?.done ?? [];
      const undone = s?.undone ?? [];
      return {
        canUndo: done.length > 0,
        canRedo: undone.length > 0,
        undoLabel: done.length ? (done[done.length - 1].label ?? null) : null,
        redoLabel: undone.length ? (undone[undone.length - 1].label ?? null) : null,
      };
    },

    // Whether this Scene has anything on either side. Callers use it to skip work
    // there is no Undo History to protect (the staleness check, the menu push).
    hasHistory(sceneId) {
      const s = slot(sceneId);
      return !!s && (s.done.length > 0 || s.undone.length > 0);
    },

    // Abandon the branch Redo was holding, without recording anything. A new edit
    // clears the redo stack even before its own step is recorded — a Fog stroke
    // records on release, mid-stroke there is nothing to push yet — because
    // redoing over the top of it would replay a step that no longer makes sense.
    clearRedo(sceneId) {
      const s = slot(sceneId);
      if (s) s.undone.length = 0;
    },

    // Drop one Scene's Undo History — it was deleted, reimported, or changed under us.
    clear(sceneId) {
      if (sceneId) scenes.delete(sceneId);
    },

    // Drop everything (a Campaign import, a Close back to Landing).
    clearAll() {
      scenes.clear();
    },

    // Forget the Undo History of every Scene that no longer exists, the same
    // prune-against-live-ids shape the per-Scene view state uses (ADR-0012 §4).
    prune(liveSceneIds) {
      const live = new Set(liveSceneIds ?? []);
      for (const id of [...scenes.keys()]) {
        if (!live.has(id)) scenes.delete(id);
      }
    },
  };
}

// Which Undo action a keydown asks for, or null when it isn't one of ours.
// Cmd-Z / Cmd-Shift-Z (macOS) and Ctrl-Z / Ctrl-Shift-Z / Ctrl-Y (Windows and
// Linux) — accepted on every platform, because the modifier the DM reaches for
// is the one their muscle memory has, not the one their OS prefers. Alt is
// somebody else's shortcut, so it never matches.
export function undoHotkey(e) {
  if (!e || !(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = String(e.key ?? '').toLowerCase();
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !e.shiftKey) return 'redo';
  return null;
}

// Whether a keydown landed in something that types. Cmd-Z there is *text* undo
// — a rename box, a Text object's editor — and the Scene stack must keep its
// hands off it. Duck-typed on `matches` / `isContentEditable` so it needs no DOM.
export function isTextEntry(t) {
  if (!t) return false;
  return !!t.matches?.('input, textarea, select') || t.isContentEditable === true;
}

// A fingerprint of the slice of a Scene the Undo History covers: the Objects, the
// Grid, the Lighting and Player Vision. The Camera, the background image, the
// Scene name and the Fog descriptor sit outside Undo's scope (ADR-0021), so a pan
// or a background swap must not read as an edit. Null for a missing Scene.
export function sceneEditSignature(scene) {
  if (!scene) return null;
  return JSON.stringify([scene.objects ?? [], scene.grid ?? null, scene.lighting ?? null, !!scene.playerVision]);
}

// The staleness guard: the client stack is only valid while this window is the
// sole author of the edited Scene (ADR-0021), so a change we didn't make
// invalidates it. There is no author id on the wire — the server broadcasts one
// state to everyone — so "did we do this?" is answered by recency: an echo within
// `quietMs` of one of our own sends is ours, adopted as the new baseline rather
// than judged against the old one.
//
// `observe` takes a *thunk*, not a signature, and a `busy` flag, so the one case
// that really does stream echoes at frame rate — our own pointer gesture — never
// pays to build a signature at all. The gesture's own settling echoes, which
// arrive once the pointer is up, re-baseline it. Time is injected so the whole
// thing is testable without a clock.
//
// Everything is per Scene, because the Undo History is: a Scene the DM edited, left,
// and came back to must be judged against the baseline it had when they left, so
// a foreign edit that landed while they were away is caught on their return.
export function createStalenessGuard({ quietMs = LOCAL_EDIT_QUIET_MS } = {}) {
  const scenes = new Map(); // sceneId → { signature, adoptNext, lastLocalAt }

  function ensure(sceneId) {
    let s = scenes.get(sceneId);
    if (!s) {
      s = { signature: null, adoptNext: false, lastLocalAt: -Infinity };
      scenes.set(sceneId, s);
    }
    return s;
  }

  return {
    // Note that we just sent a message that edits this Scene.
    localEdit(sceneId, now) {
      if (sceneId) ensure(sceneId).lastLocalAt = now;
    },

    // Returns true exactly once per foreign change: the signature moved and no
    // send of ours is behind it. `busy` says a gesture of ours is still painting,
    // so there is nothing to judge yet and nothing worth measuring.
    observe(sceneId, signatureOf, now, busy = false) {
      if (!sceneId) return false;
      const s = ensure(sceneId);
      if (busy) {
        s.adoptNext = true;
        return false;
      }
      const signature = signatureOf();
      if (s.signature === null || s.adoptNext || now - s.lastLocalAt <= quietMs) {
        s.signature = signature;
        s.adoptNext = false;
        return false;
      }
      if (signature === s.signature) return false;
      s.signature = signature;
      return true;
    },

    // Forget a Scene, so the next look at it starts from a fresh baseline. Used
    // when its Undo History goes anyway (it was cleared, deleted, or reimported).
    forget(sceneId) {
      scenes.delete(sceneId);
    },

    // Drop the baselines of Scenes that no longer exist — the same
    // prune-against-live-ids shape the Undo History itself uses.
    prune(liveSceneIds) {
      const live = new Set(liveSceneIds ?? []);
      for (const id of [...scenes.keys()]) {
        if (!live.has(id)) scenes.delete(id);
      }
    },
  };
}
