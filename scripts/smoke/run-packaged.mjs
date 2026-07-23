// Packaged-app sharp smoke runner (#87, ADR-0017).
//
// Runs the REAL packaged main process — the app.asar plus app.asar.unpacked that
// electron-builder just produced under dist/ — under Electron with
// EMBERFORGE_SMOKE set, and requires it to load the unpacked sharp/libvips
// prebuild and run one metadata op (electron/smoke.js). This is the release
// matrix's guard against shipping a desktop app that installs fine but crashes
// the first time the DM generates a Tile Pyramid, because the native lib was
// trapped inside the asar (bad asarUnpack) or the wrong platform prebuild was
// installed on the runner.
//
// It drives the packaged app.asar with the same Electron the build used, so it
// tests the packaged bits (main.js, asar layout, unpacked native module) without
// mounting a DMG / running an NSIS installer / FUSE-mounting an AppImage. Runs
// under plain node; the release workflow invokes it once per matrix target
// (linux x64, win x64, mac x64, mac arm64), wrapping Linux in xvfb.

import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

import { SMOKE_ENV, SMOKE_OK } from '../../electron/smoke.js';

const DIST = process.env.EMBERFORGE_DIST || 'dist';

// electron-builder writes the packaged app.asar under dist/, but where depends on
// the target: linux/win at <target>-unpacked/resources/app.asar, mac at
// <productName>.app/Contents/Resources/app.asar. Find it by name rather than
// hard-coding each layout. Exactly one app.asar is produced per build.
function findAppAsar(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findAppAsar(p);
      if (found) return found;
    } else if (entry.name === 'app.asar') {
      return p;
    }
  }
  return null;
}

const asar = findAppAsar(DIST);
if (!asar) {
  console.error(`packaged sharp smoke: FAIL — no app.asar found under ${DIST}/ (build the app first)`);
  process.exit(1);
}

// In Node, importing the electron package yields the path to the Electron binary
// (not the Electron API). Point it at the packaged app.asar; main.js switches to
// smoke mode off EMBERFORGE_SMOKE and exits before opening any window.
const require = createRequire(import.meta.url);
const electronBin = require('electron');

console.log(`packaged sharp smoke: running ${electronBin} ${asar}`);

// --no-sandbox: CI runners can't set up the SUID sandbox, and the smoke never
// creates a renderer, so the sandbox buys nothing here.
const child = spawn(electronBin, [asar, '--no-sandbox'], {
  env: { ...process.env, [SMOKE_ENV]: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (d) => {
  output += d;
  process.stdout.write(d);
});
child.stderr.on('data', (d) => {
  output += d;
  process.stderr.write(d);
});

child.on('error', (err) => {
  console.error(`packaged sharp smoke: FAIL — could not launch Electron: ${err.message}`);
  process.exit(1);
});

child.on('exit', (code) => {
  // Require BOTH a clean exit AND the OK sentinel: a silent early exit (e.g. a
  // crash before smoke ran) must never read as a pass.
  if (code === 0 && output.includes(SMOKE_OK)) {
    console.log('packaged sharp smoke: PASS');
    process.exit(0);
  }
  console.error(`packaged sharp smoke: FAIL — exit ${code}, sentinel ${output.includes(SMOKE_OK) ? 'present' : 'missing'}`);
  process.exit(1);
});
