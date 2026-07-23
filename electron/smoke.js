// Packaged-app sharp smoke test (#87, ADR-0017).
//
// sharp (libvips) is the single native dependency in the packaged desktop app,
// and it runs in the main process only. Everything about shipping it is release
// blast radius: get the per-runner @img prebuild install (release.yml) or the
// asarUnpack patterns (electron-builder.yml) wrong and the app installs fine but
// crashes the first time the DM generates a Tile Pyramid.
//
// This module is that guard, reduced to its testable core. When the packaged
// main process starts with EMBERFORGE_SMOKE set, it calls runSmokeAndExit
// instead of booting the server/windows: it loads sharp out of
// app.asar.unpacked, runs one real libvips op, prints a sentinel, and exits
// 0/1. The pure runSharpSmoke takes an injectable importer so it is exercised
// under plain `node --test`; the real packaged run across all four release
// targets is driven by scripts/smoke/run-packaged.mjs in CI.

// Set by the CI smoke runner (and anyone reproducing it) to switch the packaged
// main process into smoke mode. Any non-empty value counts.
export const SMOKE_ENV = 'EMBERFORGE_SMOKE';

// Sentinels the CI runner greps for. A zero exit alone isn't trusted — the
// runner also requires SMOKE_OK in the output, so a silent early exit can't pass.
export const SMOKE_OK = 'EMBERFORGE_SMOKE_OK';
export const SMOKE_FAIL = 'EMBERFORGE_SMOKE_FAIL';

// Load sharp and run one real metadata op, proving libvips actually dlopen'd and
// executed. `sharp()` with no input never settles (it waits on a stream), so we
// synthesise a tiny image and read its metadata back — the create -> encode ->
// decode round-trip is what exercises the native lib. importSharp is injectable
// for tests; in production it's the dynamic import('sharp') the acceptance
// criterion names, resolved against the packaged (unpacked) native module.
export async function runSharpSmoke({ importSharp = () => import('sharp') } = {}) {
  const mod = await importSharp();
  const sharp = mod && mod.default ? mod.default : mod;
  const png = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
  const meta = await sharp(png).metadata();
  if (meta.format !== 'png' || meta.width !== 4 || meta.height !== 4) {
    throw new Error(`unexpected sharp metadata: ${JSON.stringify(meta)}`);
  }
  return meta;
}

// The main-process entry point: run the smoke, print the sentinel, and exit the
// Electron app with 0 (loaded + ran) or 1 (couldn't). `app` and `log` are
// injected so this is unit-testable without Electron.
export async function runSmokeAndExit({ app, log = console, importSharp } = {}) {
  try {
    const meta = await runSharpSmoke({ importSharp });
    log.log(`${SMOKE_OK} ${meta.width}x${meta.height} ${meta.format}`);
    app.exit(0);
  } catch (err) {
    log.error(`${SMOKE_FAIL} ${err && err.message ? err.message : err}`);
    app.exit(1);
  }
}
