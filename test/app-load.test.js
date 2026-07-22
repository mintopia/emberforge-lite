// Load-time integrity of public/app.js.
//
// app.js is the browser entry module — it has no exports and can't be imported
// under node, so its top-level evaluation order is never exercised by the other
// unit tests. That let a temporal-dead-zone bug ship: ticket 04 added
// TYPE_FILTER_ICONS high in the file, but its object literal reads ICON_IMAGE,
// ICON_TYPE, … which are `const`s declared ~670 lines lower. An object literal
// evaluates its property values eagerly, so at module load the map read those
// consts inside their TDZ and threw "Cannot access 'ICON_IMAGE' before
// initialization", aborting the whole script — the DM View came up blank.
//
// This test statically enforces the invariant that broke: no top-level `const`
// initializer may reference a top-level `const`/`let` declared later in the
// file. It's a source scan (no DOM needed), so it stays fast and deterministic
// and goes red on exactly this class of ordering bug.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');
const lines = src.split('\n');

// Top-level declarations only: `const`/`let` starting at column 0 (module scope).
// Record the line index where each name becomes initialized.
const declLine = new Map();
const declOrder = [];
const declRe = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/;
lines.forEach((line, i) => {
  const m = declRe.exec(line);
  if (m && !declLine.has(m[1])) {
    declLine.set(m[1], i);
    declOrder.push({ name: m[1], line: i });
  }
});

// For each top-level `const NAME = { ... }` object-literal map, gather the
// identifiers it references and check none of them is a top-level declaration
// that comes later. (Object literals evaluate eagerly, so a later-declared
// const is read inside its TDZ.)
function mapBodyRange(startLine) {
  // Assumes the initializer opens with `{` on the declaration line and the
  // literal closes at a line that is exactly `};` — the file's house style.
  for (let i = startLine + 1; i < lines.length; i++) {
    if (/^};\s*$/.test(lines[i])) return [startLine, i];
  }
  return null;
}

test('no top-level const map references a top-level const declared later (TDZ guard)', () => {
  const violations = [];
  for (const { name, line } of declOrder) {
    if (!/^(?:const|let)\s+[A-Za-z_$][\w$]*\s*=\s*\{\s*$/.test(lines[line])) continue;
    const range = mapBodyRange(line);
    if (!range) continue;
    const body = lines.slice(range[0] + 1, range[1]).join('\n');
    for (const idMatch of body.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
      const ref = idMatch[1];
      const refDecl = declLine.get(ref);
      if (refDecl !== undefined && refDecl > line) {
        violations.push(`${name} (line ${line + 1}) reads ${ref} declared later at line ${refDecl + 1}`);
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Top-level object-literal maps must be declared after every top-level const they reference:\n  ${violations.join('\n  ')}`,
  );
});

// A direct spot-check on the specific map that regressed, so the intent is
// legible even if the general scan above is ever loosened.
test('TYPE_FILTER_ICONS is declared after every ICON_* const it references', () => {
  const iconMapLine = declLine.get('TYPE_FILTER_ICONS');
  assert.notEqual(iconMapLine, undefined, 'TYPE_FILTER_ICONS should be a top-level const');
  const range = mapBodyRange(iconMapLine);
  assert.notEqual(range, null, 'TYPE_FILTER_ICONS should be an object literal');
  const body = lines.slice(range[0] + 1, range[1]).join('\n');
  const icons = [...body.matchAll(/\b(ICON_[A-Z_]+)\b/g)].map((m) => m[1]);
  assert.ok(icons.length >= 8, 'expected the map to reference the icon consts');
  for (const icon of icons) {
    const iconLine = declLine.get(icon);
    assert.notEqual(iconLine, undefined, `${icon} should be a top-level const`);
    assert.ok(
      iconLine < iconMapLine,
      `${icon} (line ${iconLine + 1}) must be declared before TYPE_FILTER_ICONS (line ${iconMapLine + 1})`,
    );
  }
});
