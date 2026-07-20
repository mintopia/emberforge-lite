# Architecture deepening — EmberForge Lite

An architecture review (2026-07-20, `/improve-codebase-architecture`) surfaced four
deepening opportunities. The pure cores (`camera`, `grid`, `overlays`, `fog`,
`measure`, `ping`, plus `store`/`server`) are deep and each has a test; all the
friction has pooled in the two untested files that wire those cores to the DOM,
the pointer, and the relay — `public/app.js` (1547 lines) and the inline script in
`public/viewer.html`. Every recent ticket (fog → measure → ping) re-cut the same
shallow seams by hand.

Each ticket below is a **grilling** ticket: a candidate deepening to stress-test
with `/grilling` before any code — constraints, the shape of the deepened module,
what sits behind the seam, and which tests survive. Grill, then (if it survives)
spin out a task ticket for the implementation.

## Tickets

- `01-gesture-module` — one deep `gesture` module for the five stage pointer gestures. **Strong.** (Top recommendation.)
- `02-scene-layers` — one `sceneLayers` module, DM + Viewer as thin adapters. **Strong.**
- `03-ephemeral-channel` — name the ephemeral relay channel (fog/measure/ping). **Worth exploring.**
- `04-upload-handlers` — collapse the three server upload handlers. **Worth exploring.**

## Notes

- Vocabulary: architecture terms from `/codebase-design` (module, interface, depth,
  seam, adapter, leverage, locality); domain terms from `CONTEXT.md`.
- ADRs in `docs/adr/` are decisions not to re-litigate. None of the four candidates
  contradicts an existing ADR; 02 and 03 name concepts `CONTEXT.md`/`DESIGN.md`
  already lean on but have no module for.
- Report: `/tmp/architecture-review-20260720-201511.html`.

## Decisions so far

### 01-gesture-module → PROCEED when grilled, then **SHELVED — won't do** (2026-07-20)

> Superseded by the decision to close the whole set. The proceed rationale below is kept
> as the record for any future revisit; no implementation will be done now.

- **Primary win = testability (B).** `app.js` has zero tests; the durable payoff is a
  headless test over the pointer *lifecycle*. This resolves YAGNI on its own: the test
  is worth having at five gestures with no sixth coming, because it guards the shape,
  not the count. (DRY and closing the `renderStage` seam are free consequences, not the
  justification.)
- **Tested unit = the full lifecycle state machine (Y),** not just the transform. Fed
  synthetic `pointerdown→move→up` + injected clock/rAF, driving stubbed tool callbacks.
- **Interface = imperative `beginGesture(e, ctx, handlers)`.** Each tool keeps its own
  pointerdown + hit-test (incl. overlay's select-first-rebuild) and hands off from the
  down event. Rejected declarative registration: it would centralise hit-test precedence
  that isn't broken and force Ping/overlay special-cases into the machine.
- **Transform lives inside `gesture`,** exported as a pure helper. Corrected the ticket's
  premise: screen→Scene-Space is **not** the inverse of `projectToViewer` — that is
  Camera-dependent, this is Camera-independent (the DM canvas shows the whole Scene). So
  `camera.js` is the wrong home. Promote to `scene-space.js` only on a *second*,
  non-gesture consumer.
- **Render suppression = a read-only `gestureActive()` predicate,** not a render lock.
  `renderStage()` asks the module instead of peeking four globals. Ping is excluded for
  free (it never begins a gesture), matching today's behaviour. Rejected the lock: it
  would pull divergent render/persist policy into the module.
- **Ping stays a plain click handler,** outside the state machine, sharing only the
  exported transform. It uses none of the lifecycle; spec guarantees no drag will come.
  Measure, by contrast, stays *in* (real down→move→up + Escape) with `coalesce:'none'`.
- **Boundary.** `gesture` owns: lifecycle (down→move→up, capture, teardown), the
  transform, **send**-coalescing (≤1/frame + guaranteed flush-on-up), Escape-cancel. The
  tool owns (via callbacks): all in-place painting (incl. fog's own repaint throttle),
  the `send` body, and persistence/`render()` on commit.
- **No ADR, no `CONTEXT.md` change.** The refactor is reversible and unsurprising; "gesture"
  is architecture vocabulary, not a domain term, so it stays out of the glossary.
- **Spun out:** `issues/task-01-gesture-module.md`.

### 02-scene-layers → **DECLINED / deferred** (grilled 2026-07-20)

Grilling contradicted the "one module → two thin adapters" premise. The DM and Viewer
renderers differ by **rendering primitive, coordinate system, and crop** — not by
audience *rules*:

- DM = N sibling elements (HTML `<img>` + `%`-positioned overlays + per-layer Scene-Space
  `<svg>` + a live `<canvas>` fog), whole-Scene, uncropped.
- Viewer = one `<svg viewBox="cam x y w h">`, everything an SVG `<image>`/`<path>`/`<g>`,
  Camera-cropped, fog a static `<image>`.

A markup-returning `sceneLayers` is therefore non-viable (the DM fog **must** stay a
paintable `<canvas>`; the two use different coordinate/crop strategies). On inspection the
genuinely-shared render-time audience surface is only **~two rules** (overlays' hidden
handling, grid's `showOnViewer`/muted): measure differs by *input* (relay-filtered — see 03),
fog by *primitive*, ping is identical, camera frame is edit chrome. A reshaped
descriptor-list or predicate-helper module would buy a small anti-drift/test win at real
indirection cost, with **no forcing consumer**. **Defer** until a concrete drift bug (DM-only
content leaking to the Viewer) or a third audience appears. No ADR (declining to extract is
trivially reversible).

### 03-ephemeral-channel → **DECLINED / deferred** (not grilled; closed with 02)

Three ephemeral kinds with genuinely different payload shapes — fog *accumulates* stamps
into a mask, measure *replaces* the whole set, ping *appends* + per-item timer. One
`ephemeralChannel` risks a leaky abstraction; the server "relay table" is three `if`s moved
into a map. The real win (a pure clear-on-scene-switch + expiry with injected clock) is
small and no fourth ephemeral kind is expected. **Defer** until a fourth kind forces it.

### 04-upload-handlers → **DECLINED** (not grilled; closed with 02)

The server is deliberately framework-free and tiny (ADR-0001). One parametrised
`handleUpload(req, res, spec)` reads as *more* machinery than three explicit ~40-line
handlers, and three uploads won't multiply fast — this was the ticket's own stated tension
and the "worth-exploring" long-shot. Explicit beats parametrised here. **Declined**; the
write-then-rollback-on-null path can be covered by a focused `server.test.js` case without
collapsing the handlers. (Offer standing: this stance could be recorded as an ADR extending
ADR-0001 if it keeps getting re-litigated — not created now.)

## Outcome

**Architecture-deepening set closed 2026-07-20 — all four shelved, nothing to implement.**

- **01-gesture-module** — grilled to a clean PROCEED decision (imperative `beginGesture`,
  transform inside `gesture`, `gestureActive()` predicate, Ping stays a plain click). Then
  **shelved — won't do**: the decision stands on the record if the codebase ever revisits it,
  but no implementation will be done now. `task-01-gesture-module.md` closed won't-do.
- **02 / 03 / 04** — declined/deferred (reasons above): thin shared surface, no forcing
  consumer, and (04) a deliberately minimal server where explicit beats parametrised.

Net: the pure cores (`camera`, `grid`, `overlays`, `fog`, `measure`, `ping`, `store`,
`server`) stay as they are. The friction in the two untested client files (`app.js`,
`viewer.html`) is acknowledged and left in place until a real forcing change — a sixth
gesture, a drift bug leaking DM-only content to the Viewer, a fourth ephemeral kind, or a
fourth upload — makes one of these seams pay for itself. The grilling records above are the
head-start for that day.

## Fog

- Suggested grilling order: 01 first (hottest spot, lands the first `app.js` test),
  then 02 (the other half of the untested client). 03 and 04 are independent.
- Open question across all four: is deepening worth it now, or only once an
  11th ticket forces yet another copy? Each ticket carries a YAGNI check.
