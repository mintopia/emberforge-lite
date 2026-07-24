// Pure type-filter core (Seam A, ticket 04). No DOM, no network, no server
// state — just the logic that decides which object-list rows are visible given
// the DM's current type-toggle selection.
//
// The filter bar shows one toggle per filterable type; the DM clicks them to
// narrow the list. The rules (from the confirmed design in map.md):
//   - none active → show every row ("all" default)
//   - one active  → only that type
//   - several     → union
//   - Fog row always passes through (it's a layer marker, not an Object)
//   - Canvas is never affected — this is list-only state
//
// The `activeTypes` Set is held in app.js so ticket 08 can persist it to
// localStorage via the scene-state seam in one place.

// The ordered set of Object types that appear in the filter bar — one icon
// each, in the same visual order as their typical row glyphs. Group (ticket 05)
// is last: its own toggle shows every Group, and a Group also shows whenever a
// child matches another active type (a folder is only useful with its contents
// in view).
export const FILTERABLE_TYPES = Object.freeze([
  'overlay',
  'text',
  'drawing',
  'measurement',
  'light',
  'effect',
  'wall',
  'door',
  'token',
  'group',
]);

// Filter `rows` (as returned by objectListRows()) by the Set of active type
// strings. Returns the subset of rows that should appear in the list.
//
// Fog rows always survive — they are positional markers in the stack, not
// Objects, and hiding them would break the "above/below fog" mental model.
//
// When no types are active the full row list is returned unchanged (the "all"
// state), so callers can pass the Set directly without checking it first.
export function filterObjectListRows(rows, activeTypes) {
  const list = Array.isArray(rows) ? rows : [];
  const active = activeTypes instanceof Set ? activeTypes : new Set();

  // No active filters → every row is visible.
  if (active.size === 0) return list;

  return list.filter(({ entry }) => {
    // Fog marker is never filtered out.
    if (entry.type === 'fog' || entry.id === 'fog') return true;
    // A Group shows when its own toggle is lit, or when any member matches an
    // active type — a folder is only useful with its contents in view (ADR-0011).
    if (entry.type === 'group') {
      return active.has('group') || (entry.children ?? []).some((c) => active.has(c.type));
    }
    // Only known, active types pass.
    return active.has(entry.type);
  });
}
