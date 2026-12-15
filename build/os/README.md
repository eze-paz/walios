# build/os/: what walios is made of before any package is added

One folder per program that walios builds with its own script, outside the farm:

- the base every walios starts with: `busybox/`, `cpython/`, `lua/`, `perl/`, `rootfs/`
  (`pyc/` and `python-shims/` repack the Python bundles; `libc-closure.js` is a helper of the lua, perl and cpython builds);
- walios's own programs: `tlswrap/` (its source is here) and `blink/` (the x86 emulator);
- no hand recipe for anything the farm builds is left. (git, jq, oniguruma, openssh, poppler, qpdf,
  mupdf and tesseract are the farm's now; OpenSSL is the sysroot's, build/compiler/sysroot32; tesseract's models stay the tesseract-data package of ocrtools-2026-11-09-5; git's test
  helpers are built by tests/git/helpers.sh.)

For busybox, lua, perl and CPython, each `*/build.sh` builds from the network and the farm
toolchain (`build/compiler/toolchain.sh`); `WALI_ABI=ilp32` builds for the walios ILP32 ABI
(32-bit long), the default for WALI's own (64-bit long).

`.github/workflows/runtimes.yml` runs them on GitHub runners and publishes a
`runtimes-<abi>-<date>-<run>` release; committing `build/os/request.json` (`{"abi": ..., "only": ...}`)
starts a run. They are maintained here.

`cpython/` builds the served `python_cxx.wasm` (`?v=14` in kernel/walios-backend.js). Older recipes are in git
history; `"cpython_dir"` in `request.json` can point a run at another recipe directory.
