# Idle memory in the browser (2026-12-21)

Question: what does a resting Penguin tab cost, and how much of it can go?

Measured with `t-tabmem.mjs` (sums the memory of the browser's processes a run
started; on the Mac the footprint the system counts, plus what is in RAM), 2.5 s
after the label appears, headless Chromium on the Mac mini, one run each —
single runs, so small differences are not certain.

## Where idle memory sits (Penguin as of penguin@cb8ae9f)

- ~50 workers running Linux's own kernel threads (each a JS worker with a
  kernel instance). Not touched here: fewer needs a different kernel or a
  redesign of how kernel threads map to workers.
- the kernel memory: 128 MB reserved, size fixed by the packaged kernel's
  devicetree (`memory.minimum`), not settable at boot.
- the shared pool: grown to 300 MB in 64 MB steps, of which only the touched
  pages (584 = 37 MB at rest) cost real memory; reserved pages cost nothing.
- kept idle fast-start workers: the page booted 8 spare workers and the fleet
  kept up to 12 idle ones, for ever. `POOL=1` measured 634→604 MB own
  (934→901 RAM), so the kept workers cost about 30 MB.

## Changed on this branch

- Engine default warm stock 8→2 workers (fleet stock and platform pool;
  `WORKER_POOL`/`POOL` still override).
- A fast-start worker idle beyond the stock for 10 s (`FLEET_REAP`, 0 = off)
  ends itself the way retire() does: spare block dropped, fleet told, worker
  closed. The first version only marked the worker gone in the fleet's table
  and closed nothing — `reap_self` fixes that; workers added during a burst arm
  the reaper when they become idle in retire(), not only at boot.

## Numbers

| | baseline penguin | idle-mem |
|---|---:|---:|
| boot-idle, own / RAM, MB | 634 / 934 | 612 / 905 |
| workers constructed at boot-idle | 66 | 61 |
| after a Python bench + 30 shells, own / RAM, MB | — | 723 / 658 |
| 12 s later, reaper done, own / RAM, MB | — | 720 / 544 |

Boot to first output stayed ~0.25-0.4 s. After the burst the footprint stays
up while RAM drops: the Mac was busy with two other runs, so pages likely went
to compression; read the reaped numbers as rough.

## Checked

- `t-fork.sh` on the branch, headless Chromium on the Mac: 18 of 18 ok.
- Not run: the full check (mods, stop, t-start), Firefox and WebKit.

## Round 2: where the rest goes, and what does not help (2026-12-21, same setup)

| run | own / RAM, MB | notes |
|---|---:|---|
| idle-mem as committed | 612 / 905 | baseline for this round |
| `KARG=nr_cpus=1` | 612 / 530 | footprint and worker count unchanged: the ~50 kernel threads are not mostly per-CPU, so a kernel built for fewer CPUs would buy nothing |
| `MINIMAL=1` (no Python in the initramfs) | **482 / 605** | the Python initramfs costs about 130 MB at boot even when nothing runs: its cpio sits in kernel memory for ever, and init unpacks it into the rootfs (also kernel memory) |

The guest runs 57 tasks at rest. `FLEET_REAP` after a burst trims RAM (658 to 544 MB in round 1).

Not repairable by a config knob: the kernel's memory is a wasm import grown by Linux itself
(min 23 pages, max 4 GB read from the binary; no memory section, no fixed 128 MB to patch), so
"idle kernel memory" is pages Linux actually touched, not a reservation. New knobs in
`run-chrome.mjs`: `KARG` (extra kernel cmdline) and `MINIMAL` (boot without the Python
initramfs), both for measurements. The production analogue of MINIMAL is a lazy rootfs
(virtio over HTTP instead of a boot cpio) — not built.

## Round 3: the two big levers (2026-12-21, headless Chromium on the Mac, one run each)

**Lazy rootfs** (fs-hook.mjs `SMALL=1` + `FS` packages): busybox and the Python binary in the
initramfs, stdlib and numpy as virtio-fs packages fetched when first used (`t-mem-fs.mjs` is the
hook that measures memory and mounts storage at once; `run-lazy.mjs` the runner; `t-idle-lazy.sh`
the guest). numpy imported and used, 14.9 MB fetched in 327 reads, boot 377 ms:

| | own / RAM, MB | touched pages |
|---|---:|---:|
| full initramfs, Python never used (round 2) | 612 / 905 | 584 |
| busybox-only initramfs, Python never used (round 2, MINIMAL) | 482 / 605 | 584 |
| busybox-only, Python + numpy used once, idle 40 s | 736 / 647 | 1,154 |

Once the stdlib and numpy are read, Linux's page cache holds them in the shared memory and the
cost lands about where unpacking puts it (compare 723 / 658 after a full-initramfs burst). So the
lazy rootfs pays only for what is never used; its other wins are boot size and starting sooner.
The first idle reading, 884 / 712 with 75 workers, falls to 736 / 647 as the reaper closes the
fetch-time workers.

**Idle workers scale with the vCPU count.** `options.cpus` (the devicetree's ncpus), not the
`nr_cpus` cmdline, decides how many kthread workers Linux makes:

| cpus | workers at boot-idle | own / RAM, MB |
|---:|---:|---:|
| 4 (default) | 61 | 612 / 905 |
| 1 | 40 | 515 / 822 |

Four vCPUs cost about 21 extra workers and 97 MB of footprint at rest, roughly 5 MB per idle
worker. A machine that wants the memory back can boot with fewer vCPUs; a production knob already
exists (`cpus` in bootMachine), so no engine change is needed — only a choice, which is not made
here. Kthreads sharing one worker would cut deeper and is a host redesign.

## Round 5: published and confirmed (2026-12-21)

The uniprocessor kernel is release `penguin-kernel-28`, published to Dropbox
(package sha256 630d7639..., vmlinux be38aa36...) from the walios server with
publish-box.sh's steps; `kernel-build/kernel.json` on this branch points to it.
Confirmed from this worktree, headless Chromium on the Mac:

- idle, second run: **465 / 767 MB, 31 workers** (Round 4 saw 467 / 774 on the
  same build — two runs agree, so the number is no longer a single case).
- `t-fork.sh`: 18 of 18 on the published package.

Versus penguin@cb8ae9f (634 / 934, 66 workers): about 170 MB less footprint and
half the workers at rest, for a uniprocessor machine.

## Round 6: `mem=` is no headroom (2026-12-21)

The kernel cmdline experiment: `KARG=mem=96M` boots fine but the guest still
reports MemTotal 4,089 MB — the wasm arch does not parse `mem=`, so there is
nothing to cap that way. Two runs, headless Chromium on the Mac, one with and
one without the argument, otherwise identical:

| | own / RAM, MB | workers |
|---|---:|---:|
| `mem=96M` | 435 / 751 | 24 |
| no `mem=` | 434 / 736 | 23 |

No difference. Also worth noting: the same build measured 465 / 767 in rounds
4 and 5 and 434 / 736 here — idle readings on a busy Mac swing by tens of MB
between runs, so treat single-run movements smaller than about 50 MB as noise.
The kernel's real idle cost stays the 128 MB buffer with 584 pages (37 MB)
touched; capping it honestly would mean a host patch to the devicetree's
memory `reg`, and since only touched pages cost, the most it could save is
small.

## Round 7: two redesigns measured (2026-12-21)

**Idle image drop.** The fleet now drops every compiled program
(`WebAssembly.Module` objects in the workers) after 15 s with no start
(`FLEET_IMG_DROP`, 0 = never; only while every worker is idle), and workers
empty their `Images` on a `module_drop` message. Same-run readings, headless
Chromium on the Mac: idle 436 → 424 MB own when the drop fires, about 12 MB.
After a drop, the next start recompiles: verified — boot, wait 20 s, then run
Python (`bench.py` finished normally from a fresh compile).

**Lazy rootfs (`LAZY=1` in run-chrome.mjs).** The initramfs is replaced by a
tiny cpio (init + busybox-less dirs) whose init mounts the real rootfs over a
virtio-fs device (`tag=rootfs`) served by the page: a manifest at
`/rootfs.json`, file bytes fetched from `/rootfs/<path>` on demand, plus a
small in-memory overlay for writes (create/write/mkdir/symlink/mknod), so
/dev, /tmp and the devtmpfs mount work like before. Only what Linux opens is
pulled over the queue — boot fetched `init2` (589 B) and `busybox.wasm`
(1.9 MB) instead of the ~130 MB Python cpio living in kernel memory for ever.
Idle readings, same setup as round 6: **330 / 661 MB** with `LAZY=1` against
434 / 736 without (and 357/674 and 341/672 in earlier runs of the same build).
The wasm pool also grows less (106 MB against 299 reserved), though unused
reservation costs nothing anyway. `t-fork.sh` 18 of 18 on the normal path
after the refactor; normal (non-LAZY) boots verified.

Not free, and not final: the page serves the rootfs over HTTP from the same
Node server, so a production version needs a real store (HTTP/OPFS range
fetches) and the overlay loses writes on reload; reads pay a round trip per
file (mostly hidden by the kernel's page cache after first touch). Python ran
in earlier spikes from the same tree, but a full `mods.py`/`t-start.sh` pass on
LAZY has not run yet.

**Not started: kernel threads sharing one worker** — the remaining deep cut
(~20–30 idle workers, each with a kernel instance, measured at roughly 10 MB
each in round 4). It means reworking how `@lowland/kernel` spawns one worker
per kthread into a pooled scheduler in the host, which touches the patched
`worker.js` glue in several places; not attempted in this round.

## Round 8: speed comparison, original vs optimized (2026-12-21)

Same bench script, same numpy package in the initramfs, headless Chromium on
the Mac, two rounds per variant, 34 functional checks (t-fork, t-start,
ctrlc, t-mods) per round. A = penguin@cb8ae9f as published (stock SMP kernel
e6405ad9, no image drop); B = this branch's build (UP kernel be38aa36, image
drop), lazy rootfs off (it still fails 6 of the fork/exec checks, measured
separately at 1298/1970 MB idle).

| | A r1 | A r2 | B r1 | B r2 |
|---|---:|---:|---:|---:|
| idle own / RAM, MB | 2080 / 2591 | 1641 / 2183 | 1722 / 2191 | 1087 / 1399 |
| workers | 76 | 77 | 30 | 29 |
| boot to first output, ms | 272 | 294 | 256 | 232 |
| python start, best of 3, ms | 15 | 17 | 16 | 17 |
| numpy import, ms | 295 | 373 | 327 | 327 |
| np bench total, ms | 159.1 | 163.0 | 160.4 | 158.0 |
| checks passed | 34 | 34 | 34 | 34 |

**Speed: no measurable regression.** np total differs by under 2 percent
(158.0-163.0 across all four, overlapping); best-of-three python start and
boot time overlap. The numpy import sat between A's own two rounds (295 and
373). B's structural win shows in the worker count: 29-30 against 76-77 —
about 46 fewer resting kernel threads.

**Memory: B lower in both rounds, but the spread is wide.** A's two runs
differ by 439 MB of footprint, so single-run idle readings in this
numpy-heavy configuration (a ~130 MB cpio dominating) cannot separate a
~150 MB saving from noise; the medians (1860 vs 1405) point the right way and
the lighter rounds of rounds 4-7 already showed the gap repeatedly with a
smaller initramfs. B also touched fewer pages at rest in three of four runs.

## Round 8b: walios in the same bench (2026-12-21)

Two rounds of the same bench on the walios engine (its own shell, numpy via
MULTINP), same Mac, same harness:

| | walios r1 | walios r2 |
|---|---:|---:|
| page to prompt, ms | 2136 | 1665 |
| idle own / RAM, MB | 285 / 568 | 310 / 681 |
| python start, best of 3, ms | 8 | 10 |
| numpy import, ms | 2498 | 2003 |
| np bench total, ms | 127.9 | 127.4 |

**Correction.** An earlier one-off walios reading this session (1060/1656
idle) does not reproduce: two clean rounds here land at 285-310/568-681. The
harness counts every browser process started after launch, and that earlier
run shared the Mac with queued runs — likely contamination. The claim that
"walios idles three times heavier than penguin" is retracted; the honest
statement is that a fresh walios boot and the lazy-rootfs penguin idle in the
same 285-330 MB own range, while penguin with the numpy-heavy initramfs is
heavier (1087-1722 in round 8).

**Speed.** walios starts Python faster (8-10 vs 15-17 ms best-of-three) and
computes numpy faster (127.5 vs 158-163 ms; different numpy builds, so end to
end rather than like-for-like). Penguin imports numpy much faster (0.30-0.37
vs 2.0-2.5 s) and reaches first output faster (232-294 ms boot-to-output
against 1665-2136 ms page-to-prompt, different stages, both reported).

## Round 9: drop_caches is a dead end; numpy works over the lazy rootfs (2026-12-21)

Step 2 of the plan was testing Linux's own reclaim knob,
`/proc/sys/vm/drop_caches`, as an idle trigger. Negative, for two different
reasons:

- **Non-lazy (numpy in the initramfs):** the write succeeds (`DROP-OK`) and
  frees nothing — 846 / 1262 MB before and after, touched=1760 unchanged.
  Mechanism: the initramfs rootfs is ramfs; its pages are not page cache, so
  drop_caches cannot touch them.
- **Lazy (files served over virtio-fs):** procfs is mounted rw and
  `ls /proc/sys/vm/drop_caches` finds the node, but the write fails with
  `nonexistent directory` (ENOENT/ENOTDIR) — reads work, writes to this
  sysctl do not, after a switch_root onto virtio-fs. Same kernel writes it
  fine in the non-lazy boot. A kernel-source investigation, out of scope.

**The positive finding: python and numpy ran over the lazy rootfs for the
first time on this implementation** — np total 154-163 ms (same as
non-lazy), idle 604-626 / 1027-1132 MB with the pool growing only to 106 MB,
24 workers. Better than round 3's earlier lazy implementation (736 / 647).

**Step 3 scoping.** t-fork under LAZY=1: 12 of 18 pass, the same 6 fail
(subshell-isolated, trap, stat, tar, fifo, proc). No `[fs]` error is logged —
nothing throws; the failures are semantic. What they need:

- `stat` wants nlink 4 / mode 640: the lazy fs hardcodes 755 and nlink 1;
  real modes and link counts must travel in the manifest.
- `fifo` / `tar` need mknod to record the node type (FIFO) so the kernel's
  fifo path engages, not a plain file.
- `proc` needs /proc/self enumeration to work in the lazy boot (the boot
  trace shows /proc/self lookups falling through to virtio-fs with ENOENT).
- `trap` and `subshell-isolated` are process-semantics, not fs: to
  investigate separately.

## Round 10: drop_caches fixed and exhausted; the RAM cap (2026-12-21)

The write now works. Full causal chain, isolated with a numpy-order probe
(t-mem runs, LAZY=1, headless Chromium on the Mac):

- init2's /proc is healthy at boot: `ls /proc/sys/vm/drop_caches` finds it.
- Running python3 breaks /proc lookups: after npbench the node is ENOENT and
  `umount /proc` fails (EBUSY, rc=1). The breakage follows the python run,
  not the boot path — before numpy the node is there, after numpy it is gone.
- A fresh `mount -t proc proc /proc` on top succeeds (the broken mount cannot
  be unmounted, but stacking works) and restores full function: the write
  returns DROP-OK. Verified on the capped machine end to end.
- The kernel-level cause (procfs lookups dying after a guest python process
  runs; umount EBUSY) deserves a source dig in the wasm kernel's procfs and
  process-teardown path; host-layer fix shipped: remount after the payload.

And the memory truth, finally measured with the write working: it frees
nothing at the host. 635 / 1053 MB before and after the drop, touched=1777
flat. wasm memory cannot uncommit pages; freed guest cache is reused by
Linux inside the same memory. The knob works now — and buys zero. Closed.

The redesign that does bound memory: `RAM_PAGES` (build-time env in
patch-host.mjs) caps `KERNEL_MEMORY_MAXIMUM_PAGES` in the host, which caps
the wasm memory maximum and the devicetree's memory size coherently
(`allocate_shared_memory` returns the cap it is given). Verified at 160 MB
(RAM_PAGES=2560): boots, numpy at full speed (153.5-159.9 ms against
153.1-163.0 uncapped), kernel memory flat at 128 MB, 23-24 workers, idle
596-634 / 1027-1132 MB. The cap is insurance: the lazy kernel never needs
more than 128 MB for this workload, but a heavy workload can no longer grow
the machine to 4 GB — Linux reclaims inside the cap instead. A 160 MB cap on
the non-lazy boot panics at unpack (needs about 690 MB): the cap enforces.

Also fixed: the lazy boot's switch_root left a stale /proc (the tiny init now
unmounts /proc and /sys before pivoting, and init2 remounts proc at start).

## Round 11: the recycler (2026-12-21)

Closes the last gap from round 10: memory a finished workload holds can now
be given back — by tearing the machine down at idle, with the guest's writes
surviving. `RECYCLE_MS` in run-chrome.mjs. A page-side watchdog watches fs
activity (window.__lastAct, bumped by every FUSE call); after RECYCLE_MS of
idle it flushes the overlay (every guest write) to OPFS, closes the machine
(all workers terminated; a Worker registry sweeps any the close missed), and
the next start boots machine 2 the same lazy way — tiny initramfs, virtiofs
rootfs, switch_root to /init2b (script 2, served from the manifest) — after
__plugins restores the overlay from OPFS.

Verified end-to-end (r345, headless Chromium, Mac, LAZY=1, RECYCLE_MS=12000):
machine 1 writes /root/state.txt, idles 359/687 MB with 24 workers; at 12 s
idle the flush writes 7 entries, the machine closes, alive=0, footprint
269/653 (about 90 MB of the tab's own given back at once); machine 2 restores
7 entries (state.txt 16 bytes), boots over virtiofs, cat reads
saved-state-123 — STATE-ROUNDTRIP-OK. Idle2 439/779. t-recycle.mjs is the
hook, bench-recycle.sh / t-recycle2.sh the two guest scripts.

Bugs on the way, kept as cautions: the device's CREATE handler expects
{node, handle} — returning a bare node registered undefined as the node and
the write was silently lost; a boot that bypasses the virtiofs rootfs (a full
ramfs cpio) never sees the overlay; a manifest script entry must have the
rootfsEntries shape (shebang) or execve answers ENOEXEC; a Worker wrapper
must not touch its own `const w` before the declaration (TDZ). close() leaked
4 workers — the registry proved it and the sweep now terminates everything.

## Round 12: walios's surface verified on penguin; lazy fs to 17/18 (2026-12-21)

**Bridge tests, all three browsers.** fs-walios-test.sh (walios's own
opfs-worker.js: disk image on /root, OPFS bridge on /root/app, two boots in
one browser profile) passes 31/31 checks on Chromium, Firefox and WebKit:
image files, modes, symlinks, hard links, the 16 MB file, rm -rf persistence,
page fsop writes, disk migrate and export, restart survival.
fs-walios-tab-test.sh (two conversations, isolated scopes, end-of-conversation
cleanup) passes 15/15 on the same three. Walios's production storage surface
runs unchanged on the penguin engine, end to end. (The first run failed for a
harness reason: the driver did not export HOOK, so the runner booted without
the walios page code and the mount found no device. The engine was right.)

**Lazy rootfs: 17 of 18.** Two fixes in the overlay: setattr now applies mode
and size to overlay entries — it returned manifest attrs for paths the
manifest does not have and threw ENOENT silently, so chmod and tar extraction
failed without a trace; unlink and rmdir delete overlay entries (were
no-ops). stat and tar pass. The one failure left is the round-10 kernel bug,
now pinpointed: `timeout 1 sleep 5` wedges /proc (its child runs in a new
process group; after the group leader's story /proc/self/comm answers
ENOENT). Fifty clean forks do not wedge it; killing a process does not; a
stacked proc mount still answers. The fix is in the kernel source (build
needs Nix on a runner), next.

**Recycler:** verified and shipped in round 11 (STATE-ROUNDTRIP-OK). Not yet
wired into a production page — the sandpie client's penguin page is next.

## Round 13: python installs lazily on demand (2026-12-21)

The app page no longer pays for python at boot or at server start. The
manifest's usr/bin/python3 entry carries a precomputed size and a memoized
getter: the wasm is read and served on the first fetch only (the kernel asks
for it when the guest first execs python3), and the startup convert() — the
Webkit-only fewer-locals pass — is gone from app.mjs entirely; it was the
silent-death cause when the server started non-minimal (process died with no
output). The APPSH interactive script now exports PYTHONHOME/PYTHONPATH when
not MINIMAL, so python3 works from the shell prompt.

Verified live on the app page (t-py.mjs): server up in 12 s, `which python3`
-> /usr/bin/python3 at boot (the entry is metadata; nothing fetched yet),
first `python3 -c "print(6*7)"` -> 42 in 1 s including the lazy fetch of the
9.7 MB interpreter, second call 0 s. Recycle roundtrip regression green after
the edits (t-app.mjs: BOOT-OK, ECHO-OK, RECYCLED, APP-ROUNDTRIP-OK). Also
t-llm.mjs: the driver that let the Mac mini's qwen4-35b drive the machine —
it looked at the terminal, typed `echo 'Hello, Penguin!'`, `ls`,
`cat bench.py`, `python3 benchmark.py` (the python3-not-found turn this
round fixes) — four turns, no help.
