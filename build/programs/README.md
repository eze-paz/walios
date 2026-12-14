# build/programs/: programs built by their own script

One folder per program that walios builds outside the farm: the ones every walios starts
with (busybox, CPython, lua, perl, git, the root filesystem) and a few tools (openssh, jq,
tlswrap, ocrtools, pdftools, port-kit, blink). For busybox, lua, perl and CPython, each `*/build.sh` builds from the network and the farm
toolchain (`build/compiler/toolchain.sh`); `WALI_ABI=ilp32` builds for the walios ILP32 ABI
(32-bit long), the default for WALI's own (64-bit long).

`.github/workflows/runtimes.yml` runs them on GitHub runners and publishes a
`runtimes-<abi>-<date>-<run>` release; committing `build/programs/request.json` (`{"abi": ..., "only": ...}`)
starts a run. They are maintained here.

`cpython/` builds the served `python_cxx.wasm` (`?v=14` in kernel/walios-backend.js). Older recipes are in git
history; `"cpython_dir"` in `request.json` can point a run at another recipe directory.
