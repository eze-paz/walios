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

sandpie, Penguin's 12 that do not pass: build-pkg, jq-build (clang crash, below); busybox-fork-paths (/tmp small writes, below);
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

## Open

- **LLVM tools still crash sometimes** (strip wrapper 2 of 16, `sh -c cc` 0 of 6; was 1 of 3): "null function" in clang.wasm's
  constructors. Likely cause: the adapter's scratch page and its next pages are taken by growing the block at the program's first
  WASI call, and wasi-libc's allocator then takes everything from `__heap_base` to memory.size as its first heap, those pages
  included; the adapter's syscall buffers then overwrite live heap objects. Needs the adapter's scratch out of libc's range for WASI
  programs (a design change in wali-adapter.js / wasi.js, not done). Not confirmed: opening "/" (fd 3) at its first use instead of in
  fd_prestat_get gave 0 of 22 crashes on one page load and 9 of 22 on the next (every other strip run), which points at memory blocks
  reused between runs again; reverted.
- **/tmp small writes are slow since pg-mem-caps** (fs-opfs.js): past 256 KB each write() costs about 0.6 ms (/root, the disk
  image: about 0.12 ms). busybox awk writes a line per call: `awk '{print $1*2}' 50k lines > /tmp/x` 29 s, > /root/x 6 s,
  > /dev/null 0 s; sandpie's e2e-busybox-fork-paths passes its checks but runs past the 110 s cap. Not the journal commit
  (50 ms batches); not profiled further. `waliosTab({ tmp: false })` gives the old /tmp in RAM.
- sandpie's x11 tests (x11-agent, x11-display, x11-toolkits) read their package index from a Cloudflare CDN this PC cannot reach
  now (connect timeout): not runnable here on either engine.
- Differences kept (Linux's behaviour): tlswrap's last check expects walios's wording for a refused upstream; a tool run's stdio are
  pipes, not a tty (secret-files: ssh -G prints "Pseudo-terminal will not be allocated"); a name the host deleted can be seen for up to
  1 s (FUSE entry validity; opfs-listing-fresh's run 2).
