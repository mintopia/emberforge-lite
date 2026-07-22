// Unit tests for public/hashRoute.js — pure hash parse/format functions.
// These are the only seams tested here; integration with history API lives in app.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, formatHash } from '../public/hashRoute.js';

// --- formatHash ---

test('formatHash produces the canonical route string', () => {
  assert.equal(formatHash('camp-1', 'scene-2'), '#/campaign/camp-1/scene/scene-2');
});

test('formatHash encodes special characters in ids', () => {
  const result = formatHash('my campaign', 'scene/1');
  assert.equal(result, '#/campaign/my%20campaign/scene/scene%2F1');
});

// --- parseHash ---

test('parseHash returns campaignId and sceneId for a well-formed hash', () => {
  const result = parseHash('#/campaign/camp-1/scene/scene-2');
  assert.deepEqual(result, { campaignId: 'camp-1', sceneId: 'scene-2' });
});

test('parseHash decodes percent-encoded characters', () => {
  const result = parseHash('#/campaign/my%20campaign/scene/scene%2F1');
  assert.deepEqual(result, { campaignId: 'my campaign', sceneId: 'scene/1' });
});

test('parseHash returns null for an empty hash', () => {
  assert.equal(parseHash(''), null);
});

test('parseHash returns null for a bare hash', () => {
  assert.equal(parseHash('#'), null);
});

test('parseHash returns null for an unrecognised hash pattern', () => {
  assert.equal(parseHash('#/something/else'), null);
});

test('parseHash returns null for a partial route (no scene segment)', () => {
  assert.equal(parseHash('#/campaign/camp-1'), null);
});

test('parseHash returns null for a route missing sceneId', () => {
  assert.equal(parseHash('#/campaign/camp-1/scene/'), null);
});

test('parseHash returns null for a route missing campaignId', () => {
  assert.equal(parseHash('#/campaign//scene/scene-2'), null);
});

test('parseHash round-trips through formatHash', () => {
  const original = { campaignId: 'camp-abc', sceneId: 'scene-xyz' };
  const hash = formatHash(original.campaignId, original.sceneId);
  assert.deepEqual(parseHash(hash), original);
});
