# Penguin as a swap-in for walios's kernel (2026-12-18)

Goal (owner): Penguin becomes a walios branch, matches walios in function, and drops in without any change to sandpie.

## The line to swap at
sandpie never imports the kernel's code: it loads its own `modules/walios-backend.js` and then starts workers by URL from
`/walios/kernel/`: `wali-worker.js` (one per conversation, plus `sys:python` and `__files`), `opfs-worker.js` (files) and
`wisp-worker.js` (network), and talks to them by messages. So the swap-in is: **a new `kernel/wali-worker.js` that boots Linux
and answers the same messages**. `opfs-worker.js`, `wisp-worker.js` and walios-backend.js stay as they are. Penguin's guest side
talks to them through their existing SharedArrayBuffer protocols.

## What the new wali-worker.js must answer (from sandpie's side)
- In: `host-cfg`, `opfs-sab`, `wisp-sab`, `run`, `stdin`, `stdin-eof`, `killall`, `stopall`, `contall`, `add-pkg`, `mount-tar`,
  `hostcall-reply`, `vm-snapshot`, `disk-sync`, `fsop`, `listening`, `tcp-open`, `fbuf-open`.
- Out: `boot`, `out` {fd,s}, `exit` {code,ms,syscalls,procs}, `killed-all`, `stopped-all`/`contd-all` {parked,live,computing},
  `tar-mounted`, `vm-snapshot`, `disk-synced`, `fsop-r`, `listening`, `hostcall`, `bridge-dead`, `disk-*`, `stats`, `tcp-closed`.
- The `run` message: busybox `sh -c` script, `tars`, `blobs`, `links`, `manifest` + `packages.index`/`mirrors` (lazy wasm per command),
  `lazyTars`, `env`, `cwd`, `pty`, `autostart` (Xvfb), disk image options (`disk`, `diskStore`, `diskPrefix`, `diskWritable`,
  `diskAs`, `diskMigrate`, `diskCache`), `binds`, `opfsHidden`, `opfsWritable`.

## Gaps, by area
1. **Worker and runs.** Today Penguin boots from a test page with its own initramfs. Needed: boot inside `wali-worker.js`,
   keep the machine across runs of one conversation, start each `run` as a new process, stdout/stderr as `out`, exit codes,
   stop/continue/kill all, `stats`.
2. **Files.** Penguin has its own browser storage, ext4 disk and remote store. Needed: `/root` through walios's OPFS SAB
   protocol (opcodes READDIR..APPEND) to the unchanged `opfs-worker.js` or sandpie's `walios-pc-fs.js`; `/root/sandpie` delete
   protection, `privateDirs` 0600, `opfsHidden`, `opfsWritable` (EROFS), `binds`, `/files` link, EDQUOT on the download
   budget, `bridge-dead`. walios's disk image (`.walios-image/a.img`, `b.img`, `migrated.json`), which sandpie reads itself:
   the same format. `vm-snapshot` tar (`/tmp`, `/usr/local`, `/opt`) with its package records; `fsop`; `disk-sync`.
3. **Packages.** Penguin unpacks packages into its test image; 53 of 60 tried work. Needed: `#!wali-manifest` stubs, wasm
   fetched on first exec from the index and mirrors, `lazyTars`, `add-pkg`, `mount-tar`, `apk add` through the `pkg` host call,
   blink (x86), node, clang, and walios's ~1,300 packages run by `tests/farm`. Programs looked for in `/bin` (Xvfb: `/bin/xkbcomp`).
4. **Host calls.** `/dev/hostcall` (one JSON line in, the reply on the same file): `mount` (Python import miss), `pkg`, `port`,
   `soffice`, `dbx`, `memlog`, `web`, `projects`, `look`, `page`, `edit`. Secrets as env vars, ssh keys in `/etc/ssh`.
5. **Network.** Penguin has its own WISP relay client. Needed: the guest's sockets through `wisp-worker.js`'s SAB (opcodes and
   readiness tail), DNS as walios does it.
6. **Page to guest and X11.** `listening`, `tcp-open` (a MessagePort that becomes a guest `accept()`), `fbuf-open` (Xvfb's
   `/tmp/Xvfb_screen0` given to the page as shared memory), Xvfb started on the first client. X11 itself works (Xvfb, twm,
   xeyes in all three browsers, 2026-12-18). XFCE: not tried; needs inotify.
7. **Kernel options.** inotify, System V semaphores and messages are missing (XFCE, 21 + 12 programs). A kernel build, on
   walios's GitHub Actions on the branch.
8. **Several kernels per tab.** sandpie starts one kernel per conversation. Each Penguin machine reserves 4 GB of shared
   memory and boots its own Linux (213 to 807 ms to first output on the Mac). Not measured with several at once.
9. **Speed.** bench.py on the Mac, ms: Penguin 284 / 312 / 266 (WebKit / Firefox / Chromium), walios 222 / 277 / 251.

## Proof that it is a swap-in
sandpie's own suite, unchanged, with Penguin's `kernel/` served at `/walios/kernel/`: `tests/walios/run-e2e.mjs` (64 tests)
and the desktop app's 5 walios tests. Plus walios's `tests/farm` (every package), `tests/e2e` and pjdfstest. Today none of this has run.
