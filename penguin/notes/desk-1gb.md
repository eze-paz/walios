# XFCE desktop towards 1,000 MB (pg-desk-1gb, 2026-12-21)

Yardstick: `TIMING=1 DESKMEM=20 node -r ./pw-159.cjs t-launch.mjs pg-desktop 1`, the `@deskmem` line: the whole browser (Mac footprint, all
its processes) 20 s after the desktop is drawn, Chromium, on the Mac mini. Start (penguin acfe963): 1,812 and 1,835 MB, drawn at 3,672 and
3,845 ms.

## Where the 1,812 MB went (step 1)

`DETAIL=1` (new in t-launch.mjs) prints, after the `@deskmem` line: each process's footprint by category, the renderer's regions (vmmap, also
written to `desk-vmmap.txt`, `PULL=` brings it back), every worker over the DevTools protocol (script, JS heap, ArrayBuffer bytes; nested
workers too), Penguin's own parts (pool, kernel memory, images), `/proc/meminfo` and the Linux tasks. `GCTRACE=1` adds V8's heaps per isolate.

| Part | MB | How measured |
|---|---|---|
| Other browser processes (browser, GPU, network) | 67 | footprint: 32 + 22 + 13 |
| Renderer | 1,811 | footprint; V8-tagged regions 1,131, PartitionAlloc 655, rest 25 |
| Kernel memory (one wasm memory, 413 MB long) | 343 dirty | vmmap; 322 MB of its 64 KB pages are non-zero |
| of it: files of the image (initramfs, cannot be dropped) | 146 | meminfo Unevictable; the cpio is 27 MB, each small file takes a 64 KB page |
| of it: page cache of files read from the packages device (the programs) | 112 | meminfo Inactive(file) |
| of it: slab 37, kernel stacks 11, per-CPU 1 | 49 | meminfo |
| Shared pool (programs' memories, 320 MB long) | 278 dirty | vmmap; 20 blocks of 262 MB in all; only 94 MB of its pages are non-zero |
| JS heaps of the workers | about 300 | DevTools: 55 fleet workers 145 used / 298 committed; V8's trace: new space 140, old 110, trusted 50, code 24 |
| Workers' native memory (PartitionAlloc, small regions) | about 300 | vmmap: 8,400 regions under 4 MB, 360 MB, less the page's own |
| A program's bytes left in the worker that compiled it | 100 | DevTools: five workers with one ArrayBuffer of 19 to 24 MB each |
| Programs' bytes kept by the packages worker | 113 | DevTools: pkg-worker.js, ArrayBuffers 113 MB |
| Compiled programs' bytes kept by V8 (one copy per module, shared by all workers) | 127 | vmmap: eleven regions of 6 to 20 MB outside V8's cage |
| Compiled wasm code | 58 | vmmap: rwx regions |
| Images memory (fast.js) | 9 | `__penguinImages()`: 11 MB long, 8 MB of programs kept |
| Xvfb's framebuffer | 4 | 1280 x 800 x 4, inside Xvfb's 37 MB block |

Workers: 59 alive (55 in the fleet, packages, network, swap, bell). Linux has 56 tasks: 44 kernel threads (most hibernate, so they hold no
worker) and 12 processes with 35 threads (Xvfb 1, dbus-daemon 1, xfconfd 4, xfsettingsd, xfwm4, thunar, xfce4-panel and xfdesktop 5 each,
shells 4). The fleet's 55 = 35 program threads + 12 to 13 idle ones kept for the next start + about 7 kernel threads awake. One fleet worker
costs about 11 MB: 5.4 MB of JS heap (0.7 to 22) and about 6 MB native. 150 programs and 55 kernel threads were started by then.

So a program's bytes existed four times (packages worker 113, Linux's page cache 112, the compiling worker 100, V8 127): 452 MB for 12
programs, of which only V8's copy is needed.

## Steps (each measured with the yardstick)

| Step | Chromium, whole browser MB | Desktop drawn, ms |
|---|---|---|
| Start (penguin acfe963) | 1,812, 1,835 | 3,672, 3,845 (the brief: 3,522 to 3,851) |
| 1. A program's bytes freed after compiling and after Linux read them | 1,676 | 3,629 |
| 2. Idle workers rest 5 s after the last program start | 1,593, 1,671, 1,672, 1,616, 1,604 | 3,966, 3,687, 2,725, 3,787, 3,853 |
| 3. The 16 KB-page kernel (penguin-kernel-31) | 1,437, 1,452, 1,512, 1,476, 1,499 | 4,106, 4,167, 3,904, 3,960, 3,856 |
| 4. The start script polls X and the bus every 50 ms (with step 3) | 1,499, 1,484, 1,481 | 2,832, 3,003, 3,167 |
| The same after merging penguin 25290cf (final) | **1,443, 1,478, 1,510** | **3,018, 2,977, 3,156** |

Firefox and WebKit at the end (2 runs each): 2,812 and 2,886 MB, drawn at 4,054 and 4,144 ms (this morning's floor: 3,198 to 3,505 MB,
4,630 to 4,974 ms); WebKit 2,161 and 2,153 MB, 10,869 and 11,112 ms (2,572 to 2,810 MB, 10,930 to 11,667 ms).

1. **Bytes of programs.** The worker that compiles a program left its 19 to 24 MB ArrayBuffer to a collector that never runs there (the
   worker goes on to run the program): `freeBytes` (fast.js) gives it back at once with `ArrayBuffer.transfer(0)`. The packages worker kept
   every program for 30 s after its last read: now it forgets one as soon as Linux has read it to its end (`wholeRead`, pkg-worker.js; a
   later read fetches it from Cache Storage again).
2. **Rest.** `PENGUIN_REST_MS` 20,000 -> 5,000, its timer every 1 s (was 5 s). With 20 to 25 s the yardstick's 20 s mark fell just before
   the rest, with 12 to 13 idle workers and their memories still there: the same code measured 50 s after the desktop was drawn gave 1,508 MB
   against 1,676 at 20 s. This is a setting, and it moves the yardstick more than it moves a desktop left open: say so when quoting it.
3. **16 KB pages.** The kernel pg-memloop built (release penguin-kernel-31, vmlinux 239ef14a, package 4700abbf), taken as published;
   `kernel-build/kernel.json` now names it (from GitHub's release page; the 64 KB one stays as `penguin64k`). Its hibernation kernel was
   built on the Mac: `PULL=vmlinux-hib.wasm node t-hibbuild.mjs host/vmlinux.wasm vmlinux-hib.wasm`, then into `bin/`. Kernel memory
   413 -> 226 MB (image files 146 -> 56, slab 37 -> 12). By itself it draws the desktop about 200 ms later (thunar's start 0.63 -> 0.87 s).
   **Every worktree needs the new `bin/vmlinux-hib.wasm` too**: with hibernation on, that file is the kernel that runs, and
   `setup-worktree.mjs` copies the old 64 KB one from `$PENGUIN_ASSETS`. This worktree keeps both: `bin/vmlinux-hib-16k.wasm` (sha256
   ca3ae6db...) and `bin/vmlinux-hib-64k.wasm`. `kernel-build/` on `penguin` still describes the 64 KB kernel; the patch and the config
   line are on `pg-mem-pagesize` (merging them starts a build on Actions: pg-memloop's step).
4. **Polls.** x11-live.mjs's script waited for X and for the bus with `sleep 0.5` between tries: X answers 0.13 s after its start and the
   bus at once, so about 0.9 s of every launch was sleep (X ready at 0.86 s and XFCE started at 1.39 s after boot; now 0.43 and 0.49 s).

Checks on the final code (b2de52c: 16 KB kernel, penguin 25290cf merged in), all run on the Mac through the queue (WebKit on the PC):
- `sh full.sh`: t-fork 18, mods 15, stop 13, t-start 16 ok, 0 FAIL, in Chromium, Firefox and WebKit.
- `sh t-x11-desktop.sh chromium` (before the merge, same host code): 4 of 4 ok, the click on Applications opens its menu. Firefox and WebKit: not run.
- Not run: t-idlemem, t-pyrw, t-tmpmem, the speed benches of memloop.md (bench.py, git, unpack, keystroke).

## What holds the rest (Chromium, 1,499 MB run, `DETAIL=1`)

| Part | MB | What would lower it |
|---|---|---|
| Workers: 44 in the fleet (35 threads of 12 programs, 2 idle, about 7 kernel threads) | about 590 | fewer workers would give at most about 175 MB, not the 480 that are missing: see "Second round" below |
| of it: JS heaps | 286 committed, 148 used | not garbage that a collection gives back: forcing one in every blocked worker changed nothing ("Second round") |
| of it: native memory | about 300 | not broken down: Chromium's memory-infra dump does not finish while workers block |
| Shared pool | about 270 dirty, 96 non-zero | pages a program wrote once stay dirty for good, zeroed or not: Chromium has no `memory.discard`. 150 short programs and 12 moves and 32 slides of growing ones went through it; which of them left the 170 MB was not measured |
| Kernel memory | 226 | page cache of the programs 112 (below); image files 56; slab 12, stacks 9 |
| V8's copy of each compiled program's bytes | 127 | smaller programs: shared libraries instead of GTK in each (pg-shared-libs) |
| Compiled wasm code | 58 | the same |
| Other browser processes | 66 | nothing here |

Not done, with the MB each would give (the first was tried in the second round and did not give it):
- **Programs past Linux's page cache: about 88 MB.** Linux reads each program's file through its page cache (112 MB) only to hand the bytes
  to the worker that compiles them. A small ticket file in `/.walios/run/` (a wasm header and the program's key) and the compiling worker
  asking the packages worker for the bytes (over a shared scratch memory, the largest program long: 24 MB) would leave the page cache out and
  save a 19 MB read through virtio-fs and a hash of all bytes on every first start. About 150 lines in pkg-fs.js, pkg-worker.js, pkg-host.js,
  fast.js and patch-fast.mjs; not started.
- **The image as an EROFS root: at most 40 MB** now that the 16 KB kernel holds the image's files in 56 MB.

Tried and not kept:
- V8 with a 1 MB young generation (`JSFLAGS=--max-semi-space-size=1`): 1,566 MB against 1,604 to 1,672 without (64 KB kernel). A browser
  flag, not something a page can set; it shows the young generation is about 50 MB of the heaps, not the bulk.
- Making every worker allocate and free a 300 MB ArrayBuffer to make it collect (over DevTools, `NUDGE=`): heaps 298 -> 273 MB committed.
  Not worth a hack.

## Second round (2026-12-21, later): three things tried, none kept, nothing committed

Baseline on the same afternoon: 1,443 to 1,510 MB (the Mac was swapping; one run with the breakdown gave 1,506).

- **Fewer workers cannot reach 1,000 MB.** One program thread's worker costs about 13 MB (590 MB for 44). Of that a bare worker with the
  host's code is about 5 MB (t-workermem.mjs: 2.85 empty + 2.4 for the bundle; notes/memloop.md); the rest belongs to the task (its kernel
  instance, its program instance, the adapter's state) and stays wherever the task lives. So freeing the workers of all 35 program threads
  saves at most about 175 MB: about 1,300 MB, not 1,000. Not built. Two more reasons it is not the simple step: tasks that share a worker
  through JSPI cannot run at the same time, so one that computes, or waits in a call that does not suspend, holds up one the scheduler has
  already given a CPU (a deadlock when the first waits for the second); and making every wait suspendable puts every system call through a
  promise. Asyncify for programs (pg-asyncify-xfce, merged: notes/asyncify-xfce.md) moves the stack into the program's memory, so a
  hibernated task can wake in any worker; its ceiling is the same 175 MB.
- **A collection in blocked workers gives nothing.** hib.js called `gc()` (Chromium with `--js-flags=--expose-gc`) in every task blocked for
  1 s: 1,468 and 1,477 MB. After 5 s blocked: 1,405 MB in one run, not repeated. The heaps' 286 MB committed is not garbage waiting for a
  collector.
- **Programs past Linux's page cache moved the memory instead of saving it.** Built as: `/.walios/run/<name>` is a ticket (a wasm header
  and a custom section with a blob: address of the converted program in Cache Storage and its length), the compiling worker knows the
  program by the ticket or reads the bytes itself with a synchronous request. It works (the desktop draws; Inactive(file) 112 MB -> 0.2 MB,
  kernel memory 226 -> 115 MB, V8-tagged memory 929 -> 792 MB) but PartitionAlloc grew from 465 to 658-681 MB with about 1,700 more regions,
  and the whole browser was 1,496, 1,555, 1,589 and 1,592 MB against 1,506 without. Calling `abort()` on the request and reading in 1 MB
  ranges changed nothing, so it is not what the request received; where the 200 MB is was not found (a full vmmap of both, `PULL=desk-vmmap.txt`,
  is the next look). The first frame was also later in three of four runs (3,381 to 3,495 ms, once 3,088). The patch is not in the repo.
- **The pool's 170 MB of dirty pages that read as zero** are not the programs zeroing their own data at start (the desktop's programs have no
  large memory.fill) and not pool.js (it never writes a page that stays zero): they are places an earlier program used. Chromium has no
  `memory.discard`, so nothing gives them back. Not pursued further.
- EROFS root: not started.

Checks after merging penguin c42f251, pg-mem-opts, pg-asyncify-xfce and pg-mem-pagesize (1112123): `sh full.sh` 18/15/13/16 ok, 0 FAIL in
Chromium, Firefox and WebKit. `sh t-x11-desktop.sh chromium` 4 of 4 ok on the merge with c42f251 (a62e54f); not rerun after the three small
merges, which changed no file the running system uses. The yardstick was not rerun after the merges.
