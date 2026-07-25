// Unit tests for public/hashRoute.js — pure hash parse/format/resolve functions.
// These are the only seams tested here; integration with the history API and the
// live DOM (applyRoute) lives in app.js. Three route shapes (ADR-0018): Landing
// (#/ / empty / garbage), a Scene-less Campaign (#/campaign/<id>), and a Scene
// open (#/campaign/<id>/scene/<id>).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, formatHash, routeTargetScene } from '../public/hashRoute.js';

// --- formatHash ---

test('formatHash produces the canonical full route string', () => {
  assert.equal(formatHash('camp-1', 'scene-2'), '#/campaign/camp-1/scene/scene-2');
});

test('formatHash omits the scene segment for a Scene-less Campaign route', () => {
  assert.equal(formatHash('camp-1', null), '#/campaign/camp-1');
  assert.equal(formatHash('camp-1'), '#/campaign/camp-1');
  assert.equal(formatHash('camp-1', ''), '#/campaign/camp-1');
});

test('formatHash encodes special characters in ids', () => {
  const result = formatHash('my campaign', 'scene/1');
  assert.equal(result, '#/campaign/my%20campaign/scene/scene%2F1');
});

test('formatHash encodes a Scene-less Campaign id', () => {
  assert.equal(formatHash('my campaign'), '#/campaign/my%20campaign');
});

// --- parseHash: full route ---

test('parseHash returns campaignId and sceneId for a well-formed full route', () => {
  const result = parseHash('#/campaign/camp-1/scene/scene-2');
  assert.deepEqual(result, { campaignId: 'camp-1', sceneId: 'scene-2' });
});

test('parseHash decodes percent-encoded characters', () => {
  const result = parseHash('#/campaign/my%20campaign/scene/scene%2F1');
  assert.deepEqual(result, { campaignId: 'my campaign', sceneId: 'scene/1' });
});

// --- parseHash: Scene-less Campaign route ---

test('parseHash returns a null sceneId for a Scene-less Campaign route', () => {
  assert.deepEqual(parseHash('#/campaign/camp-1'), { campaignId: 'camp-1', sceneId: null });
});

test('parseHash decodes a Scene-less Campaign id', () => {
  assert.deepEqual(parseHash('#/campaign/my%20campaign'), {
    campaignId: 'my campaign',
    sceneId: null,
  });
});

// --- parseHash: Landing / garbage ---

test('parseHash returns null (Landing) for an empty hash', () => {
  assert.equal(parseHash(''), null);
});

test('parseHash returns null (Landing) for a bare hash', () => {
  assert.equal(parseHash('#'), null);
});

test('parseHash returns null (Landing) for the root Landing hash', () => {
  assert.equal(parseHash('#/'), null);
});

test('parseHash returns null for an unrecognised hash pattern', () => {
  assert.equal(parseHash('#/something/else'), null);
});

test('parseHash returns null for a route missing sceneId', () => {
  assert.equal(parseHash('#/campaign/camp-1/scene/'), null);
});

test('parseHash returns null for a route missing campaignId', () => {
  assert.equal(parseHash('#/campaign//scene/scene-2'), null);
});

test('parseHash returns null for a Scene-less route with an empty campaignId', () => {
  assert.equal(parseHash('#/campaign/'), null);
  assert.equal(parseHash('#/campaign'), null);
});

// --- round-trips: all three shapes ---

test('parseHash round-trips through formatHash for a full route', () => {
  const original = { campaignId: 'camp-abc', sceneId: 'scene-xyz' };
  const hash = formatHash(original.campaignId, original.sceneId);
  assert.deepEqual(parseHash(hash), original);
});

test('parseHash round-trips through formatHash for a Scene-less Campaign route', () => {
  const hash = formatHash('camp-abc', null);
  assert.deepEqual(parseHash(hash), { campaignId: 'camp-abc', sceneId: null });
});

test('a Landing route round-trips as null both ways', () => {
  // There is no formatHash for Landing (app.js sets '#/' directly); the parser
  // is the contract, and it resolves the Landing hash to null.
  assert.equal(parseHash('#/'), null);
});

// --- routeTargetScene: the shared route decision ---

const campaigns = [
  { id: 'c1', name: 'One', scenes: [{ id: 's1' }, { id: 's2' }] },
  { id: 'c2', name: 'Two', scenes: [{ id: 's3' }] },
  { id: 'c3', name: 'Empty', scenes: [] },
];

test('routeTargetScene returns null for a Landing route', () => {
  assert.equal(routeTargetScene(null, campaigns), null);
});

test('routeTargetScene returns the routed Scene for a full route', () => {
  assert.equal(routeTargetScene({ campaignId: 'c1', sceneId: 's2' }, campaigns), 's2');
});

test('routeTargetScene returns null for a full route to a stale/unknown Scene', () => {
  assert.equal(routeTargetScene({ campaignId: 'c1', sceneId: 'gone' }, campaigns), null);
});

test('routeTargetScene resolves a Scene-less Campaign route to the Campaign first Scene', () => {
  assert.equal(routeTargetScene({ campaignId: 'c1', sceneId: null }, campaigns), 's1');
  assert.equal(routeTargetScene({ campaignId: 'c2', sceneId: null }, campaigns), 's3');
});

test('routeTargetScene resolves a Campaign with zero Scenes to null (valid, nothing to open)', () => {
  assert.equal(routeTargetScene({ campaignId: 'c3', sceneId: null }, campaigns), null);
});

test('routeTargetScene returns null for a Scene-less route to an unknown Campaign', () => {
  assert.equal(routeTargetScene({ campaignId: 'nope', sceneId: null }, campaigns), null);
});
