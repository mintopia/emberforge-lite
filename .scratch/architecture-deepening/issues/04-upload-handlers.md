# 04 — Grill: collapse the three server upload handlers

**Type:** grilling
**Status:** CLOSED — declined (2026-07-20). Reason in `map.md`: deliberately minimal,
framework-free server (ADR-0001) — one parametrised handler reads as more machinery than three
explicit handlers; uploads won't multiply. Cover the rollback path with a focused test instead.
**Strength:** Worth exploring (lowest priority of the four)

**Files:** `server/index.js` — `uploadBackground` · `uploadOverlay` · `uploadFog`.

## The candidate

Three ~40-line handlers share the same spine: `assets?` guard → locate scene → mime check
→ (dimensions) → `readBody` with the 413/400 split → `assets.save` → `store.apply` →
rollback-the-just-written-file-on-null → `commit` → respond. Only the middle differs:

- background — any image mime, requires `w`/`h`, retires old bg + stale fog.
- overlay — any image mime, requires a background + `w`/`h`, mints the descriptor.
- fog — PNG only, requires an existing fog descriptor, fixed filename `fog.png`.

The write-then-rollback-on-null ordering is subtle and copied three times.

Deepen into one `handleUpload(req, res, spec)` owning the HTTP + asset spine; each endpoint
supplies only its validation and the store message to apply.

## Grilling decision tree

- **The spec's shape.** What does each endpoint hand the spine? Candidate:
  `{ acceptMime(mime), parseParams(searchParams) → extra | error, buildMessage(sceneId, file, extra), filename(ext), precondition(scene) }`. Is that the minimal spec, or does it grow tentacles?
- **The rollback contract.** The spine must delete the just-saved file if `apply` returns
  null. Confirm the spine can own this generically (it knows `campaignId/sceneId/filename`)
  without the endpoint's help.
- **The retire-old-asset step.** Only background retires a previous file (old bg + stale
  fog PNG). Does that stay endpoint-specific (a post-commit hook in the spec), or does it
  bloat the shared spine? Keep the spine ignorant of what's being replaced?
- **The response body differs** (`{background}` vs `{overlay}` vs `{fog}`). Spec returns the
  payload shape, or the spine returns a generic `{ ok, scene }` and endpoints extract?
- **Server minimalism (ADR-0001, spec).** The server is deliberately tiny (no framework).
  Does one parametrised handler *reduce* surface, or add an indirection that reads as more
  machinery than three explicit handlers? This is the real tension for a Worth-exploring item.
- **What tests become possible.** `server.test.js` covers uploads end-to-end. The tricky
  save-before-commit / rollback path would be tested once instead of implicitly three times —
  is that enough of a win to justify the change?
- **YAGNI check.** Three uploads exist and are unlikely to multiply fast. Is this worth doing
  now, or is it the lowest-priority of the four?

## Definition of done for this grilling

A decision in `map.md`: proceed (with the spec shape) or decline (load-bearing reason, e.g.
"three explicit handlers beat one parametrised one for a minimal server" → offer an ADR). If
proceed, spin out a task ticket.
