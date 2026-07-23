// Viewer display resolution (issue #72) — the pure decisions the native Viewer
// makes about monitors, kept free of any `electron` import so they are unit-
// tested directly. The caller feeds in the array from `screen.getAllDisplays()`
// and the remembered choice from the settings store; everything here is a pure
// function of those.
//
// Why an identity rather than the raw display.id: Electron's display.id is stable
// only within a session — it can change across a reboot or a replug. So a
// remembered choice carries id + bounds + label, and resolution matches on id
// first (the common, same-session reopen) then falls back to bounds (+ label when
// present) so the same physical monitor is still recognised after its id shifted.

// Two-or-more displays means the DM is asked to choose (ADR-0016); one display
// just opens. An empty list can't be prompted for.
export function needsPicker(displays) {
  return (displays?.length ?? 0) >= 2;
}

// The identity to persist for a chosen display: enough to re-find the same
// physical monitor next time even if its session id has changed.
export function rememberedIdentity(display) {
  return {
    id: display.id,
    label: display.label ?? '',
    bounds: { ...display.bounds },
  };
}

function sameBounds(a, b) {
  return (
    a && b &&
    a.x === b.x && a.y === b.y &&
    a.width === b.width && a.height === b.height
  );
}

// Whether a requested window.open URL is the Viewer page — matched on the path
// (…/viewer.html) so it holds regardless of the loopback port baked into the URL.
// The interception (#72) uses this to decide when to open the native Viewer.
export function isViewerUrl(url) {
  try {
    return new URL(url).pathname.endsWith('/viewer.html');
  } catch {
    return false;
  }
}

// The plain shape the picker renderer reads for a display — an Electron Display
// isn't wholesale structured-clone-safe, and the renderer needs only these
// fields. `internal` marks the built-in/primary panel.
export function displayForRenderer(display, index) {
  const b = display.bounds;
  return {
    index,
    label: display.label || `Display ${index + 1}`,
    width: b.width,
    height: b.height,
    x: b.x,
    y: b.y,
    primary: display.internal === true,
  };
}

// The display a remembered identity resolves to in the current display set, or
// null when that monitor is no longer present. id match first (same session),
// then bounds — narrowed by label when the remembered label is non-blank, so two
// identically-placed monitors don't get confused, but bounds alone still work
// when the label is unknown.
export function resolveRemembered(displays, remembered) {
  if (!remembered) return null;

  const byId = displays.find((d) => d.id === remembered.id);
  if (byId) return byId;

  const byBounds = displays.filter((d) => sameBounds(d.bounds, remembered.bounds));
  if (byBounds.length === 0) return null;
  if (remembered.label) {
    const labelled = byBounds.find((d) => (d.label ?? '') === remembered.label);
    if (labelled) return labelled;
  }
  return byBounds[0];
}

// The index the picker pre-selects: the remembered display if it's still here,
// else the first display (a sensible default for a first-ever open).
export function preselectIndex(displays, remembered) {
  const resolved = resolveRemembered(displays, remembered);
  if (!resolved) return 0;
  const idx = displays.indexOf(resolved);
  return idx >= 0 ? idx : 0;
}

// The plan for opening the Viewer, given the current displays and the persisted
// last-used identity — the single-vs-picker branch decided in one pure place so
// it can be unit-tested without any window. `single` opens a normal resizable
// window; `picker` shows the chooser pre-selecting `preselect`, carrying only a
// remembered choice that still resolves to a present display (a stale one is
// dropped so the picker doesn't pre-select nothing).
export function viewerOpenPlan(displays, remembered) {
  if (!needsPicker(displays)) return { mode: 'single' };
  const resolved = resolveRemembered(displays, remembered);
  return {
    mode: 'picker',
    preselect: preselectIndex(displays, remembered),
    remembered: resolved ? remembered : null,
  };
}
