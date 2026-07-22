# Per-scene DM View state lives in localStorage, not the scene document

The remembered-per-Scene view state — work light, darkness preview, wall
lines, Snap to Grid toggle + snap size, the DM's editor pan/zoom, Group
collapse state, and the object-list type filter — is stored client-side in
localStorage, keyed by scene id, rather than in the Scene's JSON on the
server.

Why: all of it is DM-View chrome. None of it changes what players see, so
writing it into the scene document would make every toggle flip a server
write + full state broadcast (worklight alone would churn constantly during
prep), and would bleed DM preferences into the document the Viewer receives.
localStorage keeps toggles instant and the scene doc honest. The rejected
alternative — a `dmView` block in `library.json` — would survive browser
profile changes, but this is a single-DM, single-machine app (ADR-0001) and
that durability isn't worth the churn.

Consequences: the state is tied to the browser profile — clearing site data
resets toggles to their defaults (scenes themselves are untouched); deleted
scenes leave orphaned keys, so the store should prune keys for unknown scene
ids on load; and this cements the existing rule that these toggles are never
synced — the Viewer must render correctly with no knowledge of any of them.
