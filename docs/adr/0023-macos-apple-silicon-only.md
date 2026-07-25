# macOS ships Apple Silicon only; the Intel Mac build is dropped until someone asks for it

The release matrix drops the `mac-dmg-x64` leg. macOS ships a single **arm64**
DMG built on `macos-14`; Linux (AppImage x64) and Windows (NSIS x64) are
unchanged. There is no Intel Mac artifact, and the generated release notes say so
explicitly rather than leaving Intel users to infer it from a missing link.

**Why: the leg did not merely cost time, it blocked releases entirely.** Intel
DMGs need an Intel macOS runner, which means `macos-13` — a runner image GitHub
is retiring. Across three consecutive `v0.1.0` runs it never once picked up a
runner, sitting queued for 30+ minutes while the other three legs finished in
under three. Because the `release` job declares `needs: build`, it waits for
*every* matrix leg, so a starved `macos-13` does not degrade the release to three
platforms — it prevents the GitHub Release from being created at all. Two
otherwise-complete releases were held hostage that way. A leg that reliably fails
to schedule is worse than an absent one: it converts a runner-availability
problem into a total release outage, and it does so silently, because a queued
job looks like a slow job.

**The alternatives, and why not now.** *Cross-building x64 on the `macos-14`
arm64 runner* is the option that actually preserves Intel support:
electron-builder downloads the target-arch Electron, so `--mac dmg --x64` on an
arm64 host packages fine. Two things in this pipeline resist it. The per-runner
`sharp` prebuild install (ADR-0017, #87) deliberately installs
`@img/sharp-darwin-x64` for *this runner's* platform, and npm skips optional
packages whose `os`/`cpu` do not match the host, so the install would need
forcing. And the packaged-app smoke test runs the real x64 binary, which an arm64
runner cannot execute without Rosetta — so the leg would either lose its smoke
test, which is the guard that stops a broken native module reaching R2, or gain a
Rosetta dependency on a runner image that does not promise one. Neither is a
line-item change, and neither is worth doing speculatively. *Decoupling `release`
from the Mac x64 leg* (via `if: always()` plus per-leg tolerance) fixes the
outage without dropping the artifact, but it makes a partial release look like a
complete one — the notes would silently omit whatever leg failed. Rejected for
now on the same grounds as the size decisions in ADR-0016: prefer the honest,
smaller thing.

**Consequences.** Intel Mac users get nothing — not a degraded build, nothing.
This is a real capability drop, taken deliberately and reversibly: EmberForge
Lite is a single-DM desktop tool distributed privately over signed R2 URLs, not a
public download, so the affected population is known and small, and "if people
want it, we'll do it" is a viable posture in a way it would not be for a public
release. Restoring it means either waiting for a supported Intel runner image or
doing the cross-build work above — the sharp install and the smoke test are the
two places that need attention, and this ADR exists so that whoever picks it up
does not have to rediscover which. The Apple Silicon build itself is unaffected,
including the ad-hoc signing of ADR-0022.

**Amends ADR-0016**, which specified the matrix as `ubuntu`→AppImage x64,
`windows`→NSIS x64, `macos-14`→arm64 DMG, `macos-13`→x64 DMG. The last of those
is withdrawn; everything else about the packaging, publishing and R2 model
stands.
