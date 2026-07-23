// The display-sleep guard (issue #72): keep the screen awake while a Viewer is
// open so a shared map never dims mid-session, and let normal sleep resume the
// moment it closes. Thin bookkeeping around Electron's powerSaveBlocker — start
// once, stop once, and never stop a blocker that isn't running — extracted over
// an injected blocker so the rules are unit-tested without the real module.
//
// The Viewer can close by many paths (the DM closes it, the app quits, it is
// moved and recreated on another display), so `stop` must be safe to call
// unconditionally and `start` must not stack a second blocker if the state got
// out of step.

export function createDisplaySleepGuard(powerSaveBlocker) {
  let blockerId = null;

  function isActive() {
    // A stale id (the blocker stopped underneath us) reads as inactive.
    return blockerId != null && powerSaveBlocker.isStarted(blockerId);
  }

  function start() {
    if (isActive()) return; // already holding the screen awake
    blockerId = powerSaveBlocker.start('prevent-display-sleep');
  }

  function stop() {
    if (blockerId == null) return;
    if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }

  return { start, stop, isActive };
}
