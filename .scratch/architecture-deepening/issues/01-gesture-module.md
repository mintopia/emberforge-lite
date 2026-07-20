# 01 — Grill: one deep `gesture` module for the five stage gestures

**Type:** grilling
**Status:** CLOSED — won't do (2026-07-20). Grilled to a PROCEED decision, then shelved when
the whole architecture-deepening set was closed. Task ticket `task-01-gesture-module.md` closed.
**Strength:** Strong (top recommendation) — decision not acted on.

> **Grilled decision (recorded in `map.md`, not implemented).** Primary win = testability;
> imperative `beginGesture`; transform inside `gesture` (Camera-independent — not `camera.js`);
> `gestureActive()` predicate; Ping stays a plain click; module owns lifecycle + transform +
> send-coalescing + cancel, tools own paint + send-body + persist/render.

**Files:** `public/app.js` — the camera / overlay / fog / measure / ping pointer handlers.

## The candidate

Five `stageEl.addEventListener('pointerdown')` handlers repeat the same shape: guard
by `activeTool` + hit-test, build a `*Drag` object (`sceneId`, `scene`, `rect`,
`canvas`, `startX/Y`, `handle`), register window `pointermove`/`pointerup`, convert
screen pixels → Scene Space (`dx = ((clientX - startX)/canvas.width) * scene.w`,
inlined 7×), rAF-coalesce a send (4 `*SendScheduled` flags), paint in place while the
gesture runs, then flush-on-up and `render()`. The interface each exposes is nearly as
wide as its implementation — shallow.

The seam leaks: `renderStage()` opens with
`if (camDrag || ovDrag || fogDrag || measureDrag) return;` — it reaches into every
gesture's private state to know when to stand down.

Deepen into one `gesture` module owning the pointer lifecycle, pointer capture, the
screen ⇄ Scene-Space transform, and rAF coalescing; each tool supplies only the core
call it wants driven (`onPan`/`onResize`/`onStroke`/`onPoint`).

## Grilling decision tree

- **Interface shape.** One `beginGesture(e, opts)` that returns a handle, or a
  declarative `gesture({ hitTest, onMove, onCommit })` registered once per tool? What
  is the smallest interface that still covers pan, resize (with `handle`), continuous
  stroke (fog), draw-drag (measure), and single-click (ping — no drag)?
- **The transform's home.** Screen→Scene-Space is the inverse of `camera.js`'s
  `projectToViewer`. Does it belong in `camera.js`, a new `scene-space.js`, or inside
  `gesture`? (It needs only `{canvas rect, scene w/h}`.)
- **Render suppression.** Replace the four-global peek with what — a single
  `gestureActive()` predicate the module owns, or a render lock the module takes/releases?
- **Ping is the odd one.** No drag, no in-place paint, no rAF send. Does it belong in
  the same module or stay a plain click handler? Forcing it in may widen the interface.
- **In-place paint stays per-tool** (each repaints a different element). Confirm the
  module owns lifecycle + transform + coalescing only, not rendering.
- **What tests survive / become possible.** `app.js` has zero tests today. A pure
  `gesture` with an injected clock/rAF and fake pointer events is testable headless —
  is that the win we're buying, and is it worth the indirection?
- **YAGNI check.** Five call sites exist now. Is the module justified today, or do we
  wait for a sixth gesture?

## Definition of done for this grilling

A decision recorded in `map.md`: proceed (with the chosen interface) or decline (with a
load-bearing reason → offer an ADR). If proceed, spin out a task ticket.
