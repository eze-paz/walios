# walios's own test suites on Penguin and on walios (pg-suites, 2026-12-20)

Branch `pg-suites`. walios's suites run unchanged; only the kernel folder they serve differs: walios's `kernel/`, or Penguin's
(`suites/setup.mjs`: Penguin's `kernel/wali-worker.js` swap-in with what it loads, laid out the way walios's tests serve `kernel/`).
Both engines run in the same GitHub Actions run, headless Chromium, same farm release, same runtimes, same cases, same judge.

- CI: `.github/workflows/penguin-suites.yml`, started by a push of `suites/request.json`; results are committed back to
  `suites/results/` (`report.md`, `farm-<engine>.json` from walios's `merge.mjs`, `pjd-<engine>-<place>.json`, logs).
  `request.json`: `engines`, `shards`, `only` (a few packages), `pjd` (places), `pjdSuites`, `kernelUrl` (a kernel release not on Dropbox yet).
- Mac: `node suites/prep-mac.mjs` once on the PC, then `node -r ./pw-159.cjs t-suites.mjs farm --only a,b` / `pjd --place opfs --suites link/00` /
  `sh '<script>'` (one run message as run.mjs builds it). `KERNEL_DIR=bin/t/wkernel` (a copy of walios's `kernel/`) runs walios instead.

## Results

Farm e2e, every package of the farm release (1,670 in the catalog, 1,364 built and run), GitHub Actions, 12 shards per engine:

| run | walios | Penguin |
|---|---|---|
| baseline (50563497997, before any fix) | 1284 / 1670 | 1002 / 1670 |
| run 2 (50567817872: package and EFAULT fixes) | 1282 / 1670 | 1297 / 1670 |
| run 3 (50572385864: all fixes, kernel `penguin-kernel-15`; `suites/results/` at 159523f) | 1279 / 1670 | 1298 / 1670 |
| run 5 (50581601254: + toBlock table, node threads, folder times and link count; at adc19f0) | **1285 / 1670** | **1298 / 1670** |

Run 3, pass in walios and not in Penguin (8): `iptables`, `iputils`, `ipvsadm`, `libnl3`, `pinentry`, `smartmontools` (Penguin acts as
Linux, below); `perl-encode-hanextra` (fixed after run 3: toBlock table; run 4 re-ran it: pass on both); `xmltoman` (`Couldn't open --version`;
run 4 re-ran it: fails on both engines, as it does on the Mac). Pass in Penguin and not in walios (27): 25 of them walios's
`hush: fork: Resource temporarily unavailable` (walios's kernel under CI load; walios's own list changes run to run: 1284, 1282, 1279),
`py3-html5lib` (walios: trap, function signature mismatch), `x265`. Fail in both: 58.

pjdfstest (238 files; Linux: RAM 8770/0, FUSE 8576/213), ok / not ok:

| place | walios run 3 | Penguin baseline | Penguin run 3 |
|---|---|---|---|
| /tmp (ram) | 8758 / 12 | 8749 / 21 | 8769 / 1 |
| /root (walios's OPFS bridge / Penguin's files plug) | 8658 / 14 (2 files did not finish) | 8584 / 189 | 8760 / 13 |
| FUSE (passthrough on /mnt/p) | 8576 / 213 | 0 (238 files did not finish) | 8574 / 215 |

Run 5, /root: Penguin 8767 / 3, walios 8767 / 3.

Penguin-only pjdfstest failures after run 3, and what became of them (Mac, Chromium): /root `utimensat/00` #9, `chown/00` (6), `open/00`
#43: fixed (a folder's atime and ctime; utimensat 122/122, chown/00 1253/1253, open/00 47/47). Left: `truncate/00` #15 on /tmp (ctime, seen in CI
only); FUSE `link/03` (12 not ok, walios 11: name length through the passthrough).

Full check before finishing (BLOCKS=4095; Chromium, Firefox, WebKit): `t-fork.sh` 18 ok, `mods.py` 15 ok, `stop.sh` 12 ok,
`t-start.sh` 16 ok in each.

## Fixes (all on `pg-suites`)

| what failed | cause | fix |
|---|---|---|
| Python modules (123 packages), Perl modules (164) | the interpreter's library (a lazy tar) went into the shared base after the conversation's overlay had looked up the folder (walios's sysconfig blob makes `/py/Lib` there first), so it never appeared ("No module named encodings", "Can't locate strict.pm") | `pkg-worker.js`: unused dentries are dropped after a tar is unpacked into the base |
| 8 programs named like a busybox applet (gzip, sed, iputils, e2fsprogs's chattr ...) | `/bin/<name>` stayed busybox's link; walios's `resolveExec` looks in the manifest first | `pkg-worker.js`: the run message's stubs replace applet links (not for names that are busybox itself) |
| pjdfstest: `chmod NULL`, `link NULL` ... (13 files, 20 checks per place) | address 0 is readable memory in a wasm program, so the kernel read an empty name: ENOENT, not EFAULT | `wali-adapter.js`: a NULL path pointer is EFAULT |
| pjdfstest on FUSE: no file ran | `fuse: reading device: Bad address`: `/dev/fuse` copies through pinned user pages, and on this no-MMU kernel a program's memory is in no VMA | `kernel-build/patches/fuse-bounce.patch`: a kernel page stands in for the user buffer when pinning fails; release `penguin-kernel-15` |
| pjdfstest on `/root`: hard links (link/00, unlink/00, rename/00, rename/23: 153 checks) | each name of a link was its own inode; special files could not be linked | `fs-walios-bridge.js`: the names of a link are one node (shared mode, owner, nlink), mode and owner set on every name, writes copied to the other names' files on close (walios's linkMirror), special files linkable |
| pjdfstest on `/root`: unlink/14 | a file unlinked while open gave EIO | `fs-walios-bridge.js`: it moves to a hidden name and is deleted when closed |
| perl-encode-hanextra | its `.so` has no function table; toBlock's side-module tick calls through table 0: `Compiling function #18 failed: table index 0 exceeds number of tables (0)` | `to-block.js`: a side module without a table imports the program's `env.__indirect_function_table` |
| pjdfstest on `/root`: utimensat/00, chown/00, open/00 (8 checks) | a folder's atime and ctime were its mtime | `fs-walios-bridge.js`: a folder keeps the atime and ctime set on it |
| node under `kernel/wali-worker.js` used alone (walios's tests) | node's worker is made by the machine's thread; only `machine-worker.js` (tab.js) knew how | `kernel/node-host.js`, imported by both (`[other]` commit) |
| node worker_threads (41 of the 67 node tests that passed on walios only) | the adapter answered node's `__wasm_thread_spawn` with ENOSYS | `wali-adapter.js` + `kernel/node-host.js`: a node thread is a node worker on node's memory whose calls a Linux thread of the process serves; the machine's thread starts it and carries node-thread messages (walios's threadSpawn, nodeThreadRoute). `patch-host.mjs` (`[other]`): a new thread's start message carries node's memory and control block. A finished thread makes no more calls. 45 of the 67 pass on the Mac |
| pjdfstest on `/root`: rename/24 (2 checks) | a folder's link count was always 2 | `fs-walios-bridge.js`: 2 plus its subfolders, from the folder's listing; rename 4857/4857 |
| the suites themselves | walios's test server serves `.mjs` as octet-stream (a module worker refuses it) | `suites/setup.mjs` serves Penguin's one `.mjs` page module as `.js` |

## Not fixed (Penguin acts as Linux; the farm's reference is the Node host's error)
`iputils` (ping runs; reference: `cap_get_proc: Function not implemented`), `pinentry` (mlock works; reference: `can't lock memory`), `iptables`,
`conntrack-tools` (netlink: EPROTONOSUPPORT here, ENOSYS on the Node host), `libnl3`, `smartmontools` (its version line names this kernel),
`ipvsadm` (no IPVS in the kernel). walios passes these by matching the Node host's errors.

## node's test suite (run 50576494597, `suites/results/` at 51e3386)
node v22.23.2's test/parallel (3,856 tests), walios's own runner (`kernel/node/node-suite/run-full.sh`: 4 lanes, 30 s a test) in
`tests/farm/harness.html`, 40 shards per engine, 1,500 s a shard. Penguin runs walios's node (`node-stub.wasm` + `node-proc-worker.js`)
with pg-fix's adapter (branch `pg-fix` fb00170, merged here).

| engine | pass | skip | fail | timeout | ran (of 3856) | shards not finished (of 40) |
|---|---|---|---|---|---|---|
| walios | 1809 | 194 | 750 | 78 | 2831 | 34 (20 page timeouts, 14 `worker error`: walios's kernel worker died) |
| Penguin | 2260 | 246 | 1015 | 117 | 3638 | 3 |

On the 2,727 tests both ran: walios 1736 pass + 188 skip, Penguin 1691 pass + 189 skip. Pass in walios only: 67, of which 41 are
worker_threads (`Worker thread could not be started (-38)`: the adapter answers node's `__wasm_thread_spawn` with ENOSYS), 14 timeouts,
2 EPIPE. Pass in Penguin only: 23 (8 walios timeouts, 3 walios `ProcExit` leaks, 2 walios `/proc/sys/kernel/hostname` ENOENT, ...).
Of the 911 tests only Penguin got to, 626 pass or skip. The full lists: `suites/results/report.md` at 51e3386.


Run 6 (50585811440, after worker_threads and the node-start fix; `suites/results/` at e25f304):

| engine | pass | skip | fail | timeout | ran (of 3856) | shards not finished (of 40) |
|---|---|---|---|---|---|---|
| walios | 1768 | 186 | 716 | 74 | 2744 | 33 |
| Penguin | **2335** | 246 | 936 | 121 | 3638 | 3 |

On the 2,704 tests both ran: walios 1743 pass + 184 skip, Penguin 1740 pass + 185 skip; pass on walios only 21, on Penguin only 19
(run 4: 67 and 23). No worker_threads test is among them. Run 5 had 4 Penguin shards end with 127: a node killed as it started trapped
(`getpid` inside the try that starts node's worker); fixed before run 6.

## Kernel and checks
- `penguin-kernel-15` is on Dropbox (`kernel-build/publish-box.sh penguin-kernel-15`, `kernel-build/kernel.json`: Penguin vmlinux 6d8c3363);
  `suites/setup.mjs` fetches it through kernel.json and it boots. Runs no longer need `kernelUrl`.
- `pkg-server` (`.github/workflows/pkg-server.yml`, every push of every branch) fails on pg-suites for three reasons:
  `tests/checks/check-layout.mjs` (a root folder `penguin/`) and `check-pkg-server.mjs` (`penguin/kernel-build/kernel.json` names
  Dropbox outside package-index.json) fail on branch `penguin` itself, as long as Penguin lives in `penguin/` with its own kernel.json;
  the third is this branch's `penguin/suites/pengd.wasm` (a binary in the repo). It goes once pengd.wasm is on the mirrors
  (`build/farm/cdn/publish.mjs`, which needs the Dropbox credential on the server) and setup.mjs fetches it from there.
