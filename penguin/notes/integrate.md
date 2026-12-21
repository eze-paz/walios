# pg-integrate: Penguin's branches together, checked, and sandpie's suite through Penguin (2026-12-20)

Branch `pg-integrate` (walios). Merged in order: pg-fix, pg-core-test, pg-launch, pg-suites, pg-mem-attr, then walios `main`, then
pg-mem-caps (pushed later the same day; one conflict in `fs-worker.js`, both sides kept). Not merged: pg-shared-libs, pg-look, pg-chromium.
Kernel: `penguin-kernel-19` (kernel.json), all four patches and both config changes, built on Actions, on Dropbox.

sandpie: worktree `sandpie-penguin-test`, branch `penguin-switch-test`: the one-line switch in `modules/sandpie-worker.js`
(`importScripts(WALIOS_BASE + '../penguin/kernel/tab.js')` and `PenguinTab.kernel(...)` where the JS kernel's worker was made).
Nothing else in sandpie changed. Its `walios/` is a junction to this worktree (gitignored).

## Results on the final code (821ee07)

| suite | Penguin | walios's JS kernel | branch's own |
|---|---|---|---|
| farm e2e (Actions run 50655784929) | 1298 / 1670 | 1284 / 1670 | pg-suites run 5: 1298 |
| node test/parallel | 2296 pass, 242 skip, 909 fail, 129 timeout (3576 ran) | 1771 pass (2766 ran) | run 6: 2335 pass (3254 ran) |
| pjdfstest /root (opfs) | 8767 ok, 3 not ok | 8767 ok, 3 not ok | |
| sandpie suite (67 tests, this PC, headless Chromium) | 44 pass, 9 fail, 3 timeout, 11 skip | 53 pass, 2 fail, 1 timeout, 11 skip | |
| full check, 3 browsers (Mac queue) | t-fork 18, mods 15, stop 13, t-start 16, t-core 28, t-idlemem 12, t-pyrw 13, git filter 5 in each | | same |

node: where both runs ran a test, 5 passed in run 6 and not now, 6 the other way; 32 of run 6's passes have no result now: two
shard pages hung (`NT-HUNG page did not answer`, `NT-TIMEOUT page still running after 1500 s`) and their remaining tests did not run.

sandpie, Penguin's 12 that do not pass: build-pkg, jq-build (clang crash, fixed on pg-two-bugs below); busybox-fork-paths (/tmp small writes, fixed on pg-two-bugs below);
posix-kernel and vfs-kernel-conformance (ENOSPC writing a 2.2 GB file: this PC's disk had 1.8 GB free; both passed earlier the same
day, 42/0 and 21/0); x11-agent, x11-display, x11-toolkits (their index is on a CDN this PC cannot reach); port (times out on walios too);
tlswrap, secret-files, opfs-listing-fresh (differences kept, below).

## Fixes made here (walios code, all in `penguin/`)

| what failed | cause | fix |
|---|---|---|
| tlswrap, wget-https | walios's TLS-by-the-relay socket mark (setsockopt level 0x5457) was ignored | the mark travels as the connection's TOS; the router opens it as TLS on WISP |
| opfs-dir-cache, opfs-listing-fresh | Linux kept listings of the bridge (OPENDIR not answered: FOPEN_CACHE_DIR) | bridge answers OPENDIR without CACHE_DIR |
| multi-folder-browser | writes in a read-only folder of a multi-folder chat went through | image files know their path; fenced |
| bridge-shared(2) | an open file another tab rewrote kept its old size | the listing's size once newer than the open, for a file this kernel did not write |
| bridge-stall | one stalled bridge held up every conversation | each conversation's bridge in a worker of its own (`fs-walios-bridge-worker.js`) |
| posix-kernel, git-locks | flock / fcntl locks did not hold across tabs | FUSE POSIX_LOCKS + FLOCK_LOCKS; the lock table in `fs-fuse.js`, level changes sent to walios's OPFS lock |
| /proc/pid/cmdline | zeros | loadArgs keeps the argument strings |
| cc in sandpie (no /sysroot/lib) | a package after a conversation wrote into its folder was skipped | the folder is the overlay's top lower layer |
| boot-smoke (PIL after numpy) | on a remount `mnt.sh free()` dropped the conversation's own files (sitecustomize.py, the import hook); lib/ listings were kept by Linux | remount judges the folder as the first time; `pkg-fs.js` answers OPENDIR (lib/ not cached) |
| missing-tools (`apk add cpio`) | a package's program replaced busybox's applet only if it was a symlink; the applets are hard links | `-ef busybox` in the conversation's /bin |
| signals T7 | a program linked without --export-table: no table export, handler call failed | table exported at load (wali-adapter `exportTable`, to-block for converted programs), as walios does |
| exec-path, jq-build, build-pkg, cc-autotools (random) | clang/llvm tools crashed in a reused block: a new instance kept its first limit | `blk.g = blk.l = -1` before sync on attach; adapter takes no spare room for a WASI program |
| image-splash (304 files of 300), and /root in the bridge layout | pg-mem-caps' /tmp folder (.penguin-tmp) and the kept lazy tars (penguin-lazy) were at the root of browser storage, which is walios's workspace | both inside walios's own folder (`.walios-image/penguin-tmp`, `.walios-image/penguin-lazy`) |
| suspend-resume (14 of 15 ticks) | fs-opfs.js (/tmp since pg-mem-caps) read a file through a File snapshot taken before an append through its handle | `using()` drops the snapshot (`[other]` commit) |
| farm (Actions run 50633268669: 1002 / 1670) | perl and python packages lost their files (the lazy-package bug above) | same fix; run 50646494020: Penguin 1133, walios 1139 of 1201 ran |

## Fixed on branch pg-two-bugs (from pg-integrate dc81cc4)

### clang / llvm-strip "null function" (commit e1da6e6)

Cause: to-passive.js gives a program with active data segments (clang.wasm) a start function that copies its data once per memory,
guarded by a flag word at **address 16**. clang's data starts at 8 MB with its stack below it, so for clang everything under 8 MB is
"stack". The chain: clang runs in a block and sets the flag; the block becomes a spare with a prepared clang instance; a busybox fork
child is placed there (a fork copy leaves out the parent's dead stack below `(sp-1024)&~4095`, so clang's flag stays); the child
retires and `wipe(u, top)` clears from `top` up and only the 1 MB chunks below `top` until an empty one, so address 16 stays 1; the
next clang exec into that spare sees the flag, skips copying its data, and its constructors call through a zero vtable entry.
Debug logs showed every crashing instance starting with the flag already 1. The earlier guess (adapter scratch inside libc's heap)
was not the cause; its change (06b1c38) was left in place.

Fix (fast.js, patch-fast.mjs): `wipe` always zeroes the first `LOW` = 64 bytes, and every fork copy that leaves out the dead stack
still copies those 64 bytes from the parent.

Reproducer: `t-cc-loop.sh` through `t-shrun.mjs` (`node -r ./pw-159.cjs t-shrun.mjs "N=300; $(cat t-cc-loop.sh)"`): each turn runs
`clang-22 -c /tmp/a.c`, copies the object and runs `strip` on it. It calls clang-22 and the strip wrapper directly, because the Mac's
shared `walios-layout` has an older `cc` wrapper that passes -cc1 arguments this clang refuses.

| browser (Mac) | before: bad of 60 | after: bad of 300 (time) |
|---|---|---|
| Chromium | 38 | 0 (56 s) |
| Firefox | 10 | 0 (59 s) |
| WebKit | 6 | 0 (53 s) |

### /tmp small writes slow (commit ce73ad2)

Cause: the images device (both /tmp and, in a terminal run, /root) has no FUSE writeback, so each write() is one request to the
host. The disk image (/root) answers it in JS memory; fs-opfs.js (/tmp) made one OPFS `SyncAccessHandle.write` per request. That call
alone costs, for 40,000 writes of 6 bytes: Chromium 3,354 ms, Firefox 1,170 ms, WebKit 61 ms.

Fix (fs-opfs.js): small writes are gathered. A write of at most 16 KB into an open file goes into that file's 64 KB buffer when it
follows the last one; the small-file log gathers its appends in one buffer. The buffers are written before anything that reads or
changes the file another way (read, truncate, fallocate, fsync, close, the save timer), before each journal commit, and on
syncfs / destroy. /tmp stays on disk.

Measure: `t-tmpwrite.sh` (`KIND=terminal TIMING=1 node -r ./pw-159.cjs t-shrun.mjs "$(cat t-tmpwrite.sh)"`): busybox awk writes
50,000 lines (one write each) to a new file and appending to a file over 256 KB, in /tmp and in /root, three turns, then cmp checks
the bytes (294,450 and 594,450, also after sync). `KIND=terminal` makes /root the disk image (as in a walios terminal); with the tool
kind /root is the bridge, which took 10–11 s for both in Chromium. Seconds, best of 3, new file / append:

| browser (Mac) | /tmp before | /root before | /tmp after | /root after |
|---|---|---|---|---|
| Chromium | 6.92 / 6.85 | 1.32 / 1.22 | 1.29 / 1.37 | 1.25 / 1.26 |
| Firefox | 3.44 / 3.37 | 1.99 / 1.96 | 1.88 / 1.87 | 2.00 / 2.03 |
| WebKit | 1.55 / 1.62 | 1.47 / 1.45 | 1.49 / 1.57 | 1.39 / 1.39 |

Two more Chromium runs after: /tmp best 1.29 and 1.30, /root 1.25 both times. What is left is one FUSE round trip per write for both;
FUSE writeback for /tmp would need it on a device of its own (not done). t-fs-model.mjs (this PC, Node): 300 rounds, 12,000
operations, 300 tab deaths, 0 failures; FOLD=1 200 rounds and MOVES=1 200 rounds, 0 failures.

Full check on ce73ad2 (Mac queue, BLOCKS=4095), the same in Chromium, Firefox and WebKit: t-fork 18 ok, mods 15 ok, stop 13 ok,
t-start 16 ok, t-idlemem 11 ok 0 fails (the table above says 12 for the integrate run; nothing failed or was left out in these
logs), t-pyrw 13 of 13, t-tmpmem 13 ok 0 fails. t-core and the git filter were not run. sandpie's suite was not run again.

## Open

- sandpie's x11 tests (x11-agent, x11-display, x11-toolkits) read their package index from a Cloudflare CDN this PC cannot reach
  now (connect timeout): not runnable here on either engine.
- Differences kept (Linux's behaviour): tlswrap's last check expects walios's wording for a refused upstream; a tool run's stdio are
  pipes, not a tty (secret-files: ssh -G prints "Pseudo-terminal will not be allocated"); a name the host deleted can be seen for up to
  1 s (FUSE entry validity; opfs-listing-fresh's run 2).
