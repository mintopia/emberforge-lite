// Hash routing: encode and decode the #/campaign/<id>/scene/<id> URL fragment.
// Pure functions — no side effects, no DOM access. The history API integration
// lives in app.js.

const HASH_RE = /^#\/campaign\/([^/]+)\/scene\/([^/]+)$/;

/**
 * Format a campaign + scene pair as the canonical hash fragment.
 * @param {string} campaignId
 * @param {string} sceneId
 * @returns {string}  e.g. "#/campaign/camp-1/scene/scene-2"
 */
export function formatHash(campaignId, sceneId) {
  return `#/campaign/${encodeURIComponent(campaignId)}/scene/${encodeURIComponent(sceneId)}`;
}

/**
 * Parse a hash fragment into {campaignId, sceneId}, or null if it doesn't
 * match the expected pattern or either id is empty after decoding.
 * @param {string} hash  window.location.hash
 * @returns {{campaignId: string, sceneId: string}|null}
 */
export function parseHash(hash) {
  if (!hash) return null;
  const m = HASH_RE.exec(hash);
  if (!m) return null;
  const campaignId = decodeURIComponent(m[1]);
  const sceneId = decodeURIComponent(m[2]);
  if (!campaignId || !sceneId) return null;
  return { campaignId, sceneId };
}
