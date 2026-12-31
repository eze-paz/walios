# Build farm on GitHub Actions

Cross-compiles Alpine aports to `wasm32-wali` on free GitHub runners, and keeps the
results in this repo's `prototypes` release. Each run plans and builds once and publishes once.

- **Run it:** Actions → **farm** → Run workflow. Or commit a change to
  `build/farm/request.json` on `main`; it takes the same keys as the inputs below. That way a
  token without Actions rights can still start a run.
- **Inputs:**
  - `pkgs`: a list of packages to build.
  - `sample`: a random N from the `catalog` in `package-index.json`, used when `pkgs` is empty.
  - `all`: build the whole catalog.
  - `chunk`: packages per job.

## Pieces

- **`toolchain.sh`:** sets up the toolchain from upstream LLVM 22.1.3 release binaries plus
  `wali-sysroot.tar.gz` from release `pkgs-2026-10-31`. These are the same compiler and libc
  that Walios's own CPython is built with. `wali-cc`/`wali-c++` add every flag a Walios
  guest needs. CI caches the result.
- **`plan.js`:** works out the package set and its build order.
  - **Dependencies:** each package's dependency closure comes from its APKBUILD
    (`depends` + `makedepends`, minus build tools).
  - **Waves:** packages are grouped into up to 8 dependency waves.
  - **Chunks:** each wave is split into chunks of `CHUNK` packages per matrix job. A
    wave stays at or under 256 jobs, and at most 20 run at once.
- **`build-one.sh`:** builds one aport.
  - **Build:** it runs the recipe's own `prepare`/`build`/`package` with the WALI toolchain
    injected, plus the gnulib no-signals overlay.
  - **Smoke test:** the main executable must run `--version` on `tests/host/host.js` without
    trapping.
  - **Outputs:** a result row, the `.wasm`, and an `.overlay.tar.gz` of what it installed.
- **`make-index.js`:** writes the published package index, `index.json`. For each package
  it records version, kind, file, size and sha256, plus the failures and their reasons.
- **`publish-run.mjs`:** keeps a run in the `prototypes` release (`cdn/releases.mjs`): its index,
  packages, overlays and logs, a file or a few each. **`cdn/get.sh <run> <file> <out>`** fetches one.

## Waves and libraries

A library built in wave N reaches waves after N as an artifact. Its `usr/` overlay is
unpacked into each later job's `-I`/`-L` path. Cycles are broken, and chains deeper than
8 are folded into the last wave, so a few late packages may miss a dependency and fail.
Rerun those with `pkgs`.

## What the build environment provides

- **The abuild environment recipes expect:** `CARCH=wasm32`, `CHOST`, `CTARGET`, and the
  helper functions (`msg`, `update_config_sub`, `amove`, `default_prepare` and the rest).
  `package()` runs under fakeroot.
- **Static libraries only:** a `-shared` link becomes a static archive under the `.so`
  name, with a `.a` sibling.
- **Cross builds for meson and cmake:** `abuild-meson` and `CMAKE_TOOLCHAIN_FILE` point
  them at the WALI toolchain.
- **C++:** libc++, libc++abi and libunwind, plus the `__cpp_exception` tag.
- **Linux UAPI headers:** these come from release `toolchain-2026-10-31`.
- **Packages that aren't built to wasm:** `noarch` packages are still packaged, because
  their headers and `.pc` files reach dependents through the overlay, but they're listed
  as skipped.
- **Go and Rust:** built with the Go port (`build/compiler/go/`) and with Rust for Walios, both in the toolchain.

## Consuming it

Each run has a tag, `farm-YYYY-MM-DD-<run>`, but no release of its own. It is in the
`prototypes` release: `<tag>.index.json` maps each package name to its file, and the files are in
`<tag>.packages.tar.gz`. `build/farm/cdn/dropbox-mirror.mjs <tag>` makes them the packages Walios
installs: it copies them to the package server, Dropbox, and lists them in `package-index.json`;
`mirrors.yml` then adds them to the stable releases.
