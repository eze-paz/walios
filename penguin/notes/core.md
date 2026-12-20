# Core: one Linux per tab behind walios's kernel messages (pg-core, 2026-12-18)

**Works in Chromium, Firefox and WebKit (Mac mini): one Linux boots once per tab, every conversation is a session of it with its own
`/root`, `/tmp` and processes, and a terminated conversation's processes end while the others keep running. 24 of 24 checks in each
browser, twice (`t-core.mjs`), driven with the messages a walios host sends.** Linux boots in 268 to 608 ms; a command in a conversation
that already ran one takes 4 to 9 ms.

## How a host gets one Linux per tab

A host (sandpie) makes one `new Worker('/walios/kernel/wali-worker.js?v=..')` per conversation and `terminate()`s it when the
conversation is dropped. A per-conversation worker cannot be the machine: terminating it ends every worker it started, and it has no
way to reach the other conversations' workers. So the machine belongs to the thread that lives for the tab: the worker that loaded
walios's `kernel/walios-backend.js` (sandpie: `importScripts` in its own worker). That thread starts one module worker,
`kernel/machine-worker.js`, which boots Linux; each conversation gets a `MessagePort` to it and an object that behaves like a Worker.

Two ways to hand that object to the host (both in `kernel/tab.js`):

| | change | how |
|---|---|---|
| **A, no change in the host** (proposed) | walios's `walios-backend.js` gets two lines when the Penguin kernel is chosen: `importScripts(<penguin>/kernel/tab.js); PenguinTab.patch();` | `self.Worker` becomes a function that returns `PenguinTab.kernel()` for a URL ending in `wali-worker.js` and a real Worker for every other URL |
| B, one line in the host | sandpie `modules/sandpie-worker.js:5491`: `const w = WB.kernel ? WB.kernel() : new Worker(...)`, with `WB.kernel = PenguinTab.kernel` | explicit; nothing global is replaced |

Risks of A, checked against sandpie's code (read only):
- Every `new Worker` in that worker goes through the function. Only `wali-worker.js` URLs change; `opfs-worker.js` and `wisp-worker.js`
  stay real Workers (sandpie also reassigns `terminate` on the wisp worker, which still works).
- The object is not `instanceof Worker`; sandpie never checks that (no `instanceof Worker` in `modules/`).
- `onerror` gets a synthetic `ErrorEvent` when the machine stops; the host then drops the conversation and the next one boots a new Linux.
- `terminate()` returns at once, but the conversation's processes die within about 300 ms, not instantly.
- Conversations are namespaces of one kernel, not separate kernels: they share `/proc` (each sees and, as root, could kill the others'
  processes), loopback ports, the network and the CPUs.
- `walios-backend.js` is also loaded by pages with `<script>` (no `importScripts`); there the patch must come from a `<script>` tag.
- `tab.js` looks for itself at `/walios/penguin/kernel/` unless `PenguinTab.base` is set: the host must serve walios's `penguin/` folder.
Neither A nor B is applied anywhere: walios files outside `penguin/` and sandpie are untouched.

`kernel/wali-worker.js` also works on its own as the per-conversation worker (a Linux per conversation, 4 GB of address space each):
tested once in Chromium (first command 340 ms, its own Linux).

## Inside Linux

- `/sbin/pengd` (`kernel/pengd.c`, built with walios's clang, converted for the shared memory) is pid 1. It reads frames on the second
  virtio console (`/dev/hvc1`) and starts each run as a process with its own pipes (or a pty), so stdout, stderr and the exit code of
  every run come back apart, many runs at once. It starts programs through walios's own `SYS_posix_spawn` (fd pairs and `setsid`
  only), because this libc's `posix_spawn` wants `fork`. For a pty, busybox `setsid -c` makes the slave the controlling terminal.
- A conversation (`kernel/guest/session.sh`) is a mount namespace holding an overlay over the base files (`/run/pg/base`, a bind of
  `/`), with its changes in `/run/pg/s/<id>/up` (RAM); one sleeping process holds it. Runs enter with `nsenter -t <holder> -m -r`.
- This kernel has no PID namespaces (`unshare -p`: EINVAL) and no usable cgroups, so a conversation's processes are the processes in
  its mount namespace; pengd finds and signals them (`Q`, `A` frames). `killall`, `stopall`, `contall`, `stats` and `terminate()` use that.
- The overlay is also mounted in the base namespace at `/run/pg/s/<id>/m` (without the conversation's own mounts), so a helper in the
  base (packages) can write into one conversation's root.
- The run message's first tar (walios's `rootfs.tar.gz`) goes into the base once; other tars, blobs and links go into the
  conversation, and a blob already written with the same bytes is not written again. walios's `#!busybox applet` marker files become
  links to busybox where nothing exists (the base has every applet link).

## Messages (field meanings as in walios's `kernel/wali-worker.js`)

| in | done |
|---|---|
| `host-cfg` | kept (`machine.hostCfg`, `session.cfg`) for the plugs; nothing uses it yet |
| `run` | `argv`, `env`, `cwd`, `pty`/`cols`/`rows`, `tars`, `blobs`, `links`; `packages` for `pkg:` tars. Ignored: `wasm`, `vfsMain`, `uid`, `strace`, `manifest`, `lazyTars`, disk and OPFS options (plugs) |
| `stdin`, `stdin-eof` | yes; stdin before the process exists is kept; `stdin-eof` is ignored for a pty, as in walios |
| `killall` | `killed-all` at once; SIGKILL to the run's group and every process of the conversation, again for 2 s (stops when a new run starts); exit 137 |
| `stopall`, `contall` | SIGSTOP / SIGCONT to the conversation; `parked` = state T, `live`, `computing` = state R |
| `winsize`, `sigint` | pty size / Ctrl-C (`\x03` on a pty, SIGINT otherwise); not tested |
| `kstats` | answered like `stats` |

| out | |
|---|---|
| `boot` {ms} | before the run's process starts; ms = from the run message (base tar, namespace, files) |
| `out` {fd, s} | UTF-8 decoded per stream |
| `exit` {code, ms, syscalls, procs} | code as a shell reports it (128 + signal); `syscalls` is 0 (Linux does not count them); `procs` = processes started in the whole machine during the run |
| `stats` | each second during a run and after it; `mem` is 0 (the kernel's RSS does not see program memory, which lives in the shared memory's blocks) |

## Plug points (`kernel/plugs.js`)

A plug is an object passed to `startMachine({ plugs })` (in `machine-worker.js` and `wali-worker.js`); every field is optional:
`setup({post, log})` -> `{devices, args}` before boot; `initLines(machine)` shell lines once after boot, in the base namespace (helpers
there are never killed by a conversation's `killall`); `sessionLines(session)` shell lines inside a new conversation's namespace, `$M` its
root (mount its `/root` here); `beforeRun(session, msg)`; `afterRun(session, msg, code)` (awaited before `exit` is sent); `messages: { t: (session, msg) => ... }` (return `undefined` to pass on);
`end(session)`. A session has `sid`, `holder` (pid), `send(msg, transfer)`, `plug` (per-plug state). The machine has
`ctl(argv, {stdin, raw})` (raw: output as bytes), `spawn`, `procs(pid)`, `signalAll(pid, sig)`, `untar`, `memory()`.

Stubs answer until the owners plug in: `opfs-sab`, `wisp-sab`, `add-pkg`, `autostart`, `host-read` kept; `fsop` -> `fsop-r` ENOSYS;
`disk-sync` -> `disk-synced`; `vm-snapshot` -> empty (walios's stateless answer); `mount-tar` -> `tar-mounted` ok:false; `hostcall-reply`
dropped; `listening` -> no ports; `tcp-open` -> `refused` + `tcp-closed`; `fbuf-open` -> `fbuf` ok:false; `dumpfile`, `readfile` -> not found.
pg-packages (branch pg-pkg, notes/pkg-host.md) is ready to plug in, not connected here yet: `startPkg({ post, base, remote,
sidRoot: '/run/pg/s/{sid}/m' })` (pass the host's `virtio/remote.js` module), `pkg.device` in `setup`, `pkg.initLines` in `initLines`,
`pkg.run(m)` in `beforeRun`, `addPkg(m, root)` and `mountTar(m, root)` with the conversation's root, `hostcallReply`; host calls come as
`{t:'hostcall', id, frame, sid}` from `/.walios/hostcall/<sid>` (a conversation's `/dev/hostcall` should link there: a `sessionLines`
line); `loadTar(url, prefix, root)` and `writeFiles(files, mode, root)` take root = `/run/pg/s/<sid>/m`. Companion tars (Python's
library, perl, the clang sysroot) still go once into the base: the lower layer changes under mounted overlays (new files show; a name a
conversation already missed may stay missing).
pg-files (branch pg-files, 092622c, `waliosPlug()` in `fs-walios.js`) is ready to plug in before the stubs, not connected here yet:
two devices whose roots have a folder per conversation, mounted once in the base at `/run/pg/wf/b` and `/run/pg/wf/i`, bound onto the
conversation's `/root` (or `m.disk`/`m.opfs`) by `beforeRun`; `afterRun` closes the bridge's files and runs the image's end-of-run pass.

pg-net-x11 (branch pg-net-x11, 4894bb1, notes/net-x11.md "For pg-core") is ready, not connected here yet: `createNetwork({wisp:'sab',
wispSab})` / `net.setWispSab`, `net.tcpOpen(dport, mp)`, `listeningPorts` from `/proc/net/tcp*`, X11 autostart (`starterFiles`,
`STARTER_RUN` in `initLines`, `PENGUIN_AUTOSTART` env per run, `net.setAutostart`), `fbufOpen(mp, pool)`. One Linux has one network
card, but a host sends a `wisp-sab` per conversation and terminates that conversation's network worker with it: the machine must keep a
SAB of a live conversation and switch to another one when its owner ends. pg-net-x11 added that (0a8df55, 8b713ee, not merged):
`net.addWispSab(sid, sab)` on a conversation's `wisp-sab`, `net.dropWispSab(sid)` when the conversation ends (Session.end); one SAB is
used at a time, dropping it resets its connections, with none left new connections get ENETUNREACH at once (before the first SAB they
wait up to 10 s); their t-net-multi 5 of 5 in Chromium, Firefox, WebKit. Not run with this core. Loopback ports and the X display are
then shared by the tab's conversations.

## Connected (2026-12-19, after merging pg-files, pg-pkg, pg-net-x11, pg-kernel-build, pg-speed into `penguin`)

`kernel/walios-plugs.js` plugs the three parts into the machine (`machine-worker.js` and the standalone `wali-worker.js` use `wiredPlugs()`;
`self.PENGUIN_PLUGS='files,pkg,net'` picks some): `waliosPlug()` (fs-walios.js), a packages plug over `startPkg()` (pkg-host.js), a network plug
over `createNetwork({wisp:'sab'})` (net-host.js, x11-session.js, x11-fbuf.js). The machine exposes `pool` for `fbuf-open`.
- Host calls: `/dev/hostcall` -> `/run/hostcall`, which each conversation has as its own (its `/run` is in its overlay), a link to
  `/.walios/hostcall/<sid>`; the base's points at `-`. Calls come back to the conversation that made them.
- Network: one card for the tab; each conversation's `wisp-sab` is `net.addWispSab(sid)`, dropped when it ends. `listening` reads
  `/proc/net/tcp*`; `tcp-open`, `fbuf-open` and X11 autostart (the default `X11_AUTOSTART`, plus a run's `autostart` and the `autostart` message since 2026-12-20).
- `t-core.mjs` now drives walios's real `opfs-worker.js` (a channel and scope per conversation) and `wisp-worker.js` per conversation with
  the test relay, as sandpie does: 27 of 27 in Chromium, Firefox and WebKit, on low.land's kernel and on Penguin's kernel
  (7.1.5-penguin from Dropbox, `kernel-build/t-kernel.sh` 5 of 5 and t-fork 18 in all three). Full check (fork 18, mods 15, stop 12, start 16) passes in all three.
- Not tested through the core then: X11, packages, the disk image, `vm-snapshot`: done since, see the next section.

## Every message of walios's kernel worker, through the core (pg-core-test, 2026-12-20)

**Of the 26 messages walios's `kernel/wali-worker.js` takes, 24 are tested through the core and pass, 0 are broken, 2 are unsupported
(`host-read`, `host-read-r`: unused by sandpie, no sender on sandpie or walios main). 10 of the 24 did not work fully before this round and were fixed: `run` (a `blob:` snapshot tar), `killall`, `stopall`, `listening`,
`autostart`, `tcp-open`, `fbuf-open`, `vm-snapshot`, `dumpfile`, `readfile`.** Of the 25 messages it sends
back, 18 are sent and tested, 5 come from the files plug and are tested only in pg-files' own tests, 2 are not sent. Test: `t-core-walios.mjs` (`PART=x11|xauto|pkg|disk|snap|msgs`, `core-page.mjs`), driven as a walios host
drives it: walios's `walios-backend.js` (`runMessage`, `hostChannel` for `apk`), `tab.js`'s `patch()`, walios's own `opfs-worker.js` and
`wisp-worker.js`, the page drawing X with walios's unchanged `walios-x11.js`. Results per browser: see "Runs" below.

Senders: B = walios-backend.js, S = sandpie (`modules/sandpie-worker.js`, read only), D = walios's demos (desktop.html, terminal.html), T = walios's tests.

| in | from | Penguin | test |
|---|---|---|---|
| `host-cfg` | B S | kept (files plug, session) | t-core |
| `opfs-sab` | S D | files plug: walios's bridge at the run's `opfs` | t-core |
| `wisp-sab` | S D | network plug: one card, a conversation's SAB until it ends | t-core |
| `run` | S D | machine.js; `tars`, `blobs`, `links`, `manifest`, `lazyTars`, `packages`, `disk*`, `opfs*`, `autostart` | t-core, all parts |
| `stdin`, `stdin-eof` | B S D | yes | t-core |
| `killall` | S | conversation's processes; autostarted servers spared (fixed) | t-core, xauto, msgs |
| `stopall`, `contall` | S | SIGSTOP/SIGCONT; autostarted servers spared (fixed) | t-core, msgs |
| `winsize` | D | pty size | msgs |
| `sigint` | D T | `\x03` on a pty, SIGINT to the run otherwise | msgs |
| `kstats` | T | as `stats` | msgs |
| `listening` | S | `/proc/net/tcp*`; `auto` only for entries whose program the conversation has (fixed: was every entry) | xauto, msgs |
| `autostart` | T | merged into the tab's list as walios merges; the starter is rewritten (fixed: was kept, unused) | msgs |
| `tcp-open` | B S D | net plug; a server not running is started in the asking conversation (fixed) | x11, xauto |
| `fbuf-open` | S D | Xvfb's framebuffer in the shared memory; it now stays in place when Xvfb grows (fixed) | x11, xauto |
| `add-pkg` | B S D | packages plug, into the conversation | pkg, snap |
| `mount-tar` | B | packages plug, into the conversation | pkg |
| `hostcall-reply` | B | packages plug | pkg (apk), t-core |
| `vm-snapshot` | S | files plug: tar of `/tmp`, `/usr/local`, `/opt` + every added package (fixed: was the last one only) | snap |
| `fsop` | S | files plug, walios's image code (state, read, write, list, stat, mv tested) | disk |
| `disk-sync` | S | files plug | disk |
| `dumpfile`, `readfile` | T | from the conversation's files (fixed: answered "not found") | msgs |
| `host-read`, `host-read-r` | none | **unsupported, unused by sandpie (no sender on sandpie or walios main)**: walios's shortcut for a host that already holds a FUSE mount's files (rclone); without it reads go the normal way | |

| out | Penguin | test |
|---|---|---|
| `boot`, `out`, `exit`, `stats`, `killed-all`, `stopped-all`, `contd-all`, `kstats`, `listening` | yes | t-core, msgs |
| `tcp-closed` | when a page connection ends | x11 |
| `hostcall` | packages plug | pkg (apk), t-core |
| `tar-mounted` | packages plug | pkg |
| `vm-snapshot` | files plug | snap |
| `vm-snap-bad` | an unreadable `blob:` tar (a host's saved snapshot): the run starts cold (fixed: the run failed with 127, walios's iPhone loop) | snap |
| `fsop-r`, `disk-synced` | files plug | disk |
| `dumpfile`, `readfile` | yes | msgs |
| `disk-gone`, `disk-changed`, `disk-migrate-progress`, `disk-migrated`, `bridge-dead` | files plug | pg-files' tests only (another tab, a migration, a dead bridge) |
| `autostart-exit` | not sent; nothing of ours listens | |
| `host-read-q` | not sent (`host-read` unsupported, unused by sandpie) | |

### What was broken, and the fixes
- **X started by a program in Linux** (sandpie's way: `apk add xeyes`, `DISPLAY=:0`): the starter ran Xvfb in the base, where the
  conversation's packages are not, and the starter's fifo was not visible in conversations (`/run` is a mount of its own in the base). Now the
  adapter's request carries its pid (`wali-adapter.js`, one line) and the page's `tcp-open` the conversation's holder; the starter
  (`x11-session.js`) runs the server in a copy of that conversation's mount namespace; the fifo is bound into every conversation.
- **killall and stopall stopped the display**; walios spares autostarted servers (daemons). The copy of the namespace keeps it out of the
  conversation's processes; `terminate()` still ends it (`/run/autostart.started` names its namespace; the network plug's `end`).
- **A second X session over a running one**: walios's desktop sends its run with `autostart: false` and starts Xvfb itself; Penguin's list was the
  tab's for every run, so the run's own first `xsetroot` (before Xvfb listened) started Penguin's X session too, whose `xsetroot` repainted the
  screen. Now an entry works only for the conversations whose run or `autostart` message asked for it (walios: a list per kernel): others get no
  `PENGUIN_AUTOSTART`, and the page's connections through them start nothing. The starter also skips an entry whose port already listens.
- **The screen went black in Chromium** (4 of 9 runs) when a second conversation drew: Xvfb grew (a new client), the pool moved its block,
  and walios-x11.js reads the framebuffer's place once (`x11-fbuf.js` named this case "not seen"). `pool.js` (three lines): a block holding the
  framebuffer moves its neighbours aside, whatever their size, or waits up to 3 s for them, before it moves itself. 5 of 5 runs passed after; the
  x11 part now checks the place is unchanged.
- **A killed server never started again**: the starter never waits for its children, so a dead one stayed a zombie that `kill -0` counted as
  running. Now a zombie counts as gone.
- **DISPLAY=:0 from another conversation**: the display is the tab's (port 6000 is shared), so its socket folder `/tmp/.X11-unix` is now too
  (a bind of `/run/pg/x11`); before, only TCP (`127.0.0.1:0`) reached it.
- `listening`'s `auto`, the `autostart` message, `dumpfile`/`readfile`, `vm-snap-bad`, every package in `vm-snapshot`: see the tables.

### Same as walios (not bugs)
- Xvfb without `-noreset` resets when its only client (`xsetroot`) leaves before the page connects; desktop.html has this race on walios too
  (its XFCE session redraws). The test starts Xvfb with `-noreset`, as Penguin's own X session does.
- `apk add <unknown>` tries Alpine's x86-64 build and fails (exit 1), as on walios.
- `fsop state` says `image: false` until a migration wrote `migrated.json`, as walios.
- Packages added in a conversation are that conversation's (walios: one kernel per conversation); X is the tab's (one network per tab).

### Runs (Mac mini through queue.mjs, BLOCKS=4095, 2026-12-20, final code)
| | x11 | xauto | pkg | disk | snap | msgs | t-core.mjs | t-fork | mods | stop | t-start |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Chromium | 9 | 9 | 9 | 10 | 7 | 11 | 28 | 18 | 15 | 13 | 16 |
| Firefox | 9 | 9 | 9 | 10 | 7 | 11 | 28 | 18 | 15 | 13 | 16 |
| WebKit | 9 | 9 | 9 | 10 | 7 | 11 | 28 | 18 | 15 | 13 | 16 |

ok counts, 0 FAIL in every run (`stop.sh` has 13 checks now, CLAUDE.md says 12). x11 in Chromium: 5 more runs before the place check was added, all passed.

### Not checked
- Input into X is sent (XTEST counters move) but not read back: no farm program here prints the pointer or keys.
- sandpie's own suite was not run; the harness copies its message sequence (`_waliosEnsure`, `_waliosVmSave`/`_waliosVmRestore`, `_imgFsop`,
  the X pane's `tcp-open`/`fbuf-open`).
- The disk image's migration (`diskMigrate`) and another tab's changes (`disk-changed`) through the core.


## Numbers (Mac mini, `node -r ./pw-159.cjs t-core.mjs`, not alone on the Mac; range of two rounds: before and after merging `penguin` 2d2df73, both in this worktree's own Mac folder)

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| Linux boot: machine start to pengd ready | 275 to 321 ms | 512 to 608 ms | 268 to 324 ms |
| first command of the tab (`echo`, includes the boot), run message to `exit` | 335 to 369 ms | 598 to 726 ms | 354 to 426 ms |
| next command, same conversation (`true`) | 5 ms | 4 to 6 ms | 7 to 9 ms |
| first command of a new conversation, Linux up | 25 to 29 ms | 64 to 67 ms | 32 to 58 ms |
| its next command | 4 ms | 4 ms | 5 to 7 ms |
| four new conversations, first command each, at once | 101 to 130 ms | 403 to 429 ms | 101 to 104 ms |
| shared memory used, 1 conversation | 54.8 to 64.3 MB | 46.1 to 46.9 MB | 46.1 to 54.8 MB |
| shared memory used, 5 conversations | 155.8 to 181.8 MB | 130.4 MB | 154.5 to 170.3 MB |

"Shared memory used": pages of the 4 GB shared memory touched so far (the pool's `touched`); it never goes down (a terminated
conversation's blocks are reused, not given back). It leaves out each process worker's own JavaScript memory; the browser's total was not
measured. Linux's own view (Chromium, one run): MemFree went from 4,101 MB to 4,083 MB of 4,187 MB with four more conversations.

## Not done / open

- sandpie's own suite (`tests/walios/run-e2e.mjs`) not run; the harness copies sandpie's message sequence instead. The Mac's walios copy
  (`~/penguin/walios-layout`, walios-backend.js `sab25`) built the run messages.
- `kernel/dist/init.cpio` is built by Node (`node kernel/build.mjs`; `PENGD=1` recompiles pengd.c); a host needs it built and served.
- A string in `argv` is limited to 128 KB by Linux, so a larger script fails (E2BIG); walios has no such limit. Fix: script through a file.
- stdin has no flow control: pengd queues what the host sends.
- `pkg:` files are fetched without Cache Storage and without walios's index re-reading.
- A Linux that stops: the conversations get `error`, the next one boots a new Linux. Not tested; `sigint`, `winsize`, `computing` for a
  CPU loop: not tested.
- Packages added in one conversation will be visible in all (base layer), depending on pg-packages.
- The full check of `CLAUDE.md` (`t-fork.sh`, `mods.py`, `stop.sh`, `t-start.sh`): not run; this branch changes no shared file
  (`host/`, adapter, runners) except `remote.mjs`, taken from pg-speed (2fd02c1).

## Files

`kernel/machine.js` (machine, sessions, frames), `kernel/plugs.js` (plug points, stubs), `kernel/machine-worker.js` (the tab's Linux),
`kernel/tab.js` (Worker-like conversations, `patch()`), `kernel/wali-worker.js` (standalone), `kernel/pengd.c`, `kernel/guest/session.sh`,
`kernel/build.mjs`; test `t-core.mjs` (`BROWSER=`, `ONLY=`, `STANDALONE=1`).
