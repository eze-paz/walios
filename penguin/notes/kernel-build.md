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
Actions runs 50475873837 to 50482521256 (ubuntu-24.04, x86_64, 4 CPUs). Full output in `kernel-build/report.md`.

- **low.land's kernel reproduced exactly.** The rebuilt `vmlinux.wasm` has the published sha256 `d3200c36…`. `nix build --rebuild` built it a second time and got the same bytes.
  All 22 host `.js` files (`dist/`, `bytes/`) are identical to low.land's.
- Build time: the stock kernel takes 155 s and the Penguin kernel 142 s. tombl's clang took 1 h 51 min once and now comes from the Actions cache. A whole run takes about 13 min.
- Penguin's kernel: `Linux version 7.1.5-penguin … #4e884b98`, sha256 `7b4bd011…`. Each option in `penguin.config` is `=y` in its `.config`.

| bytes | vmlinux.wasm | gzip -9 | brotli -q 11 | package .tar.gz |
|---|---:|---:|---:|---:|
| low.land's (stock) | 6,279,105 | 2,130,349 | 1,697,319 | 2,187,118 |
| Penguin's | 6,379,197 | 2,168,814 | 1,725,818 | 2,225,801 |

Penguin in Node on the runner, `BLOCKS=4095`, with walios's unmodified busybox, inotify-tools and perl (`kernel-build/test.sh`):

| check | stock | penguin |
|---|---|---|
| `kernel-build/t-kernel.sh`: inotifywait -m, inotifywait -t, semaphores, messages, ipcs | 0 of 5 (all ENOSYS) | 5 of 5 |
| `t-fork.sh` | 18 of 18 | 18 of 18 |
| `t-start.sh` | 16 of 16 | 16 of 16 |

Boot time: run-node with a one-line script, which covers compiling the kernel, booting, init and power-off. Best of 7 rounds, the two kernels taking turns, in four runs, in ms:
stock 1,745 / 1,190 / 1,149 / 1,293; penguin 1,573 / 1,162 / 1,163 / 1,383. The kernel's uptime when init starts: stock 0.71 / 0.46 / 0.44 / 0.52 s,
penguin 0.66 / 0.44 / 0.42 / 0.54 s. The difference between the two kernels is smaller than the run-to-run noise.

The adapter needed one change for System V (commit `[other] wali-adapter.js`). Linux (32-bit) fills `msqid64_ds` and `semid64_ds` with each time split into two
32-bit halves and `seq` as a short. walios's libc expects 64-bit times and `long`s of L bytes. Before the change, perl read `msg_qnum` from the `msg_qbytes` field (16384), and it saw `sem_nsems` = 0,
so `SETALL` set nothing and the next `semop` blocked. `msgctl` and `semctl` now translate IPC_STAT, MSG_STAT, SEM_STAT(_ANY) and IPC_SET. Checked with ilp32 programs only (perl).

Not run: the full check of `CLAUDE.md` on the Penguin kernel (`mods.py`, `stop.sh`, Chromium, Firefox, WebKit). The Mac runners can only get this kernel from
Dropbox, and it is not published yet (below). With the adapter change on low.land's kernel, `t-fork.sh` passes 18 of 18 on the Mac (Node).

## Publishing: waiting for the Dropbox secret
No workflow of walios uses a Dropbox credential today, and the repository has no secret `DBX_CRED`. Every run reports "not published".
To publish, add the walios-pkgs app's credential json (`{ "app_key": …, "refresh_token": … }`, the file `DBX_CRED` names for `build/farm/cdn/publish.mjs`)
as the Actions secret `DBX_CRED` of eze-paz/walios. Then start a run: push a change to `penguin/kernel-build/` (for example `request`) or run the workflow by hand.
The run uploads both packages and commits `kernel-build/kernel.json`. After that, `node setup-worktree.mjs` takes the Penguin kernel (`KERNEL=stock` gives low.land's).
Until then it falls back to the low.land copy in `$PENGUIN_ASSETS`. The packages of every run are also an Actions artifact (`penguin-kernel`, 14 days).

## Notes
- `.github/workflows/pkg-server.yml` runs on every push of every branch, so each push of this branch starts it too (5 min, read-only). It fails on
  branch `penguin` already (`penguin/` is not one of walios's root folders), and `kernel.json` names Dropbox links outside `package-index.json`.
  Both belong to the swap-in step.
- GPL-2.0: the published kernel is built from public sources pinned here (tombl/linux `4e884b98` + `penguin.config`).
- Git Bash rewrites `/usr/...` in environment variables: give `FILES=` guest paths without the leading slash.
