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

