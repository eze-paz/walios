# build/os/: what walios is made of before any package is added

One folder per program that walios builds with its own script, outside the farm:

- the base every walios starts with: `busybox/`, `cpython/`, `lua/`, `perl/`, `rootfs/`
  (`pyc/` and `python-shims/` repack the Python bundles; `libc-closure.js` is a helper of the lua and perl builds);
- walios's own programs: `tlswrap/` (its source is here) and `blink/` (the x86 emulator);
- hand recipes for programs the farm also builds, kept until walios serves the farm build:
  `oniguruma/`, `openssl/`, `pdftools/` (mupdf only: poppler and qpdf are the farm's). (git, jq, openssh and
  tesseract are the farm's now; tesseract's models stay the tesseract-data package of ocrtools-2026-11-09-5; git's test
  helpers are built by tests/git/helpers.sh.)

For busybox, lua, perl and CPython, each `*/build.sh` builds from the network and the farm
toolchain (`build/compiler/toolchain.sh`); `WALI_ABI=ilp32` builds for the walios ILP32 ABI
(32-bit long), the default for WALI's own (64-bit long).

`.github/workflows/runtimes.yml` runs them on GitHub runners and publishes a
`runtimes-<abi>-<date>-<run>` release; committing `build/os/request.json` (`{"abi": ..., "only": ...}`)
starts a run. They are maintained here.

`cpython/` builds the served `python_cxx.wasm` (`?v=14` in kernel/walios-backend.js). Older recipes are in git
history; `"cpython_dir"` in `request.json` can point a run at another recipe directory.
