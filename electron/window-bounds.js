// DM window bounds memory (issue #73) — the pure decisions about restoring a
// saved window rectangle onto the displays available now. Kept free of any
// `electron` import so they are unit-tested directly: the caller feeds in the
// saved bounds (from the settings store) and the current displays (from
// `screen.getAllDisplays()`), and everything here is a pure function of those.
//
// Why clamp at all: a rect saved on a monitor that is now unplugged, or shifted
// off the desktop by a resolution change, would open the window off-screen where
// the user can't reach it. So a restored rect must overlap some available
// display; when it can't, we fall back to a sensible centred default.

// The default window size, matching createDmWindow's original literals — the
// size a fresh install (no saved bounds) opens at, and the fallback when a saved
// rect can't be placed on any current display.
export const DEFAULT_WIDTH = 1280;
export const DEFAULT_HEIGHT = 800;

// The Viewer's default window size (#72's createViewerWindow, single-display
// path) — named to match the DM window's pair above rather than bare literals,
// so both windows' defaults live in one place. The Viewer has no bounds-memory
// of its own (it goes fullscreen on the multi-display path instead), so this is
// just the fixed size a fresh windowed Viewer opens at.
export const VIEWER_DEFAULT_WIDTH = 1280;
export const VIEWER_DEFAULT_HEIGHT = 720;

// The saved-bounds shape we accept: finite x/y/width/height with positive size.
// Anything else (a hand-edited settings.json, a partial write) is treated as
// "nothing saved" so the app opens at the default rather than crashing.
function validRect(rect) {
  return (
    rect &&
    typeof rect === 'object' &&
    [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

// Whether rectangle `r` overlaps the work area of any display — i.e. at least
// one pixel of the window would land somewhere the user can see and grab it.
// Uses each display's `workArea` (the usable region minus taskbar/dock) so a
// window pinned under the taskbar still counts as reachable via its title bar.
function intersectsAnyDisplay(r, displays) {
  return (displays ?? []).some((d) => {
    const a = d.workArea ?? d.bounds;
    if (!a) return false;
    return (
      r.x < a.x + a.width &&
      r.x + r.width > a.x &&
      r.y < a.y + a.height &&
      r.y + r.height > a.y
    );
  });
}

// The default rect: DEFAULT_WIDTH×DEFAULT_HEIGHT centred on the primary display's
// work area (or origin when we have no display info to centre against).
function defaultRect(displays) {
  const primary = (displays ?? []).find((d) => d.internal) ?? (displays ?? [])[0] ?? null;
  const area = primary ? (primary.workArea ?? primary.bounds) : null;
  if (!area) return { x: 0, y: 0, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  return {
    x: Math.round(area.x + (area.width - DEFAULT_WIDTH) / 2),
    y: Math.round(area.y + (area.height - DEFAULT_HEIGHT) / 2),
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
  };
}

// Resolve the rect the DM window should open at, given the saved bounds and the
// displays present now. A valid saved rect that still overlaps some display is
// honoured verbatim (the common same-setup relaunch); a missing, malformed, or
// fully-off-screen rect falls back to the centred default. The maximized flag is
// carried through untouched so the caller can `maximize()` on top of the rect
// (the pre-maximize bounds is what a later un-maximize restores to).
export function restoreBounds(saved, displays) {
  const maximized = saved?.isMaximized === true;
  if (validRect(saved) && intersectsAnyDisplay(saved, displays)) {
    return { x: saved.x, y: saved.y, width: saved.width, height: saved.height, isMaximized: maximized };
  }
  return { ...defaultRect(displays), isMaximized: maximized };
}
