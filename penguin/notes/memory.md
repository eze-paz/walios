# /tmp on disk and a fixed RAM size for Linux (pg-mem-caps, 2026-12-20)

Answer: each conversation's `/tmp` is now a folder of browser storage, and Linux has 2,048 MB of RAM instead of 4 GB (`kernelMB`). A file
written in `/tmp` no longer stays in Linux's RAM after it is deleted, and Linux's memory can no longer grow past 2,048 MB: under pressure
Linux reclaims its cache. Measured with 2,500 MB written in `/tmp`, then a git clone and Python with 300 MB: every program ran, and the
kernel stopped at 2,048 MB. The programs' pool has no ceiling (owner's review: a number tuned to some workloads would give ENOMEM where
walios succeeds). The full check and `t-idlemem.mjs` pass in Chromium, Firefox and WebKit. Idle, best of the turns, before / after:
Chromium 765 / 748 MB, Firefox 1,107 / 1,053, WebKit 842 / 797. WebKit after is not settled: three of its five runs were 1,008 to 1,040 (below).

## What changed
- **`/tmp`** (`fs-walios.js`, `fs-worker.js`, `kernel/machine-worker.js`): the images device (the one that serves `/root`'s disk image) also
  serves a scratch folder for the machine, `.tmp` at `/run/pg/wf/i/.tmp`, through `fs-opfs.js` (OPFS folder `.penguin-tmp/<time>-<random>`).
  Each conversation gets `.tmp/<sid>` bound on its `/tmp` (mode 1777); it is deleted when the conversation ends. Folders left behind by closed
  tabs are deleted when a tab starts: nobody holds their lock, and they are older than 2 minutes. `/tmp/.X11-unix` stays the base's, in
  RAM: the X server runs in the base. The base's own `/tmp` stays in RAM because the page reads Xvfb's framebuffer, `/tmp/Xvfb_screen0`,
  in place from kernel memory. `{ tmp: false }` (`PenguinTab.options` / `self.PENGUIN_MACHINE`): `/tmp` in RAM as before.
- **Linux's RAM** (`patch-caps.mjs`, called by `patch-host.mjs` [other]; `kernel/machine.js`): `{ kernelMB }`, default 2,048; `0` gives 4 GB
  as before. This kernel ignores `mem=` (MemTotal stayed 4 GB with it), so the size is the device tree's memory node. The wasm memory keeps its
  4 GB maximum: Linux never touches pages past its RAM. Test pages: `globalThis.PENGUIN_KERNEL_MB` (`t-caps-hook.mjs` for run-chrome).
  With a smaller RAM size the kernel's memory at idle is 84 MB instead of 132 to 206.
- Why 2,048: XFCE's unpacked packages are about 914 MB of RAM that Linux cannot reclaim (buff/cache 911 to 914 in all three browsers). The
  desktop ran with 1,536 MB and 2,048 MB, but not with 1,280 MB; in that test the packages also sit in the initramfs, so boot needs them twice.

## Measurements (Mac mini; `t-tmpmem.mjs` and `t-idlemem.mjs`, before = `{"tmp":false,"kernelMB":0}`, before and after taking turns)

200 MB written in `/tmp`, then deleted (`t-tmpmem.mjs`, `IDLE=5`). Whole browser, MB, two turns each; kernel memory, MB:

| | idle | written | deleted | kernel: idle / written / deleted |
|---|---:|---:|---:|---|
| Chromium before | 925, 970 | 1,115, 1,227 | 1,154, 1,218 | 132 / 321-385 / 385 |
| Chromium after | 884, 888 | 1,335, 1,335 | 1,113, 1,132 | 84 / 321 / 321 |
| Firefox before | 1,201, 1,206 | 1,383, 1,459 | 1,375, 1,408 | 132-165 / 385 / 385 |
| Firefox after | 1,115, 1,124 | 1,354, 1,362 | 1,345, 1,356 | 84 / 321 / 321 |
| WebKit before | 1,014, 1,055 | 1,226, 1,176 | 1,226, 1,160 | 132 / 321 / 321 |
| WebKit after | 1,181, 1,295 | 1,357, 1,481 | 1,343, 1,403 | 84 / 321 / 321 |

A 200 MB file still raises the kernel's memory by about 240 MB, because Linux keeps what it wrote in its page cache while it has room. The
device answers no opens (`NO_OPEN_SUPPORT` in `fs-fuse.js`), so there is no per-file direct I/O without a redesign of the device. The
difference from before: that cache can be reclaimed, and the 2,048 MB size bounds it. In RAM `/tmp`, the file's pages could never be reclaimed.
While the file is written, Chromium's browser total is about 200 MB higher than before (the file passing through the device worker and OPFS);
after the delete, that is gone.
- Reclaim (`kernelMB` 256, Chromium): 200 MB written, deleted, then Python with 300 MB: 13 of 13 ok; kernel 84 -> 256 and stays there, MemTotal 260 MB.
- Pressure, default 2,048 MB, Firefox and WebKit: 2,500 MB written in `/tmp` and deleted, Python with 300 MB, a clone of a 153 MB git bundle
  (5,812 commits, 540 files; 22 s): 14 of 14 ok. Kernel stops at 2,048; MemFree after it all 1,920 MB (only cache was taken back).
  Chromium with `kernelMB` 512 and 1,000 MB: 14 of 14 ok, kernel stops at 512. Chromium with 2,500 MB: `No space left on device` from
  browser storage. Playwright's Chromium profile keeps OPFS in memory with a small quota; a normal profile has a share of the disk.
  **`/tmp` now counts against the browser's storage quota.**
- XFCE desktop (`t-x11-desktop.sh`, `HOOK=./t-caps-hook.mjs KERNELMB=2048`): 4 of 4 ok in all three browsers.
- pjdfstest on the scratch folder (`t-tmp-pjd.sh`, through the images device as Linux mounts it): 8,750 of 8,798 checks passed in Chromium
  and Firefox, 8,692 in WebKit, the same as on browser storage before (8,750 / 8,750 / 8,691). The `/root` disk image passes 8,748.
- Fifos and unix sockets in `/tmp` work (`t-tmpmem.mjs`: mkfifo, Python's AF_UNIX bind/connect, `S_ISSOCK`). Small files in `/tmp` are slower:
  50 files and a tar take 73 to 77 ms instead of 9 to 12.

`t-idlemem.mjs` (`TIMING=1 IDLE=30`), idle after the commands, MB, two turns each; 11 of 11 ok in every run:

| | before | after |
|---|---:|---:|
| Chromium | 813, 765 | 751, 748 |
| Firefox | 1,107, 1,130 | 1,053, 1,088 |
| WebKit | 865, 846; later 894, 842, 851 | 1,028, 1,040; later 1,008, 797, 1,040 |

WebKit is not settled. In most runs after the change it is 150 to 200 MB higher at idle, but one run was 797; in another window, one run each
of 4 GB, 4,090 MB and 2,048 MB measured 1,049, 1,014 and 1,026. The higher runs come with any RAM size below 4 GB (3,072 measured the same
as 2,048), not with `/tmp` on disk (`/tmp` alone: 821, 818). The wasm memory's maximum is not the cause: it is 4 GB again and nothing changed.
Not explained.

Full check on the final code (`sh full.sh`): t-fork 18, mods 15, stop 13, t-start 16 ok, 0 FAIL, in Chromium, Firefox and WebKit.

Seen in passing, not changed: after a clone into `/root` (the walios bridge), `git status` lists `*.sh` files as changed, because the bridge
marks `*.sh` as 0755 as walios does.

# Where an idle tab's memory goes (pg-mem-attr, 2026-12-20)

Answer: an idle Penguin tab now costs 792 / 1,099 / 804 MB (Chromium / Firefox / WebKit, `t-idlemem.mjs`, `IDLE=30`), walios 225 / 568 / 310 in the same window
(before: 872 / 1,210 / 1,086). Four cuts: busybox applets as hard links, 8 images slots, one virtual CPU, kernel-thread workers without the
programs' code. The "unexplained" 374 MB in Chromium was mostly workers costing 7.3 MB each in use (not 4.7) and about 45 of them, plus
the test's off-the-record profile holding 93 MB of OPFS and HTTP cache in RAM, images (29) and the host page (15). Table below.

Test: `t-memsteps.mjs` (new): the same host as `t-idlemem.mjs`, marks after each step, the Mac's footprint summed over the browser's
processes and split by footprint category, Penguin's own counters, `vmmap` of the content process (`VMMAP=1`) and V8's heaps per isolate
(`GCTRACE=1`, Chromium). `MODE=bare`: the kernel alone (init is `sleep`, no pengd, no devices; `DEVS=files,pkg,net` adds the devices).
Default `restMs` 3000 there, so every mark is after the rest.

## Every worker of an idle tab (1 CPU, Chromium, `WLIST=1 PENGUIN_OPTS='{"restMs":20000}' t-memsteps.mjs`)

About 41 isolates in V8's trace. Activity: messages the Linux worker exchanged with it in the 30 s idle period, or context switches of the
Linux task. The probes themselves (two `ctl` runs) account for the activity of pengd, khvcd and kworker/u4:0 (hvc).

| worker | idle activity | could start on first use? |
|---|---|---|
| the page | | no |
| host worker (sandpie's, here the test's) with walios-backend.js | | no |
| walios's opfs-worker (host side) | | not Penguin's |
| machine-worker.js (the tab's Linux) | | no |
| swap-worker.js | 0 messages | no: it also runs the tick (timers, preemption) whenever a program runs |
| pkg (packages device, pkg-worker.js) | 22 / 22 messages | no: in use (hostcalls, Python's files) |
| net-worker.js (network device) | 0 messages | not safely: it is the virtio-net device itself (queues live there), probed at boot |
| fs-wbridge, fs-wimage (walios's /root bridge and disk image, fs-worker.js) | 0 messages | not safely: each is a virtio-fs device, mounted at boot; and /root is used by most runs |
| all four device workers together | | they cost 14 / 22 / 16 MB (Chromium / Firefox / WebKit; kernel alone with and without them) |
| fleet: 2 idle workers (restKeep 2) | | could be 0 (9 MB in Chromium), at the cost of the next start making a worker |
| fleet: pengd | 189 switches (the probes) | no |
| fleet: busybox sh (the terminal) | 0 | no |
| fleet: sleep (the conversation's namespace holder) | 0 | no |
| fleet: sh, the packages helper | 22 | no |
| fleet: sh /sbin/penguin-autostart (X11 starter, reads the fifo /run/autostart) | 0 | yes in principle, but the adapter writes the fifo with O_NONBLOCK and fails at once when nobody reads: starting it on demand needs a change in wali-adapter.js or pengd (one worker, about 5 to 7 MB, and its program block) |
| 16 kernel threads (below) | | |

Kernel threads at idle, 1 CPU (context switches in 30 s), and what could remove them:

| thread | switches | removable by |
|---|---:|---|
| kthreadd | 0 | nothing |
| pool_workqueue_release | 0 | nothing (workqueue core) |
| rcu_sched | 17 | config: TINY_RCU (needs CONFIG_SMP=n, no preemption) |
| migration/0 | 0 | config: CONFIG_SMP=n |
| cpuhp/0 | 0 | config: CONFIG_SMP=n |
| ksoftirqd/0 | 10 | nothing |
| kworker/0:0, kworker/0:1, kworker/0:0H | 0, 38, 0 | nothing: each per-CPU pool keeps idle workers |
| kworker/u4:0, u4:1, u4:2, u5:0 (unbound pools) | 29, 0, 0, 0 | nothing; idle ones beyond 2 per pool end by themselves after 5 minutes (IDLE_WORKER_TIMEOUT) |
| kswapd0 | 0 | nothing (reclaim) |
| khvcd | 108 | nothing (hvc consoles) |
| kdevtmpfs | 0 | config: CONFIG_DEVTMPFS=n, with a static /dev in the initramfs (mknod for hvc1, virtio devices) |

No command-line option removes any of them. CONFIG_SMP=n with TINY_RCU and no DEVTMPFS would remove 4 threads (about 22 MB in Chromium,
32 in Firefox): a kernel build, and whether tombl's arch builds without SMP is not known. Not built.

No worker was made lazy: none of the idle ones could be without moving a virtio device off its worker or changing the adapter. Checks on
this code (worker list in the Linux worker, `mem(list)` in tab.js): `sh full.sh` 18 / 15 / 13 / 16 ok, 0 FAIL, in all three browsers;
`t-idlemem.mjs` 11 of 11, idle 782 / 1,095 / 819 MB.

## Steps, MB (whole browser, before the cuts, 2 CPUs; one run each, Mac mini)

| step | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| empty page | 44 | 338 | 91 |
| host page with walios-backend.js | 59 | 377 | 103 |
| kernel alone (init `sleep`, no pengd, no devices) | 429 | 726 | 437 |
| + devices (files, packages, network) | 443 | | |
| Linux up with pengd and the devices | 594 | 872 | 608 |
| a terminal shell (pty `sh`, first conversation) | 721 | 1,004 | 792 |
| one command typed in it | 712 | 1,009 | 733 |
| Python typed in it | 1,002 | 1,168 | 928 |
| idle 30 s | 879 | 1,171 | 898 |
| walios, same steps, idle | 221 | 507 | 281 |

## Parts of the idle tab, MB (before the cuts)

Chromium (862 MB that run; footprint tags: 14 = PartitionAlloc, Chromium's malloc and ArrayBuffers; 16 = V8, which holds the wasm memories):

| part | MB | how known |
|---|---:|---|
| empty browser | 44 | |
| host page, walios-backend.js | 15 | step "host" |
| browser process: Playwright's off-the-record profile keeps OPFS (Python's tars) and the HTTP cache in RAM | 93 | 106 MB vs 23 with a persistent profile (`PERSIST=1`); walios loses 40 the same way. Not there in a normal profile |
| kernel memory | 165 (206 in other runs) | vmmap: every page of its 16 to 41 MB grow steps is dirty; Linux uses 85 to 100 of it (slab 42, page cache 22 to 32, stacks 4) |
| pool (programs' memory) | 142 | vmmap dirty; `touched` says 151 |
| images (fast.js) | 29 | vmmap: 16 MB of scratch slots, all dirty, + Python 11 + busybox 2 |
| wasm code | 12 | vmmap, rwx regions |
| JS heaps, about 45 isolates | 139 | V8 tag minus the above; V8's trace: 145, median 2.8 per isolate |
| workers' native memory (Blink, isolates), about 45 workers | 190 | PartitionAlloc of the renderer above the host step, minus a Python copy |
| a copy of Python's bytes | 11 | vmmap |
| other processes | 22 | |
| unexplained | 0 to 10 | |

So the parts the reviewer had (workers 141, kernel 206, pool 107) missed: workers cost 7.3 MB each in use, not 4.7 (heaps that grew
with work, and about 45 workers, not 30: the host's, the devices', the swap worker); the profile in RAM (93); images (29); host (15).

Firefox (1,171; all "Untagged" in footprint; vmmap of the content process): kernel 206, pool 112, images 27, two copies of Python's bytes 22,
wasm code 56, page tables 16; the rest of the content process, about 365, is the workers (45 at about 8: t-workermem's 7.9). Parent process +33.
WebKit (898; everything is "WebKit Malloc"; vmmap): kernel 165, pool 112, images 18, JIT code 22, JavaScriptCore heaps (JS VM reservations) 70;
about 440 MB of WebKit Malloc is not split (no per-worker trace in JavaScriptCore). Kernel alone it is 5.8 MB per worker; it grows with every program run.

Slopes (kernel alone, Chromium): a kernel-thread worker 5.4 MB (3.3 native, 1.9 V8), an idle worker 2.8 to 4.5, the devices 14,
one virtual CPU less: 6 workers and 21 MB of kernel memory (386 vs 429). Per worker (t-workermem, 40 workers): Chromium 2.8 empty + 1.0 bundle
+ 0.9 kernel instance; Firefox 2.8 + 4.2 + 0.9; WebKit about 1 to 2.

Tried, no effect: `slub_max_order=0` (slab stays 42.9 MB); `init_on_alloc=0 init_on_free=0` (already off). Why every grown kernel page
is dirty though 80 % are zero was not found; not in the host code.

## Cuts (kept: the full check passed, below)

1. **Busybox applets as hard links in the initramfs** (`rootfs.mjs`, `cpio.mjs`, [other]): each of the 330 symlinks took a 64 KB page of
   the kernel's ramfs (Cached 22 MB at boot). `SYMLINKS=1` as before.
2. **8 scratch slots in `fast.js`'s images instead of 64** (2 MB instead of 16; all become dirty).
   1 and 2 together, Chromium idle, in turns: 927 / 931 -> 881 / 856; kernel memory 206 -> 165.
3. **One virtual CPU by default** (`kernel/machine.js`; `{ cpus: 2 }` for more). In turns, idle: Chromium 853 / 865 -> 792 / 825,
   Firefox 1,125 / 1,151 -> 1,085 / 1,051, WebKit 840 / 800 -> 795 / 800.
4. **Lighter workers** (`patch-light.mjs`, new, called by `patch-host.mjs`): the code only programs need (wali-adapter.js, to-block.js,
   wasi.js, wali-ffi.js) is `worker-user.bundle.js`, loaded (synchronous XHR, since exec asks inside a kernel call) the first time a
   worker runs a program; kernel threads never load it. Bundle 243 KB -> 92 + 163. `LIGHT=0` as before. In turns (1 CPU), idle:
   Firefox 1,093 / 1,121 -> 1,056 / 1,052, Chromium 829 -> 771, WebKit 790 -> 852 (one round; WebKit drifts about 40 between runs).

Checks on the final code (Mac): `sh full.sh` (4 CPUs) and the same four runs with 1 CPU: t-fork 18, mods 15, stop 13, t-start 16 ok,
0 FAIL, in Chromium, Firefox and WebKit. `t-idlemem.mjs` 11 of 11 in all three:

| `t-idlemem.mjs`, MB, Penguin / walios | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| empty browser | 44 / 44 | 342 / 342 | 92 / 89 |
| idle after the commands | 792 / 225 | 1,099 / 568 | 804 / 310 |
| Python with 300 MB, at its end | 1,115 / 552 | 1,424 / 895 | 1,079 / 567 |
| 15 s later | 1,109 / 220 | 1,430 / 577 | 1,079 / 556 |
| the commands again, then rest | 1,063 / 217 | 1,411 / 573 | 1,029 / 261 |

## Not done, by size

- Kernel memory: 165 MB for 85 to 100 in use; pages Linux touched once stay. Needs the kernel port (where its page allocator places
  pages, or giving pages back): not in scope.
- Workers: about 45 at 5 to 8 MB. Fewer kernel threads need tombl's arch (threads that do not each hold a worker).
- Pool: the high-water of programs' memory; a second memory for large programs (not built, out of scope) would give back what a large
  program used once it ends (about 330 MB after the 300 MB Python, 0 at this idle, since nothing large ran).
- WebKit's ~440 MB of malloc: not split.
- Python's bytes are kept 2 to 3 times (11 MB each): images, the compiled module, and one worker's copy.

# Idle memory of a tab (pg-idle-mem, 2026-12-20)

Answer (round 3): an idle Penguin tab costs 872 / 1,210 / 1,086 MB (Chromium / Firefox / WebKit); walios 224 / 555 / 290 in the same window.
Python's folders are writable again (`pip install` works) without giving back the device files' savings. The pages of a finished large program
cannot be given back by zeroing them: measured, no browser's memory goes down. Round 2 measured 888 / 1,153 / 1,056 (walios 229 / 577 / 305)
in another window; the two rounds' Firefox and WebKit numbers differ by 30 to 60 MB, inside the drift between windows, and were not taken in turns.

Round 3 (this section's first lines; the rest of the notes is rounds 1 and 2, updated where round 3 changed them):
- `/py` and `/site-packages` placed from the device were links to read-only files: writing failed (EROFS), so `pip` (walios's wrapper
  bootstraps it into `/py`) failed. Now each is an overlay: the device's files below, a tmpfs folder above, one per root (base and each
  conversation). Files: `pkg-lazy.js` (`MNT`, `mountScript`), `pkg-worker.js` ([other], 2 lines), `kernel/guest/session.sh` ([other], 3 lines).
  Test `t-pyrw.mjs`: 13 of 13 in Chromium, Firefox and WebKit. Not working: removing a folder or renaming a file that comes from the device;
  the kernel's tmpfs cannot do it (details below), as it already could not for the base's files inside every conversation.
- Zeroing freed pool pages: no drop in footprint or resident memory in any browser (numbers under "Not done").
- Checks with this code: `sh full.sh` 18 / 15 / 13 / 16 ok in all three browsers; `t-idlemem.mjs` 11 of 11 in all three; `t-pkg-walios.mjs`
  14 of 15 in all three (the miss is `node`, as before). Python's first run: 1,116 / 1,341 / 1,020 ms (round 2: 977 / 1,271 / 903).

Round 3, every mark, Penguin / walios, MB (`TIMING=1 IDLE=30`, Penguin and walios taking turns per browser):

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| browser, empty page | 44 / 44 | 339 / 343 | 90 / 90 |
| idle after the commands | 872 / 224 | 1,210 / 555 | 1,086 / 290 |
| Python with 300 MB, at its end | 1,212 / 548 | 1,552 / 858 | 1,376 / 548 |
| 15 s later | 1,231 / 235 | 1,549 / 540 | 1,380 / 542 |
| the commands again, then rest | 1,179 / 213 | 1,534 / 529 | 1,355 / 246 |

Changed, in two rounds:
1. 2 virtual CPUs by default (it was `navigator.hardwareConcurrency` up to 8: 8 on the Mac mini); one pool of unbound kernel workers
   (`workqueue.default_affinity_scope=system`); the machine rests: 20 to 25 s after the last program start, idle workers beyond 2 end.
   Files: `fast.js`, `patch-fast.mjs`, `kernel/machine.js`, `kernel/machine-worker.js`, `kernel/tab.js`.
2. Python's files are no longer unpacked into the kernel's RAM: the packages device serves companion tars read-only (`pkg-lazy.js`, hooks in
   `pkg-fs.js` and `pkg-worker.js`). A new kernel (release `penguin-kernel-16`, vmlinux `85b811d6`, `kernel-build/kernel.json`) runs 11 fewer
   kernel threads and grows its memory in steps instead of doubling (`kernel-build/patches/fewer-kthreads.patch`, `grow-in-steps.patch`,
   `penguin.config`).
Tests: `t-idlemem.mjs`, `t-workermem.mjs`, `t-rest-hook.mjs`.

## Numbers

`TIMING=1 IDLE=30 BROWSER=<b> ENGINE=penguin|walios node -r ./pw-159.cjs t-idlemem.mjs`, Mac mini. The page starts a classic worker that loads walios's
`walios-backend.js`, as sandpie does; for Penguin it also loads `kernel/tab.js` and calls `PenguinTab.patch()`, so both engines get the same
`wali-worker.js` messages. Five commands (`echo`/`ls`, `seq | sort`, `tar` of 50 files in /tmp, a file in /root, `python3 -c "import json"`), then
30 s of rest, then the memory of every process the browser started, summed (`footprint`, MB). Then a Python that fills 300 MB, the same
15 s later, the five commands again and 30 s of rest.

Idle after the commands, MB:

| | walios | start | round 1 | Python's files as device files, old kernel | now (and new kernel) |
|---|---:|---:|---:|---:|---:|
| Chromium | 229 | 1,441 | 1,147 | 959 | 888 |
| Firefox | 577 | 1,836 | 1,455 | 1,281 | 1,153 |
| WebKit | 305 | 2,390 | 1,393 | 1,148 | 1,056 |

- "start": this tree with `PENGUIN_OPTS='{"cpus":8,"restMs":0}'`, the old defaults, taking turns with round 1's code (Firefox and WebKit `IDLE=25`).
- The last two columns and walios: one window, old kernel / new kernel / walios taking turns per browser. Runs hours apart drift by up to
  300 MB, so compare columns only within that window or in turns.

Every mark, now / walios, MB:

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| browser, empty page | 44 / 44 | 338 / 335 | 92 / 76 |
| idle after the commands | 888 / 229 | 1,153 / 577 | 1,056 / 305 |
| Python with 300 MB, at its end | 1,226 / 551 | 1,531 / 903 | 1,404 / 561 |
| 15 s later | 1,235 / 223 | 1,534 / 585 | 1,440 / 556 |
| the commands again, then rest | 1,184 / 217 | 1,505 / 581 | 1,375 / 260 |

All 11 checks of the test passed in every run (the commands, the 300 MB program, the commands again after the rest). Python's first run:
977 / 1,271 / 903 ms (Chromium / Firefox / WebKit) with its files on the device, 905 to 956 ms in Chromium before; its next runs 31 to 41 ms both ways.

## Where an idle Penguin tab's memory goes now

Chromium, 2 CPUs, new kernel. Parts that `t-idlemem.mjs` reports (`mem` of `kernel/machine-worker.js`, `/proc` inside Linux) and experiments, MB:

| part | size | how known |
|---|---:|---|
| workers | about 30 alive: 26 Linux tasks (21 kernel threads), 2 idle, the swap worker | each one 4.7 in Chromium, 7.9 in Firefox, 1 to 2 in WebKit (`t-workermem.mjs`, 40 workers; Firefox: 2.5 for the worker, 4.4 for the host's 242 KB worker bundle, 1.0 for the kernel instance) |
| kernel memory | 206 reserved (Firefox 165), 41 to 48 non-zero | it was 448 with Python's files unpacked, 224 without |
| page cache | 32 | "Cached": the files read, now reclaimable |
| shared program memory | 85 to 107 touched at idle; 397 to 446 after the 300 MB program | the pool's `touched` |

Kernel threads left (21): `kthreadd`, per CPU `cpuhp`, `migration`, `ksoftirqd`, `kworker/N:0`, `kworker/N:0H`, `kworker/N:1`; `kworker/u8:0..2`,
`kworker/u9:0`, `kswapd0`, `khvcd`, `kdevtmpfs`, `pool_workqueue_release`, `rcu_sched`. Gone: the 8 rescuers (`kworker/R-*`), `rcu_exp_gp_kthread_worker`,
`rcu_exp_par_gp_kthread_worker/0`, `hwrng`.

## Python's files as device files (`pkg-lazy.js`)

tombl's arch allows only 64 KB pages (`HAVE_PAGE_SIZE_64KB`), so every file in RAM takes at least 64 KB, and the base is ramfs: Python's three
bundles (`pylib`, `walios-extras`, `walios-ext`: 1,953 files, 36 MB) took 152 MB unpacked, never given back, and the kernel's memory doubled to 448 MB.
Now `pkg-worker.js` hands a companion tar (and a tar of `apk add` or Python's import miss) to `pkg-lazy.js`, which indexes it and keeps its bytes in
OPFS (in memory if OPFS fails); the packages device (`pkg-fs.js`) serves it read-only under `/.walios/lib/<view>/<path>`, and the helper makes the
tar's prefix an overlay of those files with a writable tmpfs folder above (round 3; before, a link there, which made `/py` and `/site-packages`
read-only and broke `pip install`). Linux keeps only what is read, in its page cache, which it can reclaim; only what is written costs RAM.
- The guest's side is `/run/pg/lz/mnt.sh` (its text is `MNT` in `pkg-lazy.js`; every placing script writes it). Each root has its own overlay
  of a prefix: the base (`/py`), and every conversation (`/run/pg/s/<sid>/m/py`, with the base's written files between the device's files
  and its own), so what a conversation writes stays its own, as with the rest of its files. `guest/session.sh` lists each conversation's root
  in `/run/pg/lz.roots`, marks it shared and starts the namespace as a slave, so a prefix placed in the base later reaches running
  conversations; at a conversation's start `mnt.sh root` mounts what is already placed.
- Tars with the same prefix merge (`/site-packages`: extras, then numpy); the overlay is mounted again each time, so Linux and Python's caches
  see the new files. A conversation's own tar goes to a view of its own (it also shows the base's).
- Only when the prefix does not exist, is an empty folder or is such an overlay already; a tar into `/` (farm modules) or into a real folder is
  unpacked as before.
- What works on these folders now (`t-pyrw.mjs`): writing a file, editing a module, removing a file, `pip` (bootstrapped by walios's wrapper)
  installing a wheel, a conversation seeing the base's changes and keeping its own. What does not: removing a folder that comes from the
  device (EIO) and renaming one of its files (EINVAL). An overlay needs xattrs and whiteout renames on its upper folder for those, and this
  kernel's tmpfs is ramfs (`CONFIG_TMPFS_XATTR` cannot be set: Actions run 50601255031). The same was already true inside every conversation
  for any file of the base, before this work. A file written costs at least 64 KB: pip bootstrapping itself wrote 58 MB.
- Names and attributes are kept a day by Linux (the files never change). `?nolazy` on the packages worker's URL: always unpack.
- Checks: `t-pkg-walios.mjs` 14 of 15 in Chromium, Firefox and WebKit, as before (the miss is `node`, as before).

## Kernel (`kernel-build/`, release `penguin-kernel-16`)

- `fewer-kthreads.patch`: no workqueue rescuers (`init_rescuer()` makes none; `send_mayday()` and `destroy_workqueue()` already handle a
  workqueue without one) and no expedited-RCU kthread workers (`synchronize_rcu_expedited()` then drives the grace period in its caller,
  the path it takes during boot; with one leaf node the par worker was never used). 10 threads that only slept.
- `penguin.config`: `# CONFIG_HW_RANDOM is not set` (the `hwrng` thread; the devicetree's `rng-seed` initializes the random driver).
- `grow-in-steps.patch`: the kernel's memory grows by a quarter, 16 to 64 MB at a time, instead of doubling (tombl doubles so that WebKit,
  which can crash when a shared memory grows while another worker drops an instance, sees few grows). 224 -> 206 MB in Chromium and WebKit,
  165 in Firefox.
- Built by Actions run 50581417443 (on a push to this branch: `penguin-kernel.yml` now also builds `pg-idle-mem`), published with `publish-box.sh`.
  On the runner: `t-kernel.sh` 5 ok, `t-fork.sh` 18 ok, `t-start.sh` 16 ok. Kernel thread starts at idle: 36 -> 25.

## The rest (`fast.js`)

Every program start counts in a word of the fleet's table (`STARTS`); kernel threads count apart (`KSTARTS`) and do not keep the machine awake. The fleet (in the thread that boots Linux) looks every 5 s: if nothing started
for `PENGUIN_REST_MS` (20,000; 0: never), it takes idle workers beyond `PENGUIN_REST_KEEP` (2) away from the others (the same compare-and-swap that
hands a worker a program, so none is taken twice), READY ones first, and tells them to end. Such a worker gives its spare block back to the shared
memory and closes itself. While resting the fleet makes no new idle workers; the next start makes what it needs and ends the rest.
`kernel/machine.js` takes `restMs` and `restKeep` as options; `cpus` too (`PenguinTab.options = { cpus: 4 }` or `self.PENGUIN_MACHINE`).

## Checks (final code, new kernel, Mac)

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| `t-fork.sh` | 18 ok | 18 ok | 18 ok |
| `mods.py` with numpy | 15 ok | 15 ok | 15 ok |
| `stop.sh` with numpy | 13 ok | 13 ok | 13 ok |
| `t-start.sh` | 16 ok | 16 ok | 16 ok |
| `t-idlemem.mjs` (Python through the packages device, commands after the rest, the 300 MB program) | 11 ok | 11 ok | 11 ok |
| `t-pkg-walios.mjs` (the miss: `node`, as before) | 14 of 15 | 14 of 15 | 14 of 15 |

`sh full.sh` (the first four) does not use the packages device: its packages are in the root image. Earlier, with round 1's code: the same four in
Chromium with the rest after 0.5 s (`HOOK=./t-rest-hook.mjs`): 18, 15, 13, 16 ok; Node: `t-fork.sh` 18 ok.

## Not done, by size

1. **Memory of a finished large program** (about 330 MB after the 300 MB Python, for the tab's life): its pages in the one shared memory stay
   touched, and no browser can drop pages of a shared memory. Zeroing them does not help either, measured again in round 3 (`TIMING=1
   t-realmem.mjs 600`, Mac, MB own / in RAM): Chromium 658 / 879 with 60 blocks of 10 MB ended, 664 / 885 after filling them with zeros and
   5 s; Firefox 964 / 1,629 then 966 / 1,633; WebKit 673 / 948 then 674 / 954. No engine has `memory.discard`. Dropping the whole memory
   gives it back in Chromium (53 / 278) and Firefox (355 / 1,023), not in WebKit (667 / 955). Only a second shared memory that is dropped when empty would give it back
   (penguin-memory's idea below); separate memories per program are ruled out (owner, 2026-12-17).
2. **Workers** (about 30 alive, 4.7 / 7.9 / 1 to 2 MB each): each Linux task is a browser worker for its whole life. The 21 kernel threads left
   come with the kernel's design (per-CPU threads, idle kworkers: the workqueue keeps 2 idle per pool); fewer would mean kernel threads that
   do not each hold a worker, a change in tombl's arch. Firefox: a lighter bundle for kernel-thread workers (4.4 MB of each 7.9 there).
3. **Kernel memory**: 206 MB reserved for 41 to 48 MB non-zero; what Linux touched once (boot, page cache) stays.

# Shared memory: limits for threads, crowded memory, giving memory back, the tick (penguin-memory, 2026-12-17)

Files: `pool.js` (rewritten), `swap-worker.js`, `patch-blocks.mjs`. Changed in others' files: `patch-fast.mjs` (3 lines, see the end), `queue.mjs` (1 line).

| point | result |
|---|---|
| 1. threads without protection | solved, `t-limit.sh` |
| 2. crowded memory | solved, `t-pool.mjs`, `t-crowd.sh`, `t-busy.sh` |
| 3. giving memory back | not possible in today's browsers; the highest page used is kept low instead, `t-realmem.mjs` |
| 4. the 10 ms tick | stops when nothing runs, `t-idle.sh` |

## One mechanism for points 1 and 2: the gate

Every block has a GATE word. Whoever needs a block that somebody holds closes its gate and sets the block's loop-check word. Each
thread that runs lets the block go at its next loop check (`Block.ticked`) and waits at the gate; a thread in a system call has let go already.
When nobody holds the block it can be resized, moved or sent out, then the gate opens. Each thread comes through `Block.acquire` and gets the
new place and the new limit before it runs on.

1. **Threads.** A block with threads grows only this way, so no thread runs with an old limit and every program has a limit check now.
   No room is reserved in advance and there is no size to agree on. When only one thread runs (Python: the others wait for its lock) there is
   nobody to wait for and no gate is needed.
   A thread that hits the limit now ends its whole program with signal 11. Before, only that thread ended and the rest of the program hung.
   On the old build `t-limit.sh` ends in a kernel panic: the wild write reached `init`.
2. **Crowded memory.** A program that waits for room first looks for a free place, then for waiting blocks that can be moved together, then for
   waiting blocks to send out. If running programs are in the way, the one that has waited longest closes the gates of those that had at least
   100 ms, sends them out and takes their place. So programs that do not fit together take turns, and "no room to bring a program back" is gone:
   a program waits for its turn instead. I did not see that error on the old build either; it passed `t-crowd.sh` and `t-busy.sh` too, with more moving.
   - ENOMEM: when the request is larger than the whole shared memory, or the swap worker cannot store more. A start or fork fails with -12.
   - The browser may refuse to enlarge the memory. Before, that was an uncaught error. Now the size reached is taken as the size of the shared memory
     and programs take turns in it. Tested with a memory that ends at 100 MB while 400 MB were configured (`t-pool.mjs 400 12 6 100`).
   - **WebKit froze** in crowded memory: the page and all its workers stopped, 8 of 12 runs of `t-crowd.sh` and `t-busy.sh`. The swap worker made a new buffer for
     every program moved out, and WebKit frees none of them while that worker never rests; one run said "[swap] Out of memory" after about 90 move-outs.
     The old build makes its buffers the same way. Now it uses 1 MB pieces again and again: 6 of 6 runs finished.
   - A worker's view of the shared memory can be too short after another worker enlarged it. All uses in `pool.js` refresh it first now.
   - Two more bugs: a page that had been a block's header or spare page could be handed out as new memory without being zeroed;
     the swap file never joined its free parts. When the file is full, programs are now kept in ordinary buffers.

Rules against deadlocks are at the top of `pool.js`. The lock is never held while waiting for a program. Who waits holds no block; the one
exception is a fork, which holds the parent: it never waits, and its copy starts moved out if there is no room.

## Giving memory back

`TIMING=1 node -r ./pw-159.cjs t-realmem.mjs 600` fills 60 blocks of 10 MB, drops them, fills them again. Memory of the browser's processes as the Mac counts it
("footprint"), in MB:

| | Chromium | Firefox |
|---|---:|---:|
| 4 GB reserved, nothing used | 53 | 366 |
| 60 programs of 10 MB | 657 | 969 |
| all ended | 657 | 956 |
| the same again | 657 | 961 |
| ended, filled with zeros, 5 s later | 664 | 965 |
| the whole shared memory thrown away | 53 | 353 |

WebKit (on the PC, 30 blocks of 10 MB, memory in RAM): 152 MB with nothing used, 469 with the programs, 469 after they ended, 489 after the whole memory was
thrown away (measured 2 s later; it may come back later). Windows counts the reserved 4 GB as promised memory from the start (1,063 to 5,187 MB).

- Reserving 4 GB costs nothing. A page costs real memory from its first use until the whole memory is thrown away. Zeroing does not help.
- No engine has `memory.discard`. The swap worker looks for it and, if it exists, gives free pages back after 1 s of rest. That path has never run: untested.
- What does give it back is dropping the whole memory. A fresh memory for new programs, with the old one dropped when its last program ends, would work
  in principle. Not built: idle workers and their ready program instances keep the old one alive, and WebKit does badly with several memories.
- Kept low instead: pages used before are reused first, lowest first; a small waiting neighbour steps aside when a block grows, rather than the big block
  moving to new pages; waiting blocks are moved together if that is cheap. `touched` in the counters is the number of pages ever used, the most this can cost.

| highest page (64 KB each), Chromium, 4 GB, one run each | before | now |
|---|---:|---:|
| `t-fork.sh` | 1,888 | 1,591 |
| `t-mods.py` | 3,161 | 3,023 |
| `t-crowd.sh`, 20 programs | 48,203 | 50,230 |
| `stop.sh` with numpy | 33,718 | 48,693 |

`stop.sh`: the numpy program is killed after a fixed time and no block is moved whole any more (0 moves), so this is most likely what the program itself asked for by
then; one run gave 34,082. Not traced further. `t-crowd.sh` asks for 2,000 MB at once in some programs, which decides its number. `t-start.sh` varies from run to run (2,487 and 4,626 now, 5,623 before).

## Replacing the whole memory when nothing runs: not built, the shell cannot be carried over

**Why not.** walios builds busybox with Asyncify for `fork` only (`build/os/busybox/build.sh`: `asyncify-imports@wali.SYS_fork`, `asyncify-ignore-indirect`). 288 of 2,983 functions can be
unwound. The functions that really wait in `read`, `poll`, `wait4`, `rt_sigsuspend` and `nanosleep` cannot. `t-unwind.mjs` runs the real shell with stub system calls, types "ech" and then leaves the wait at
the prompt by Asyncify. With each of three answers (nothing, EINTR, input ended) the shell crashes with `unreachable`. The same shell works when it is left alone.
In simpler cases (`read x`, `sleep`) the program does unwind, back to the last function that can; a rewind (not tried there) would start everything below it again from its beginning.
At the prompt that would be the line editor, with the half-typed line lost. So this cannot be made safe from outside busybox.

**Does a browser let go of the old 4 GB?** `t-release.mjs`, Mac, run alone, 600 MB used, MB of the browser's processes:

| | empty page | used | 2 to 3 s after its workers ended | 20 replacements in a row, 300 MB each |
|---|---:|---:|---:|---|
| WebKit, page never had the memory | 92 | 668 | 52 | stays at 358 |
| WebKit, the page passed it on | 95 | 669 | 653 | refused from round 14 on, 5,238 |
| Chromium, the page passed it on | 46 | 655 | 650 | grows to 6,670 |
| Firefox, the page passed it on | 349 | 958 | 955 | grows to 6,976 |

Chromium without the page: 655 back to 51, 20 replacements stay at 366 (this run shared the Mac with other runs; its "empty page" number was wrong because of that).
- Every worker that had the memory must be ended. Dropping the reference is not enough: after 9 s all of it was still there, in all three.
- The page must never have the memory. Today it does (`createPool` runs in the page).
- Firefox does not pass a shared memory through a MessagePort ("messageerror"), so there the page has to pass it on. `t-realmem.mjs` got it back in Firefox by making 2 GB of garbage in the page. Workers started by the
  keeper worker instead of by the page might avoid that: not tried.
- `ps` does not show WebKit's reservation, so for WebKit "released" rests on the footprint and on 20 replacements without a refusal.

**What could work instead** (an idea, nothing built): the same design in every browser, but two shared memories. Small one: busybox programs, so init and the shell. Large one: all others. `exec` chooses, a fork stays where its
parent is. When the last program in the large one has ended, its workers are ended and it is made new; nobody has to be carried over. Limits: an idle Python or server keeps the large one, and a busybox program that needs much (`sort`)
leaves its pages in the small one. Kernel threads' workers must not get the memory, and both points about the page above apply.
The other way is building busybox in walios with Asyncify on its waiting calls too. That is a change in walios, and it costs speed: its build notes measured `sort -n` at 3.5 and 4.6 s now against 6.9 and 6.4 s with nearly everything covered.

## The tick

When no program has run for three ticks, the swap worker sleeps without a timer. A program that starts to run looks at one word (QUIET) and wakes it.
`t-idle.sh`, 11.7 s with about 10 s of waiting: 109 ticks with one virtual CPU, 106 with four. Before it was one every 10 ms. Timers and `kill` work after the rest.

## Speed

Chromium on the Mac, three rounds taking turns, best of each:

| | before | now |
|---|---:|---:|
| bench.py, 7 workloads, ms | 442.2 | 429.2 |
| a then pipe to b, us | 2450 | 850 |
| fork (true), us | 1333 | 1333 |
| fork then exec, us | 1600 | 1350 |
| getppid, us | 0.33 | 0.34 |
| open+read+close, us | 2.4 | 2.42 |
| pipe write+read, us | 1.33 | 1.36 |
| read 64 B, us | 0.63 | 0.65 |
| start /bin/true, us | 566 | 600 |
| stat, us | 1.83 | 1.92 |

## Checks

Final build, `sh full.sh 1` and single runs. All without a failure.

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| `t-fork.sh`, 4 GB | 18 | 18 | 18 |
| `mods.py` | 15 | 15 | 15 |
| `stop.sh` (with the numpy check) | 13 | 13 | 13 |
| `t-start.sh` | 16 | 16 | 16 |
| `t-limit.sh` | 7 | 7 | 7 |
| `t-crowd.sh`, 12 programs in 160 MB | 13 | 13 | 13 |
| `t-busy.sh`, 160 MB | 6 | 6 | 6 |
| `t-idle.sh` | 2 | 2 | 2 |

Chromium: `t-fork.sh` with separate memories 18, five Pythons in 128 MB with the swap file 6, 30 Pythons in 256 MB 30.
Node: `t-fork.sh` in 32 MB 18 and in 4 GB 18, `t-swap.sh` in 128 MB 6, `t-npswap.sh` in 320 MB 4, `t-busy.sh` in 90 MB 6, 30 programs in 200 MB 31.
`t-pool.mjs` in 128, 250, 400 (ends at 100) and 1,000 MB: contents right, no lost blocks. Not run: the swap file in WebKit.

Threads that start and end again and again (`t-threads.sh`, reported by penguin-files as a hang with the old `pool.js`): 5 runs of 1,600 threads finish on this build (Chromium 4 and 1 CPUs, Firefox, WebKit), and 2 runs before that.
Shells that fork at the same time (`t-shells.sh`, their "can't fork: Not supported"): 4 of 4 runs right (Chromium 2, Firefox, WebKit). The WebKit runs of these two were on the PC.

## Not done

- JavaScript parts of a system call (ctypes calls, `dlopen`) use addresses the program gives without the limit check, so a bad pointer handed to them can still reach a neighbour.
- A C function that calls only itself, or converting a large `.so` at load time, does not look at the loop check; a thread that wants to grow waits for it, after 20 s it gets ENOMEM.
- How much real memory a browser allows cannot be asked. If it ends the page instead of refusing to grow (phones), nothing here can notice in time.
- If the swap file cannot be read back, that program is lost.

## Changes in patch-fast.mjs (penguin-webkit's file)

`take_spare` takes the ready block only if it can have it at once (`tryAcquire`), and a fork whose ready block cannot grow next to the parent gives it up and
makes an ordinary copy. Both avoid waiting for one block while holding another.

## For the merge

- penguin-webkit took its change to `pool.js` and `swap-worker.js` back (the slow `memory.grow` was only WebKit's Windows build), so there is no conflict with that branch. The 64 MB steps stay in here: tested, harmless, no longer needed.
- penguin-access moved the two header words. Take this version of `pool.js` and set `WORDS = 65532`; nothing else there knows the place. Not tested together.
