# Scene-scoped Undo/Redo is a client-side stack that replays messages

EmberForge gains Undo/Redo (standard hotkeys plus an **Edit** entry in the
application menu, not the toolbar). It is scoped to **the Scene being edited** —
"the map is the document" — and generalizes the pre-existing per-stroke Fog undo
into one mechanism, folding Fog into a single interleaved per-Scene timeline that
also, for the first time, gives Fog a Redo.

**Where it lives and how it applies.** The undo history is **DM-View-local**, the
same class of state as `editingSceneId` / `activeCampaignId` (ADR-0012): a
per-Scene stack held in the DM window, in memory only. It is **not** server state
and the reducer in `server/store.js` stays pure and history-free. Each entry
stores an inverse message (undo) and a forward message (redo) built from the
**existing message vocabulary** — undoing a move is another `object/move`, undoing
a delete is `object/add`, undoing a grid change is `scene/set-grid` with the old
value, undoing a Fog stroke is a mask PUT. Undo/Redo therefore just `sync.send`
an ordinary message: the server applies it, bumps `rev`, and broadcasts, so the
change reaches the Viewer for free with **no new server contract**. One continuous
gesture or editing interaction is one step (a whole drag, one Fog stroke, one
slider adjustment, one focus→blur text edit); a new edit clears the redo stack;
the stack is capped per Scene.

The rejected alternative was a **server-side snapshot stack** driven by new
`undo`/`redo` messages. It would give a single authoritative history across
windows and could survive reload, but it turns the pure, history-free reducer
stateful, departs from the established server seam, and is heavier (a full Scene
snapshot per step). For a single-DM, single-machine app (ADR-0001) the client
stack is the better fit, and it matches how Fog undo already worked. The cost we
accept: the client stack is only valid while this window is the sole author of the
edited Scene, so it is invalidated when the Scene is deleted, reimported, or
changed by another window — the same spirit as Fog undo clearing on Scene change.

**Scope boundaries (the no-s are the point).**

- **In:** Object add / remove / move / resize / rotate / update / reorder / group /
  ungroup / paste and the Visible / Shared / Locked axes; `scene/set-grid`,
  `set-lighting`, `set-player-vision`; Fog strokes.
- **Out — Camera** (pan / zoom / 90° rotate / lock). The Camera moves constantly
  mid-session to frame the action; if every gesture were an undo step, Cmd-Z would
  bury the high-value content undo (an over-revealed Fog patch you cannot easily
  repaint) under a stack of pans. A bad Camera move needs no undo — it is right
  there on screen to drag back. Undo is for *my edits*; the Camera is *where I'm
  looking*.
- **Out — background image swap.** Structural setup, done once at Scene creation;
  undoing it would restore the old image, regenerate the Tile Pyramid, and restore
  the pre-swap Fog for a rare action. Re-drop the right image instead.
- **Out — `scene/set-tiles`** (derived cache) and **all library-structural
  actions** (create / delete / rename / reorder a Campaign or Scene, Present,
  Import, palette), which keep their own confirmations.

**Live on the Presented Scene, silently.** Undo/Redo apply even when the edited
Scene is the Presented Scene and players are watching — no warning, exactly as Fog
undo already behaved. Undoing a mis-reveal in front of the table is the single most
valuable case, and a confirm dialog on a reflex hotkey is the mid-session fumble the
product exists to avoid (PRODUCT.md, Design Principle 2). Consequently the "can't be
undone" confirm on **Group delete** is removed: deleting a Group is now immediate
and undoable, like deleting any single Object.

**Undo retracts the Explored it caused — amending ADR-0013.** ADR-0013 decided
(user-confirmed 2026-07-22) that Explored reveal is permanent and the correction is
the hide brush, *not* an undo of exploration, and it rejected tracking exploration
as reversible history. General Undo revisits that: because it now exists, Cmd-Z
cleanly reversing an accidental Token drag *and* the Explored trail it stamped is a
better correction than hunting with the hide brush. So Undo of any vision-affecting
edit (Token move, Door open/close, Light on/off, ambient-light change, Player-Vision
toggle, Token vision/light change, Wall edit) **also retracts the Explored it
caused**, uniformly. Mechanically this is affordable because Explored is stamped on
the DM client (ADR-0013): a vision-affecting edit snapshots the Fog mask into its
undo entry **while Player Vision is on** (off ⇒ no stamping ⇒ no snapshot). This
partially resurrects the "tracked exploration history" 0013 turned down, and
qualifies the "Explored is permanent and monotonic" invariant to "permanent, except
Undo can retract a reveal it caused" (CONTEXT.md). ADR-0013 is amended accordingly.

**Amendment (issue #104): one new message, `object/restore`.** Extending the rail
from a move to *every* Object edit found the "existing message vocabulary" claim
above too strong. Undoing a delete has to put an Object back **exactly** — same
id, same slot, same lock, and for a Group the same child ids — and neither
creating command can: `object/add` mints a fresh id, re-derives an overlay's
placement and applies each type's birth defaults, while `object/paste` forces
unlocked, lands on top of the stack, and re-mints a Group's children. The damage
is not cosmetic. Every entry in the stack names the ids it edited, so a restore
that renames them silently kills every *older* entry that touches those ids — undo
a Group delete, keep pressing Cmd-Z, and steps that edited its members become
no-ops with no feedback. The client-side alternative (rewriting the ids held by
every remaining entry) would force the stack to inspect the commands it
deliberately treats as opaque, which is the one property that lets a Fog snapshot
ride the same rail.

So the vocabulary gains `object/restore`: a descriptor trusted whole, at a given
index, optionally into a Group. It changes nothing about the decision above — the
reducer stays pure and history-free, and Undo is still "send an ordinary message",
so the Viewer still follows for free. What it costs is the literal claim of "no
new server contract"; what it buys is an Undo that is exact and an Undo History
that stays valid to its full depth.

**Consequence: a deleted Object's image outlives it.** Removing an image-backed
Object used to retire its file from disk in the same breath. It can no longer:
Undo restores the descriptor, and unlinking would leave a permanently broken
Overlay that no further Undo could repair. The bytes now survive until the whole
Campaign folder is retired. The cost is orphaned images inside a Scene the DM
edits for a long session — accepted, because the alternative is an Undo that
appears to work and doesn't.

**Amendment (issue #106): a Fog step carries the cells it painted, not two whole
masks.** Folding Fog in makes the stack's second entry kind concrete — a
*snapshot command*, since a stroke is a raster edit with no message to invert —
and the literal reading above ("undoing a Fog stroke is a mask PUT", restoring
"the pre-stroke mask") would be a copy of the mask on each side of the entry.
It isn't: the entry records the cells the stroke moved and the byte each held
before and after, and Undo/Redo write that back into the live mask and PUT the
result. Same PUT, same free ride to the Viewer; a smaller record, for two
reasons. *Size* — a mask is up to 1024px on its longest side (ADR-0003), so two
copies per step, fifty steps per Scene, for every Scene edited in a session, is
hundreds of megabytes of dead history. *Correctness* — the mask has a second
writer: while Player Vision is on, Vision stamps Explored into the same mask
continuously (ADR-0013), outside the Undo History. Restoring a whole mask would
silently roll back everything that landed after the stroke, including another DM
window's own strokes; restoring only the cells that moved while the brush was
down leaves the rest of the mask alone. (Within that window the two writers do
overlap: Explored stamped *during* a stroke lands in the stroke's step and is
retracted with it — the direction this ADR already takes for a vision-affecting
edit, made uniform by issue #107.) For the same reason the Fog descriptor stays
out of the staleness signature that guards the stack: a moving `fog.rev` is
usually our own PUT or an Explored stamp, neither of which goes through the
message path the guard measures recency on, and a foreign stroke no longer
invalidates a Fog step anyway. What *does* void one is the mask changing shape —
the Fog resolution follows the Scene Space, so a background swap (itself outside
Undo) leaves every Fog step naming cells of a mask that has gone; that Scene's
history is dropped, exactly as it is when another window edits it.

**Amendment (issue #107): a vision step is snapshotted on the press and sealed
after the fact.** "A vision-affecting edit snapshots the Fog mask into its undo
entry" reads as one moment; it is two, and neither is the moment the entry is
recorded. *Before* the edit is earlier than that: a gesture stamps Explored as it
runs — a Token drag reveals frame by frame — so by the time the drag commits its
single step on pointerup the mask has long since moved. The snapshot is taken on
the pointerdown instead, for whatever edit the press turns out to make. *After*
the edit is later than that: a discrete edit (a Door, a slider) stamps nothing
until it has been to the server and back and the vision pass has re-run. So the
entry goes on the stack holding an empty box, and the box is sealed the moment
something *else* is about to write the mask — the next edit, the next press, a
replay, another window's stroke. Sealing there rather than on a timer is what
keeps a step to the Explored its own edit stamped: the DM's next Fog stroke is
its own step, and manual paint is never folded into history (CONTEXT.md).

Three consequences fall out. **Explored is held off while a step settles.** Undo
sends the inverse message and restores the mask immediately, but the Scene it
restored against is only true once the echo lands — repaint before that and the
vision pass would put the reveal straight back, from a Wall the server has not
yet restored. Stamping therefore pauses from the replay until the echo (a
loopback round trip), with a timed backstop so a dropped link cannot switch
Explored off for good. **"Vision-affecting" is decided by Object type, not by the
fields a patch names** — the four kinds the solve reads (a Token sees and emits,
a Light lights, a Wall and a closed Door block) plus the two Scene settings.
Asking which fields matter would mean tracking every key of every type and going
quietly wrong the day one is added; the type rule over-captures instead, and a
Token rename takes a snapshot that diffs to nothing. A wrong yes costs one mask
copy; a wrong no leaves Explored that Undo cannot reach. **The Player Vision
toggle is judged on its own message.** Every entry is recorded on the outbound
path, so when the toggle turns Player Vision *on* the Scene still reads off —
and skipping the snapshot on that reading would skip it for the edit that reveals
the most.

**Menu and hotkeys.** An **Edit** menu carries **Undo** / **Redo** with dynamic
labels ("Undo Move Token") and a greyed-out disabled state when there is nothing to
undo/redo, fed by a small web→native bridge that pushes the top-of-stack action name
and availability (the shape of the existing `campaignSignature` bridge in
`app-menu.js`). Accelerators are Cmd-Z / Cmd-Shift-Z on macOS and
Ctrl-Z / Ctrl-Y / Ctrl-Shift-Z on Windows/Linux. The actual keypress is handled
**in-page** — the existing Fog-undo keydown handler already guards text fields, so
Cmd-Z inside a rename box or Text object still performs *text* undo — and the menu
items show the shortcut without capturing it via `registerAccelerator: false`.
