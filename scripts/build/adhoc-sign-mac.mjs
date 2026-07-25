// macOS ad-hoc code signing (electron-builder `afterPack` hook).
//
// Without this, the macOS legs of the release matrix ship an app that macOS
// refuses to open at all: "EmberForge Lite is damaged and can't be opened. You
// should move it to the Bin." The download is fine — the signature is not.
//
// electron-builder skips macOS signing when no Developer ID identity is present
// (as in CI), so the packaged .app keeps only the *linker* ad-hoc signature that
// came with the prebuilt Electron binary — Identifier=Electron, no
// _CodeSignature directory, "Sealed Resources=none". By then electron-builder
// has rewritten Info.plist, renamed the helpers and swapped in our app.asar, so
// that signature now claims sealed resources which do not exist and fails
// validation outright. Gatekeeper reads an *invalid* signature (not merely an
// untrusted one) and reports the app as damaged, killing the process — the
// right-click → Open escape hatch does not apply to that verdict, so there is no
// way for a user to run it. Signing the bundle ad-hoc here gives it a valid,
// self-consistent signature, which is enough for macOS to launch it.
//
// This does NOT make the app notarized: a downloaded DMG still carries the
// quarantine bit, so first launch goes through the standard unverified-developer
// prompt (System Settings → Privacy & Security → Open Anyway). Removing that
// prompt needs a real Developer ID certificate plus notarization, at which point
// this hook stands aside — see the identity check below.
//
// --deep is used deliberately. Apple discourages it for *distribution* signing
// because it cannot apply per-file entitlements, but this bundle takes no
// entitlements and no hardened runtime, and one recursive ad-hoc pass is exactly
// what is wanted. When Developer ID signing arrives, do not extend this hook —
// let electron-builder's own signing (which runs after afterPack, and uses
// @electron/osx-sign to sign inside-out with entitlements) do the work.

import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// electron-builder names the bundle from productName, which contains a space.
// Find the .app rather than reconstructing the filename.
function findAppBundle(dir) {
  const bundles = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'))
    .map((entry) => join(dir, entry.name));
  if (bundles.length !== 1) {
    throw new Error(`expected exactly one .app under ${dir}, found ${bundles.length}: ${bundles.join(', ') || '<none>'}`);
  }
  return bundles[0];
}

export default async function afterPack(context) {
  const { electronPlatformName, appOutDir, packager } = context;

  // Fires for every platform in the matrix; only macOS has codesign.
  if (electronPlatformName !== 'darwin' && electronPlatformName !== 'mas') return;

  // Stand aside the moment real signing credentials exist: electron-builder
  // signs with them after this hook, and an ad-hoc pass first would be pure
  // wasted work on a bundle that is about to be re-signed properly.
  const identity = packager.platformSpecificBuildOptions?.identity;
  if (typeof identity === 'string' || process.env.CSC_LINK || process.env.CSC_NAME) {
    console.log('adhoc-sign-mac: skipped — a signing identity is configured, electron-builder will sign');
    return;
  }

  const app = findAppBundle(appOutDir);
  console.log(`adhoc-sign-mac: ad-hoc signing ${app}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app], {
    stdio: 'inherit',
  });

  // Fail the release leg here rather than shipping another unopenable DMG: this
  // is the check that the broken bundle would not have survived. --strict so a
  // resource seal that does not match the bundle is an error, not a warning.
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('adhoc-sign-mac: signature verified');
}
