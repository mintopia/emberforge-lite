# A tool family collapses to one toolbar button showing its current variant, with a dropdown to switch between variants

Some tool groups are a **family of variants** — one job done several ways. The
Measurement shapes (ruler, cone, circle, square) are the first: four tools that
all draw a Measurement, differing only in shape. Rendered as four sibling
buttons they eat four toolbar slots and read as four unrelated tools. This ADR
introduces a reusable **variant-dropdown tool-button**: a family occupies **one**
slot in the bar, showing its current (last-picked) variant; a caret opens a
dropdown listing the full set to switch between.

**The split control.** A family renders as two adjacent buttons inside a
`.tool-family` wrapper: a **main button** (`data-tool-tab` = the current
variant's id, so it flows through the existing tool-activation click/hotkey
paths untouched — clicking it activates the current variant, and it lights when
any variant of the family is active) and a slim **caret** (`data-tool-menu` =
the group id, `aria-haspopup="menu"` / `aria-expanded`) that toggles the
dropdown. The dropdown is a `role="menu"` of `role="menuitemradio"` items, one
per variant, the current one `aria-checked`. Selecting a variant activates it
(the same `setActiveTool` path) and updates the button — the "current variant"
the family shows is exactly `measureTool.shape`, the view-local last-picked shape
already tracked, so the button and the drawn Measurement can never disagree.

**Keyboard and dismissal mirror the swatch popover** (the app's existing anchored
popover). Down/Up move focus between menu items and wrap, Home/End jump to the
ends, Enter/Space select, Escape closes and returns focus to the caret; the
letter hotkeys (M/C/O/Q) still pick a shape directly without opening anything.
Open state is a single `openToolMenu` view-local variable (group id + focused
variant id); an outside click or Escape closes it, and it resets whenever the
toolbar is hidden. Focus is restored deterministically after each toolbar
re-render (the bar rebuilds its innerHTML every frame) by re-focusing the
tracked variant — the `focusTab` idiom `setActiveTool` already uses.

**The seam is pure and shared** (Seam A, ADR-0005). `public/toolbarVariants.js`
holds two DOM-free functions: `toolbarItems()` collapses the flat `TOOLS` list
into ordered items — a standalone tool or a `{ kind:'family', variants, current }`
at the group's first position — and `variantMenuKey()` is the menu-navigation
reducer (key + focused index + count → next index and action). app.js only wires
these to the DOM, so the grouping and keyboard logic are unit-tested directly
rather than through the un-importable browser entry.

**Extension surface.** A group becomes a family purely by declaration: adding its
id (with a display label) to the `TOOL_FAMILIES` map in app.js collapses it in
the bar; nothing else changes. Effect Regions (ADR-0019) reuse this verbatim for
their **shapes** (polygon / rect / circle) — the reason this pattern was built as
a general control rather than baked into Measurement. A future reader wondering
why Measurement is one button, or where the next family's dropdown comes from,
should find the answer here.

**Amendment (2026-07-24, #102) — kinds are NOT a variant-dropdown.** This ADR
originally anticipated Effect **kinds** (arcane / embers / …) also reusing the
variant-dropdown alongside shapes. They do not. A variant-dropdown is a
**tool-picker** — each item is a tool that `setActiveTool` activates
(`data-tool-tab`) — and a shape *is* a placement tool, but a kind is a per-region
**property** like colour or feather. So kinds are surfaced as a `<select>` in the
Effect **inspector** (ADR-0019's #102 amendment), retuning the next-placed and the
picked region live, while **shapes** remain the Effect tool's variant-dropdown.
The dropdown pattern stays shape-only; the general control was still worth
building for Measurement + Effect shapes.
