// Pure toolbar variant-dropdown core (Seam A, issue #97, ADR-0020). No DOM, no
// network, no server state — just the two decisions a variant-dropdown needs:
// how a flat tool list collapses into toolbar items, and how the keyboard moves
// through an open dropdown.
//
// A "variant family" is a tool group whose members are one job done several ways
// — the Measurement shapes (ruler/cone/circle/square) are the first. Instead of
// one sibling button per variant, a family takes a single toolbar slot showing
// its current (last-picked) variant; a caret opens a dropdown to switch between
// the full set. Effect Regions (ADR-0019) reuse this control for their shapes
// and kinds, so the logic lives here — free of app.js, which can't be imported
// under node (see app-load.test.js) — and is unit-tested directly.

// Collapse the flat, ordered `tools` list into toolbar items. Each item is one
// of:
//   { kind: 'tool',   group, tool }                         — a standalone button
//   { kind: 'family', group, variants, current }            — a variant dropdown
//
// `familyGroups` is the set of group ids that are families (an array or a Set).
// A family's tools are gathered into a single item at the position of the
// group's first tool, in list order; the later members are not re-emitted.
// `currentByGroup` maps a family group id → the id of its current variant; an
// absent or unknown value falls back to the family's first variant, so the
// button always shows something real.
export function toolbarItems(tools, familyGroups, currentByGroup) {
  const list = Array.isArray(tools) ? tools : [];
  const families = familyGroups instanceof Set ? familyGroups : new Set(familyGroups || []);
  const current = currentByGroup || {};
  const items = [];
  const seen = new Set(); // family groups already emitted, so members collapse

  for (const tool of list) {
    if (!families.has(tool.group)) {
      items.push({ kind: 'tool', group: tool.group, tool });
      continue;
    }
    if (seen.has(tool.group)) continue; // a later member of an already-emitted family
    seen.add(tool.group);
    const variants = list.filter((t) => t.group === tool.group);
    const chosen = variants.find((v) => v.id === current[tool.group]) ?? variants[0];
    items.push({ kind: 'family', group: tool.group, variants, current: chosen });
  }
  return items;
}

// Keyboard navigation within an open variant dropdown (a vertical WAI-ARIA menu).
// Given the pressed `key`, the currently-focused item `index`, and the option
// `count`, return the next focused index and the action the caller should take:
//   'move'   — focus moved to the returned index (Down/Up wrap; Home/End jump)
//   'select' — activate the variant at the returned index (Enter/Space)
//   'close'  — dismiss the menu (Escape/Tab); index is unchanged
//   null     — key is not ours; the caller should ignore it
// `count` of 0 leaves the index at 0 rather than dividing by zero.
export function variantMenuKey(key, index, count) {
  const wrap = (i) => (count > 0 ? ((i % count) + count) % count : 0);
  switch (key) {
    case 'ArrowDown':
      return { index: wrap(index + 1), action: 'move' };
    case 'ArrowUp':
      return { index: wrap(index - 1), action: 'move' };
    case 'Home':
      return { index: 0, action: 'move' };
    case 'End':
      return { index: count > 0 ? count - 1 : 0, action: 'move' };
    case 'Enter':
    case ' ':
      return { index, action: 'select' };
    case 'Escape':
    case 'Tab':
      return { index, action: 'close' };
    default:
      return { index, action: null };
  }
}
