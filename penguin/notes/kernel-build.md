# Building Penguin's kernel (kernel-build, 2026-12-18)

## How low.land's kernel is built
- low.land is the site of **tombl/distro** (MIT; Nix flake). Its package `linux` (`distro/by-name/linux/package.nix`) pins
  **tombl/linux** (GPL-2.0, branch `wasm`) at `4e884b98` and builds it with `make defconfig; make vmlinux.wasm`
  (`arch/wasm/configs/defconfig`), `KBUILD_BUILD_USER=nixbld`, `KBUILD_BUILD_HOST=localhost`, version `#4e884b98`, date 2026-10-27.
  The published kernel's `/proc/version` says exactly that: `Linux version 7.1.5 (nixbld@localhost) (clang version 22.1.8, LLD 22.1.8) #4e884b98 SMP 2026-10-27`.
- Compiler: `llvm-toolchain-unwrapped`, clang/lld 22.1.8 from **tombl/llvm-project** (`6b04132`, branch wasm-linux: the
  `wasm32-unknown-linux-musl` target), built by Nix. It is **not** on `linuxwasm.cachix.org` for this pin: Actions builds it, 1 h 51 min,
  then keeps the Nix store in the Actions cache.
- Host library: the workspace packages `@lowland/kernel` (`packages/kernel`, = Penguin's `vendor/low/static/*/dist`) and
  `@lowland/bytes` (`bytes/`), built by the flake as `.#kernel` and `.#bytes`. low.land's `guest/` (`.#linux-guest`) needs the whole userland
  (musl, busybox, VM tests) and Penguin never loads it: left out.
- Pinned in `kernel-build/pin.env`: tombl/distro `d099b98` (2026-12-16), which pins the two above.

## What is here
- `kernel-build/build.sh <work dir>`: clones tombl/distro at the pin and runs Nix:
  1. `nix build .#linux`, then `--rebuild` (builds it again and fails if the bytes differ), and compares `vmlinux.wasm` with low.land's;
  2. `.#kernel`, `.#bytes`, each `.js` compared with low.land's copy;
  3. the same kernel with `penguin.config` appended to the defconfig (`overrideAttrs` + `postPatch`), its `.config` checked for every option;
  4. two packages `penguin-kernel-{stock,penguin}.tar.gz` = `static/<variant>-<sha8 of vmlinux>/{vmlinux.wasm,dist,bytes}`
     (the layout of `vendor/low`), reproducible tar; sizes into `report.md`.
- `kernel-build/penguin.config`: `LOCALVERSION=-penguin`, `INOTIFY_USER`, `DNOTIFY`, `FANOTIFY`, `SYSVIPC`, `FHANDLE`.
- `kernel-build/publish.mjs`: walios's Dropbox client (`build/farm/cdn/dropbox.mjs`), files at
  `/walios-pkgs/penguin-kernel/<sha8>/penguin-kernel-<variant>.tar.gz`, links and sha256 in `kernel-build/kernel.json`.
- `.github/workflows/penguin-kernel.yml`: on pushes to `penguin` / `pg-kernel-build` that change `kernel-build/` (or by hand).
  Runs `build.sh`, publishes when the secret `DBX_CRED` (the walios-pkgs app's `{app_key, refresh_token}` json) is set, and commits
  `kernel-build/report.md` (+ `kernel.json`) back to the branch, so the result can be read without Actions API rights.
- `fetch-bin.mjs kernel` / `kernel:stock`, and `setup-worktree.mjs` (`KERNEL=stock` for low.land's): the kernel package from Dropbox into `vendor/low/static/`.
- `kernel-build/t-kernel.sh`: inotifywait (walios's `inotify-tools`), System V semaphores and message queues (walios's perl, `IPC::Semaphore`, `IPC::Msg`, with fork), `ipcs`.

## Results
RESULTS

## Notes
- `.github/workflows/pkg-server.yml` runs on every push of every branch, so each push of this branch starts it too (5 min, read-only). It fails on
  branch `penguin` already (`penguin/` is not one of walios's root folders), and `kernel.json` names Dropbox links outside `package-index.json`.
  Both belong to the swap-in step.
- GPL-2.0: the published kernel is built from public sources pinned here (tombl/linux `4e884b98` + `penguin.config`).
- Git Bash rewrites `/usr/...` in environment variables: give `FILES=` guest paths without the leading slash.
