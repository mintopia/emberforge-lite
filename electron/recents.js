// Recent Campaigns (issue #73) — the pure list maintenance behind the menu's
// Recent Campaigns submenu. Kept free of any `electron` import so it is unit-
// tested directly. main.js observes DM navigation, resolves the campaign name
// from the live Store, and calls `pushRecent`; the menu builder reads the list
// back and `prunedRecents` drops entries whose campaign no longer exists.
//
// An entry is { id, name }: the campaign id (dedup key + navigation target) and
// its display name (what the menu shows, captured at push time so it survives a
// later rename until the campaign is opened again).

// How many recents we keep. Older entries fall off the end (ADR-0016 lists
// "recent campaigns"; a short, most-recent-first list is the whole feature).
export const MAX_RECENTS = 10;

// Add (or promote) a campaign to the front of the recents list, returning a new
// array — most-recent-first, deduped by id, capped at MAX_RECENTS. Re-opening a
// campaign already in the list moves it to the front and refreshes its name
// (so a rename is picked up on the next open) rather than adding a duplicate.
// A missing id returns the list unchanged (nothing to record).
export function pushRecent(list, entry) {
  const current = Array.isArray(list) ? list : [];
  if (!entry || !entry.id) return current;
  const next = { id: entry.id, name: entry.name ?? '' };
  const rest = current.filter((r) => r && r.id !== next.id);
  return [next, ...rest].slice(0, MAX_RECENTS);
}

// Drop recents whose campaign is no longer in the library and refresh the names
// of those that remain from the current campaigns, returning a new array in the
// same most-recent-first order. Called when the menu is rebuilt so a deleted or
// replaced campaign never lingers as a dead menu item, and a renamed one shows
// its current name. `campaigns` is the Store's campaigns array ({ id, name }).
export function prunedRecents(list, campaigns) {
  const current = Array.isArray(list) ? list : [];
  const byId = new Map((campaigns ?? []).map((c) => [c.id, c]));
  const out = [];
  for (const r of current) {
    if (!r || !byId.has(r.id)) continue;
    out.push({ id: r.id, name: byId.get(r.id).name });
  }
  return out;
}
