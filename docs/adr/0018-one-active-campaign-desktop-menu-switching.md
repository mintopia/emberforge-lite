# One Active Campaign: a menu-switched sidebar and a Presented-Scene-belongs-to-the-Active-Campaign invariant

The DM View no longer shows the whole library at once. Exactly one Campaign is
the **Active Campaign** (CONTEXT.md) at a time — or none, the **Landing** state —
and the sidebar shows only the Active Campaign's Scenes. Every other Campaign is
reached through the native application menu: a new **Open Campaign…** submenu
listing *all* Campaigns by name (above the existing Recent Campaigns submenu),
never a persistent in-app switcher. Switching campaigns is a desktop concern: the
plain web client keeps working but is not a supported surface for reaching a
Campaign other than the one it launched with.

`activeCampaignId` is **DM-View-local state**, the same class as `editingSceneId`
(ADR-0012): never written to a Scene document, never synced, held per DM window.
`editingSceneId` is constrained to belong to the Active Campaign or be null — a
freshly created or imported (empty) Campaign is active with no Scene open, which
`editingSceneId` alone could never represent, which is why the explicit field is
needed. `reconcileEditing`'s fallback is scoped to the Active Campaign (its first
Scene, or null) rather than scanning the whole library.

Closing a Campaign, or launching with nothing to resume, lands on a genuine empty
**Landing** — `activeCampaignId = null` — showing in-app New / Open… / Import /
Recent affordances. In Landing the sidebar is hidden entirely and these
affordances fill the main panel (a home surface: welcome, first-run walkthrough,
New / Import, and a Recent list), rather than sitting in a near-empty rail beside
a muted stage — a blank app is one focused panel. The same Landing serves the
empty-library and just-deleted-my-last-Campaign cases, so it is one code path.
The in-app New and Import controls stay (the menu bridge drives them by clicking
the same DOM controls, per ADR-0016); only an all-Campaigns *switcher* is removed
from the persistent UI.

The core invariant: **the Presented Scene always belongs to the Active Campaign.**
Leaving the Active Campaign by any means — Close, or switching to another via
Open/Recent/New/Import — ends any presentation from it and blanks the Viewer
(the client sends `present` with no Scene; `presentedSceneId` is server state, so
this is a real sync message, not a local view change). On launch the order,
resolved once behind a `bootResolved` flag, is: a surviving Presented Scene forces
its Campaign active (free crash-recovery — players' view never flickers); else a
valid hash route (an explicit deep link / menu-start URL beats the remembered
implicit state); else the remembered Active Campaign is resumed (persisted
client-side, ADR-0012 localStorage idiom, pruned against live ids); else Landing.
Because `presentedSceneId` is persisted whole-state and `activeCampaignId` is not,
the launch order is what keeps the invariant true at boot. The invariant is a
**single-window guarantee**: `activeCampaignId` is per-window but `presentedSceneId`
is one global server field, so with two DM windows it holds per-window-that-
initiated, and we deliberately do not cross-reconcile present against a foreign
window's Active Campaign (that would make the windows fight). Single-DM-single-
window is the supported model (ADR-0001/0012).

The hash route (`hashRoute.js`) grows a Campaign-only shape — `#/campaign/<id>`
for an active Campaign with no Scene open, alongside the existing
`#/campaign/<id>/scene/<id>` and an empty `#/` for Landing — so navigation, the
menu's `did-navigate-in-page` recents tracking, and deep links can all express
"Campaign open, nothing selected."

Why: with Electron shipped (ADR-0016), open/import/export/recent already live in
the app menu, and a sidebar listing every Campaign is redundant weight the DM
scrolls past — the primary driver is that UX simplicity, with a `renderLibrary`
cost reduction as a secondary win. Making the Active Campaign an explicit
client-local field, rather than deriving it from `editingSceneId`, is what lets an
empty Campaign be open and lets Landing exist as a first-class state instead of a
degenerate "no Scene" accident.

The Presented-Scene-belongs-to-the-Active-Campaign invariant is the contestable
choice. It is chosen over letting a presentation outlive its Campaign
(cross-Campaign Present) because a single, always-true rule — what's On Air is
always a row you can see in the sidebar — is simpler to reason about and to render
than a Presented Scene floating free of the open Campaign, tracked only by the
global status readout. The accepted price is the mid-session foot-gun: switching
Campaigns (or creating/importing one, which switches to it) while On Air blanks
the players' screen; the DM must switch back and re-present. This is deliberate —
switching is a menu action, not a stray gesture — and it is consistent with the
existing rule that deleting the Campaign or Scene holding the Presented Scene
already nulls `presentedSceneId` server-side.

Consequences: a new `activeCampaignId` DM-View-local field and its client-side
persistence join the ADR-0012 family (pruned against live ids; clearing site data
resets it, Scenes untouched). Closing or switching Campaigns while On Air is now a
*write* — it sends a `present`-stop to the server and blanks the Viewer — so the
close/switch paths must issue it, and creating or importing a Campaign mid-session
stops any current presentation as a matter of course. The menu gains an Open
Campaign… submenu fed from the live Store; the sidebar loses its multi-Campaign
accordion and renders a single Campaign (dropping the per-Campaign collapse state
for the library). The hash route's widened shape means every parser/formatter of
it (`hashRoute.js`, `app-menu.js`'s `did-navigate-in-page` and `hashForCampaign`,
the boot-time hash honouring in `app.js`) must accept a Scene-less route. The
plain web client can no longer switch Campaigns without the menu, which is
accepted: the DM View is a desktop surface, and the Viewer — the only part that
must stay a plain web client (ADR-0002) — is unaffected, since it keys off
`presentedSceneId` and never knew about the Active Campaign.
