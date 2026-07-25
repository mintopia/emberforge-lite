// Packaged-app sharp smoke test (#87, ADR-0017). sharp/libvips is the one native
// dependency in the shipped desktop app (main process only). The packaged main
// process runs runSharpSmoke() when EMBERFORGE_SMOKE is set, so a red run in CI
// means the release build would crash on first tile generation — the native
// prebuild was either missing (wrong per-runner @img install) or trapped inside
// the asar (missing asarUnpack). The pure core is electron-free and takes an
// injectable sharp importer, so it's exercised here under plain `node --test`;
// the real packaged-app run across all four targets happens in CI
// (scripts/smoke/run-packaged.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runSharpSmoke, runSmokeAndExit, SMOKE_OK, SMOKE_FAIL } from '../electron/smoke.js';

// A chainable stand-in for sharp's fluent instance: sharp(...).png().toBuffer()
// and sharp(buf).metadata(), enough to drive runSharpSmoke without libvips.
function fakeSharpModule(meta, { asDefault = true } = {}) {
  const factory = () => {
    const inst = {
      png() { return inst; },
      async toBuffer() { return Buffer.from('fake-png'); },
      async metadata() { return meta; },
    };
    return inst;
  };
  return asDefault ? { default: factory } : factory;
}

test('runSharpSmoke resolves with the synthesised image metadata (real sharp)', async () => {
  // Integration: exercises the actual libvips create -> encode -> decode path,
  // the same thing the packaged smoke proves. Runnable wherever dev sharp loads.
  const meta = await runSharpSmoke();
  assert.equal(meta.format, 'png');
  assert.equal(meta.width, 4);
  assert.equal(meta.height, 4);
});

test('runSharpSmoke accepts a default-exported sharp and returns its metadata', async () => {
  const importSharp = async () => fakeSharpModule({ format: 'png', width: 4, height: 4 });
  const meta = await runSharpSmoke({ importSharp });
  assert.equal(meta.format, 'png');
});

test('runSharpSmoke accepts a namespace/callable sharp module', async () => {
  const importSharp = async () => fakeSharpModule({ format: 'png', width: 4, height: 4 }, { asDefault: false });
  const meta = await runSharpSmoke({ importSharp });
  assert.equal(meta.format, 'png');
});

test('runSharpSmoke throws when metadata does not match the synthesised image', async () => {
  const importSharp = async () => fakeSharpModule({ format: 'jpeg', width: 4, height: 4 });
  await assert.rejects(runSharpSmoke({ importSharp }), /unexpected sharp metadata/);
});

test('runSharpSmoke propagates an import failure (native prebuild missing)', async () => {
  const importSharp = async () => { throw new Error('Cannot find module @img/sharp-linux-x64'); };
  await assert.rejects(runSharpSmoke({ importSharp }), /@img\/sharp-linux-x64/);
});

test('runSmokeAndExit exits 0 and logs the OK sentinel on success', async () => {
  let exitCode = null;
  const logged = [];
  const app = { exit: (c) => { exitCode = c; } };
  const log = { log: (m) => logged.push(m), error: (m) => logged.push(m) };
  await runSmokeAndExit({
    app,
    log,
    importSharp: async () => fakeSharpModule({ format: 'png', width: 4, height: 4 }),
  });
  assert.equal(exitCode, 0);
  assert.ok(logged.some((m) => String(m).includes(SMOKE_OK)), 'logs the OK sentinel');
});

test('runSmokeAndExit exits 1 and logs the FAIL sentinel on failure', async () => {
  let exitCode = null;
  const logged = [];
  const app = { exit: (c) => { exitCode = c; } };
  const log = { log: (m) => logged.push(m), error: (m) => logged.push(m) };
  await runSmokeAndExit({
    app,
    log,
    importSharp: async () => { throw new Error('boom'); },
  });
  assert.equal(exitCode, 1);
  assert.ok(logged.some((m) => String(m).includes(SMOKE_FAIL)), 'logs the FAIL sentinel');
});
