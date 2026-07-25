// Seam — Recent Campaigns list maintenance (issue #73). Pure logic over the
// persisted { id, name } list: pushRecent adds/promotes/dedups/caps, prunedRecents
// drops entries whose campaign is gone and refreshes surviving names. No
// `electron` import — the menu reads the list, main.js pushes onto it.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { pushRecent, prunedRecents, MAX_RECENTS } from '../electron/recents.js';

test('pushRecent adds the first entry', () => {
  assert.deepEqual(pushRecent([], { id: 'c1', name: 'Ashfall Reach' }), [
    { id: 'c1', name: 'Ashfall Reach' },
  ]);
});

test('pushRecent puts the newest entry at the front', () => {
  const list = pushRecent(pushRecent([], { id: 'c1', name: 'One' }), { id: 'c2', name: 'Two' });
  assert.deepEqual(list, [
    { id: 'c2', name: 'Two' },
    { id: 'c1', name: 'One' },
  ]);
});

test('pushRecent dedups by id and promotes to the front', () => {
  let list = [];
  list = pushRecent(list, { id: 'c1', name: 'One' });
  list = pushRecent(list, { id: 'c2', name: 'Two' });
  list = pushRecent(list, { id: 'c1', name: 'One' }); // reopened
  assert.deepEqual(list, [
    { id: 'c1', name: 'One' },
    { id: 'c2', name: 'Two' },
  ]);
});

test('pushRecent refreshes the name when a known id is pushed again', () => {
  let list = pushRecent([], { id: 'c1', name: 'Old Name' });
  list = pushRecent(list, { id: 'c1', name: 'New Name' });
  assert.deepEqual(list, [{ id: 'c1', name: 'New Name' }]);
});

test('pushRecent caps the list at MAX_RECENTS, dropping the oldest', () => {
  let list = [];
  for (let i = 0; i < MAX_RECENTS + 5; i++) {
    list = pushRecent(list, { id: `c${i}`, name: `Campaign ${i}` });
  }
  assert.equal(list.length, MAX_RECENTS);
  // Newest first: the last pushed is at the front, the oldest survivors trimmed.
  assert.equal(list[0].id, `c${MAX_RECENTS + 4}`);
  assert.equal(list[list.length - 1].id, `c${5}`);
});

test('pushRecent ignores an entry with no id', () => {
  const list = [{ id: 'c1', name: 'One' }];
  assert.deepEqual(pushRecent(list, { name: 'no id' }), list);
  assert.deepEqual(pushRecent(list, null), list);
});

test('pushRecent tolerates a non-array current list', () => {
  assert.deepEqual(pushRecent(undefined, { id: 'c1', name: 'One' }), [{ id: 'c1', name: 'One' }]);
});

test('pushRecent stores an empty name when none is given', () => {
  assert.deepEqual(pushRecent([], { id: 'c1' }), [{ id: 'c1', name: '' }]);
});

test('prunedRecents drops entries whose campaign no longer exists', () => {
  const list = [
    { id: 'c1', name: 'One' },
    { id: 'c2', name: 'Two' },
    { id: 'c3', name: 'Three' },
  ];
  const campaigns = [{ id: 'c1', name: 'One' }, { id: 'c3', name: 'Three' }];
  assert.deepEqual(prunedRecents(list, campaigns), [
    { id: 'c1', name: 'One' },
    { id: 'c3', name: 'Three' },
  ]);
});

test('prunedRecents refreshes names from the current campaigns (rename picked up)', () => {
  const list = [{ id: 'c1', name: 'Old Name' }];
  const campaigns = [{ id: 'c1', name: 'Renamed' }];
  assert.deepEqual(prunedRecents(list, campaigns), [{ id: 'c1', name: 'Renamed' }]);
});

test('prunedRecents preserves the most-recent-first order', () => {
  const list = [
    { id: 'c3', name: 'Three' },
    { id: 'c1', name: 'One' },
  ];
  const campaigns = [{ id: 'c1', name: 'One' }, { id: 'c2', name: 'Two' }, { id: 'c3', name: 'Three' }];
  assert.deepEqual(prunedRecents(list, campaigns), [
    { id: 'c3', name: 'Three' },
    { id: 'c1', name: 'One' },
  ]);
});

test('prunedRecents returns empty when nothing survives', () => {
  assert.deepEqual(prunedRecents([{ id: 'gone', name: 'x' }], []), []);
});

test('prunedRecents tolerates non-array inputs', () => {
  assert.deepEqual(prunedRecents(undefined, undefined), []);
  assert.deepEqual(prunedRecents(null, [{ id: 'c1', name: 'One' }]), []);
});
