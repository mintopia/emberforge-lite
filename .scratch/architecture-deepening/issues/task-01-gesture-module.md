# task-01 — Extract a deep `gesture` module for the stage pointer gestures

**Type:** task (implementation)
**Status:** CLOSED — won't do (2026-07-20). The architecture-deepening set was shelved
before implementation. The spec below is preserved verbatim as a ready-made starting point
if the `gesture` extraction is ever revived.
**Origin:** grilled from `01-gesture-module.md`; decision in `map.md` (2026-07-20).

## Why

`app.js` (1547 lines) has zero tests, and its hottest logic is the pointer-gesture
lifecycle re-cut by hand every recent ticket (fog → measure → ping). Primary win is
**testability**: a headless test over the lifecycle state machine. Closing the leaky
`renderStage()` seam and de-duplicating the rAF-send boilerplate come along for free.

## What to build

A new `public/gesture.js` module exposing an **imperative** entry point:

```
beginGesture(e, ctx, {
  onMove,     // (ctx, { point, delta }) => void   — every pointermove; tool paints in place
  onFrame,    // (ctx) => void                      — coalesced ≤1/frame + flushed once on up; tool sends
  onCommit,   // (ctx) => void                      — once on pointerup after final flush; tool persists/renders
  onCancel,   // (ctx) => void                      — Escape; tool tears down without committing
  coalesce,   // 'raf' | 'none'
})
```

- Each tool keeps **its own `pointerdown` + hit-test** (including overlay's
  select-first-rebuild) and calls `beginGesture` from the down event with a `ctx`
  carrying `{ rect, scene:{w,h}, handle?, start… }`.
- The module owns: pointer capture, `pointermove`/`pointerup` wiring + teardown, the
  screen→Scene-Space transform, **send-coalescing** (`onFrame` ≤1/frame with a
  guaranteed final flush on up), and Escape-cancel.
- Export the transform as a pure helper, e.g. `toScenePoint(rect, scene, clientX, clientY)`
  — the inlined `scenePoint` today. **Ping imports this but not `beginGesture`.**
- A single module-level `activeGesture` ref backs `export function gestureActive()`.

### Migrate the call sites

- **Camera** (`camDrag`), **Overlay** (`ovDrag`): `coalesce:'raf'`; `onFrame` sends the
  rect/camera; `onCommit` → `render()`. Delta from `ctx.start` via `point − startPoint`.
- **Fog** (`fogDrag`): `coalesce:'raf'`; `onMove` stamps + self-throttles its *repaint*
  (stays in the tool); `onFrame` flushes stamps; `onCommit` → `persistFog` + `render()`.
- **Measure** (`measureDrag`): `coalesce:'none'`; `onMove` previews; `onCommit` commits if
  size > 0; `onCancel` (Escape) drops the preview.
- **Ping**: unchanged plain click; swap its inline `scenePoint` for `toScenePoint`.
- `renderStage()` line 269: replace `if (camDrag || ovDrag || fogDrag || measureDrag)`
  with `if (gestureActive())`. Delete the four `*SendScheduled` flags and per-tool
  schedulers absorbed by the module.

### Do NOT

- Do not move painting or `render()`/persistence into the module.
- Do not pull Ping's commit-on-down into the machine.
- Do not put the transform in `camera.js` (it is Camera-independent).
- Do not add "gesture" to `CONTEXT.md`.

## Tests (the point of the ticket)

New `test/gesture.test.js` — pure, headless, injected clock/rAF + synthetic pointer
events, stubbed callbacks:

- `pointerdown→move→move→up`: `onMove` fires per event; with `coalesce:'raf'`, `onFrame`
  fires ≤1×/frame; the tail flushes **exactly once** on up; capture released.
- `coalesce:'none'`: no `onFrame`; `onCommit` once on up.
- Escape mid-gesture → `onCancel`, no `onCommit`, listeners removed.
- `gestureActive()` true between down and up, false otherwise (and false throughout a
  Ping click, since Ping never begins a gesture).
- `toScenePoint` maps rect+client coords to Scene Space; delta = point − startPoint.

## Definition of done

- `public/gesture.js` + `test/gesture.test.js` (first test behind `app.js`'s logic).
- All five call sites migrated; `renderStage` uses `gestureActive()`; dead schedulers gone.
- Existing suites green; manual smoke of all five gestures on the stage.
