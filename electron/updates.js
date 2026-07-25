// Manual update check (issue #78, ADR-0016). v1 ships **unsigned** — Squirrel.Mac
// refuses unsigned updates, so real electron-updater auto-update is blocked
// until code signing lands. Help -> "Check for updates…" is the stand-in: a
// one-shot comparison of the running app.getVersion() against the latest
// published GitHub Release, never a silent download.
//
// Kept electron-free and pure (like menu.js) so it's unit-testable under plain
// `node --test`: the network call is injected as `fetchLatest`, defaulting to a
// real GitHub API request. app-menu.js wires the result into a dialog + an
// "open the releases page" action (shell.openExternal) — this module never
// touches the filesystem or downloads anything itself.

const RELEASES_API = 'https://api.github.com/repos/mintopia/emberforge-lite/releases/latest';
export const RELEASES_PAGE = 'https://github.com/mintopia/emberforge-lite/releases';

// Release tags are `vX.Y.Z` (the release workflow strips the `v` for
// electron-builder's `npm version`); app.getVersion() reports the bare form.
// Strip it so the two are comparable.
export function stripTagPrefix(tag) {
  return String(tag ?? '').replace(/^v/, '');
}

// Compare two dotted-numeric version strings, returning -1/0/1. Good enough for
// the plain `vX.Y.Z` semver this repo tags with — not a full semver range parser
// (no prerelease/build-metadata handling), which nothing here needs.
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return 0;
}

// The real network call: GitHub's "latest release" endpoint, which is already
// what the release.yml workflow publishes to (tag_name, html_url).
async function defaultFetchLatest() {
  const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
  return res.json();
}

// Check the latest published release against the running version. Never
// downloads or auto-updates anything — it only reports what's out there so the
// caller can tell the DM and point them at the releases page.
//
// Returns one of:
//   { ok: true, hasUpdate, latestVersion, url }
//   { ok: false, error, url }  — url is always RELEASES_PAGE on failure, so the
//                                caller has somewhere to send the DM even when
//                                the check itself couldn't complete.
export async function checkForUpdate({ currentVersion, fetchLatest = defaultFetchLatest }) {
  let release;
  try {
    release = await fetchLatest();
  } catch (err) {
    return { ok: false, error: err?.message || String(err), url: RELEASES_PAGE };
  }
  const latestVersion = stripTagPrefix(release?.tag_name);
  if (!latestVersion) {
    return { ok: false, error: 'No published release found', url: RELEASES_PAGE };
  }
  return {
    ok: true,
    latestVersion,
    url: release?.html_url || RELEASES_PAGE,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
  };
}
