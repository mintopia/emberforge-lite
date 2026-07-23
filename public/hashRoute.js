// Hash routing: encode, decode, and resolve the DM View's #/... URL fragment.
// Pure functions — no side effects, no DOM access. The history API integration
// and the live DOM handler (applyRoute) live in app.js.
//
// Three route shapes (ADR-0018, "One Active Campaign"):
//   #/                              → Landing (no Campaign active); parses to null
//   #/campaign/<id>                 → a Campaign active with no Scene open
//   #/campaign/<id>/scene/<id>      → a Scene open within a Campaign

const FULL_RE = /^#\/campaign\/([^/]+)\/scene\/([^/]+)$/;
const CAMPAIGN_RE = /^#\/campaign\/([^/]+)$/;

/**
 * Format a Campaign (and optionally a Scene) as the canonical hash fragment.
 * With a Scene id it yields the full route; without one it yields the Scene-less
 * Campaign route, dropping the /scene/<id> segment entirely.
 * @param {string} campaignId
 * @param {string|null} [sceneId]
 * @returns {string}  e.g. "#/campaign/camp-1/scene/scene-2" or "#/campaign/camp-1"
 */
export function formatHash(campaignId, sceneId) {
  const base = `#/campaign/${encodeURIComponent(campaignId)}`;
  return sceneId ? `${base}/scene/${encodeURIComponent(sceneId)}` : base;
}

/**
 * Parse a hash fragment into {campaignId, sceneId|null}, or null for a Landing
 * (or unrecognised/garbage) hash. A Scene-less Campaign route yields a null
 * sceneId; an empty/garbage hash — including the bare "#/" Landing hash —
 * yields null rather than throwing.
 * @param {string} hash  window.location.hash
 * @returns {{campaignId: string, sceneId: string|null}|null}
 */
export function parseHash(hash) {
  if (!hash) return null;
  const full = FULL_RE.exec(hash);
  if (full) {
    const campaignId = decodeURIComponent(full[1]);
    const sceneId = decodeURIComponent(full[2]);
    if (!campaignId || !sceneId) return null;
    return { campaignId, sceneId };
  }
  const campaign = CAMPAIGN_RE.exec(hash);
  if (campaign) {
    const campaignId = decodeURIComponent(campaign[1]);
    if (!campaignId) return null;
    return { campaignId, sceneId: null };
  }
  return null;
}

/**
 * The Scene a route should open, given the live Campaign library, or null when
 * there is nothing to open (Landing, a stale/unknown Scene, an unknown Campaign,
 * or a Campaign with no Scenes). A full route resolves to its Scene only if that
 * Scene still exists; a Scene-less Campaign route resolves to the Campaign's
 * first Scene. This is the pure decision behind app.js's applyRoute.
 * @param {{campaignId: string, sceneId: string|null}|null} route
 * @param {Array<{id: string, scenes: Array<{id: string}>}>} campaigns
 * @returns {string|null}
 */
export function routeTargetScene(route, campaigns) {
  if (!route) return null;
  if (route.sceneId) {
    for (const c of campaigns) {
      if (c.scenes.some((s) => s.id === route.sceneId)) return route.sceneId;
    }
    return null;
  }
  const campaign = campaigns.find((c) => c.id === route.campaignId);
  return campaign?.scenes[0]?.id ?? null;
}
