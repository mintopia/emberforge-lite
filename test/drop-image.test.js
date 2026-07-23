// Unit tests for the pure OS drag-and-drop image helpers (ticket #75).
// No DOM required — these cover type filtering, size gating, route decisions,
// and rejection messaging.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPORTED_DROP_MIMES,
  MAX_DROP_BYTES,
  filterDropFiles,
  dropRoute,
  rejectionMessage,
} from '../public/drop-image.js';

// Minimal File stub — only type, size, and name needed for the pure helpers.
function fakeFile(name, type, size = 1024) {
  return { name, type, size };
}

// --- filterDropFiles ---------------------------------------------------------

test('accepted MIME types match the server IMAGE_EXT map', () => {
  assert.ok(SUPPORTED_DROP_MIMES.has('image/png'));
  assert.ok(SUPPORTED_DROP_MIMES.has('image/jpeg'));
  assert.ok(SUPPORTED_DROP_MIMES.has('image/webp'));
  assert.ok(SUPPORTED_DROP_MIMES.has('image/gif'));
  assert.equal(SUPPORTED_DROP_MIMES.size, 4);
});

test('filterDropFiles accepts all four supported types', () => {
  const files = [
    fakeFile('map.png', 'image/png'),
    fakeFile('fog.jpeg', 'image/jpeg'),
    fakeFile('token.webp', 'image/webp'),
    fakeFile('anim.gif', 'image/gif'),
  ];
  const { accepted, rejected } = filterDropFiles(files);
  assert.equal(accepted.length, 4);
  assert.equal(rejected.length, 0);
});

test('filterDropFiles rejects unsupported MIME types', () => {
  const files = [
    fakeFile('scene.svg', 'image/svg+xml'),
    fakeFile('notes.pdf', 'application/pdf'),
    fakeFile('data.json', 'application/json'),
  ];
  const { accepted, rejected } = filterDropFiles(files);
  assert.equal(accepted.length, 0);
  assert.equal(rejected.length, 3);
});

test('filterDropFiles rejects files that exceed MAX_DROP_BYTES', () => {
  const tooBig = fakeFile('huge.png', 'image/png', MAX_DROP_BYTES + 1);
  const justRight = fakeFile('ok.png', 'image/png', MAX_DROP_BYTES);
  const { accepted, rejected } = filterDropFiles([tooBig, justRight]);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].name, 'ok.png');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].name, 'huge.png');
});

test('filterDropFiles with empty list returns empty groups', () => {
  const { accepted, rejected } = filterDropFiles([]);
  assert.equal(accepted.length, 0);
  assert.equal(rejected.length, 0);
});

// --- dropRoute ---------------------------------------------------------------

test('dropRoute: single file, no background → routes as background', () => {
  const files = [fakeFile('map.png', 'image/png')];
  const routes = dropRoute(files, false);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].route, 'background');
  assert.equal(routes[0].file.name, 'map.png');
});

test('dropRoute: single file, background exists → routes as overlay', () => {
  const files = [fakeFile('token.png', 'image/png')];
  const routes = dropRoute(files, true);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].route, 'overlay');
});

test('dropRoute: multiple files, no background → first is background, rest are overlays', () => {
  const files = [
    fakeFile('map.png', 'image/png'),
    fakeFile('overlay1.png', 'image/png'),
    fakeFile('overlay2.webp', 'image/webp'),
  ];
  const routes = dropRoute(files, false);
  assert.equal(routes.length, 3);
  assert.equal(routes[0].route, 'background');
  assert.equal(routes[1].route, 'overlay');
  assert.equal(routes[2].route, 'overlay');
});

test('dropRoute: multiple files, background exists → all are overlays', () => {
  const files = [
    fakeFile('overlay1.png', 'image/png'),
    fakeFile('overlay2.gif', 'image/gif'),
  ];
  const routes = dropRoute(files, true);
  assert.ok(routes.every((r) => r.route === 'overlay'));
  assert.equal(routes.length, 2);
});

test('dropRoute: empty accepted list → empty result', () => {
  assert.deepEqual(dropRoute([], false), []);
  assert.deepEqual(dropRoute([], true), []);
});

// --- rejectionMessage --------------------------------------------------------

test('rejectionMessage: null when nothing rejected', () => {
  assert.equal(rejectionMessage([]), null);
});

test('rejectionMessage: unsupported type message for type-rejected files', () => {
  const rejected = [fakeFile('notes.pdf', 'application/pdf')];
  const msg = rejectionMessage(rejected);
  assert.ok(msg.includes('Unsupported file type'));
  assert.ok(msg.includes('notes.pdf'));
});

test('rejectionMessage: size message when all rejected files are too large', () => {
  const rejected = [fakeFile('huge.png', 'image/png', MAX_DROP_BYTES + 1)];
  const msg = rejectionMessage(rejected);
  assert.ok(msg.includes('too large'));
  assert.ok(msg.includes('huge.png'));
});

test('rejectionMessage: mixed message when some are too large and some unsupported', () => {
  const rejected = [
    fakeFile('huge.png', 'image/png', MAX_DROP_BYTES + 1),
    fakeFile('notes.pdf', 'application/pdf'),
  ];
  const msg = rejectionMessage(rejected);
  assert.ok(msg !== null);
  assert.ok(msg.includes('huge.png'));
  assert.ok(msg.includes('notes.pdf'));
});
