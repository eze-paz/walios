# Shared libraries: XFCE from `.so` files instead of a static GTK per program

Branch `pg-shared-libs` (cut from `penguin` e8ceb82). Not merged into `penguin`; walios `main` unchanged.

## 1. Load-time linking in Penguin (done, tested)

Files: `ld-parse.js` (reads a module: dylink.0, imports with signatures, exports, `walios.*` sections), `ld-link.js` (the linker),
`ld-cache.js` (compiled modules shared by the tab), `wali-adapter.js` (calls it), `[other]` `fast.js` / `patch-fast.mjs` /
`patch-host.mjs` (share compiled libraries with the fast workers, copy `ld-*.js` into `host/`), `[other]` `to-block.js` (keeps the
`walios.ld|needed|fpcast|slots` custom sections).

How a program finds and links its libraries:
- Build time (`shlibs/ld-tool.mjs`) writes custom sections into each module: `walios.needed` (the `.so` names, from which library
  defines each import), `walios.ld` (JSON: imports with signatures, exports with signatures, needed, fpcast flag; survives `to-block`,
  which drops the name section), `walios.slots` (a library's own table slot for each exported function, so `&f` is one number
  everywhere), `walios.fpcast` (built with binaryen `--fpcast-emu`). A main linked with `--unresolved-symbols=import-dynamic` gets
  its dylink.0 stripped (`to-block` takes a module that starts with dylink.0 for a side module).
- Run time (`makeLinker`, before `_start`): breadth-first over `needed` (search `LD_LIBRARY_PATH`, `/usr/lib`, `/lib`,
  `/usr/local/lib`); each library is read through the guest file system, converted to a block module once, compiled once, cached in
  the tab by `path:dev:ino:size:mtime` (`ld-cache.js`, posted to every fast worker). Libraries are placed in the process's own
  block (memory base = the block's free room, table base = the table's end), instantiated dependencies first; the main's function
  imports go through a small generated wasm trampoline table (an unresolved symbol throws `unresolved symbol X (needed by Y)` when
  called, as with lazy binding); GOT.mem / GOT.func are filled across all modules; data relocations and TLS applied.
- Constructors: a priority-101 constructor in the program (`shlibs/test/ldhook.c`) calls `wali.__wali_ld_ctors`, so the
  libraries' constructors run after libc's and before the program's, dependencies first. Without the hook they run before `_start`.
- `fork`: the child relinks at the same addresses and keeps TLS (`ld.state(fork)` / `ld.relink`); a thread gets new TLS.
- `dlopen`/`dlsym(RTLD_DEFAULT)` fall back to symbols of the load-time libraries.
- fpcast: all GObject programs are built with `--fpcast-emu` (uniform table type). A library and main must agree; `makeLinker`
  refuses a mix, and generates fpcast thunks for imported functions placed in the table.

Test (`shlibs/test/`, built on Actions by `.github/workflows/penguin-shlibs.yml` job `test`, `shlibs/build-test.sh`):
liba.so, libb.so (needs liba), ldmain. 15 checks: constructor order A, B, main; data and function relocations across libraries;
`&f` equal in all modules; library calls back into main; cast call through the table; libc `malloc` from a library; TLS; thread
TLS; `longjmp` out of a library; errno; fork. `sh t-shlibs.sh <browser> fpcast`:

| | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| fpcast build, 2 runs each | 15 ok, 15 ok | 15 ok | 15 ok | 15 ok |
| plain build | 1 to 7 ok, then traps at 8 (cast call: needs fpcast, expected) | not run | not run | not run |
| start to first line (uptime) | 0.01 s second run | 0.01 to 0.03 s | 0.01 to 0.03 s | 0.01 to 0.03 s |

Bugs the desktop found that the test did not:
- A thread of a program with libraries froze the whole Linux (every CPU, `sleep` never returned, RCU stall). The thread's relink
  (in the worker's attach, before it holds its block) allocated TLS and logged unresolved symbols: both are system calls, made
  without the block. Now relink makes no system call: TLS for a thread is set up in `threadChild` after `blk.acquire()`
  (`ld.threadTls()`), and relink's `bind` is quiet. Anything else that reads the environment there (`wasm_get_args`) fails in a
  thread with -22, which ended a debugging trace's programs with SIGSEGV.
- Library memory handed out by `room()` is zeroed (the block's free room can hold an earlier program's bytes; `.bss` must be 0).
- `LD_DEBUG=1` prints to the host console what the loader did (libraries, addresses, table, constructors) and the first 600 system
  calls after it.
- Libraries with no indirect call had no table, and `to-block`'s loop tick (`call_indirect` on table 0) failed to compile: the build
  adds a table import (`ld-tool table`).

## 2. Building the desktop as side modules (Actions job `desktop`)

`shlibs/build-desktop.sh` on walios's farm runner (job `desktop` of `penguin-shlibs.yml`, triggered by `shlibs/request`):
- Package closure of `xfconf exo xfwm4 xfce4-panel xfdesktop thunar xfce4-settings mousepad ristretto xfce4-taskmanager` from
  `build/farm/plan.js`. The PIC static archives come from the overlays of the release chain the static desktop was built on
  (`farm-2026-12-02-138` ... `farm-2026-12-04-170`, later wins, as farm-wave.yml's base step), so both sides use the same code.
- Library packages: the program packages and their deps.json dependencies, transitively (run 12 took only the direct ones and had
  no libz.so). Every `lib*.a` there → `lib*.so` (`-shared --experimental-pic --shared-memory --unresolved-symbols=import-dynamic
  --export-all`; the farm compiles hidden). cairo's LD_PRELOAD tracers (libcairo-trace, libcairo-fdr) are left out: they define
  cairo and FreeType functions and won the lookup (xfwm4 aborted in cairo-trace's `FT_New_Face`). Each library then gets binaryen
  `--fpcast-emu` (32 params), the `walios.fpcast` / `walios.slots` / `walios.needed` sections, and a table import added by
  `ld-tool table` (wasm-ld `-shared` drops `--import-table`; a library with no indirect call had no table, and to-block's tick
  needs table 0).
- libc (all of libc.a, so pthread_create, dlopen, daemon resolve), libwali-farm.a and the sysroot's non-PIC libffi, libc++,
  libc++abi, libssl, libcrypto stay static in each program, and the program exports them for the libraries.
- Packages are rebuilt with `build/farm/build-one.sh` and a `wali-cc` wrapper (`wali-cc-shared.sh`) that links each program twice:
  as the farm does, and as `<out>.shlib` against the `.so` files. On the runner only, `wali-cc.real` drops an archive that has a
  library standing in for it after the archives' recorded `__wali_needed` lists are added (those lists put the static GTK back:
  xfce4-panel was 22,374,095 B, 4,577,184 B after).
- Result: GitHub release `pg-shared-libs-<run>` with `walios-shlibs.tar.gz` (the `.so` files), the package tarballs, `sizes.json`,
  `report-desktop.md`; the report is also committed back.

RESULT (run 16, release `pg-shared-libs-16`, commit 1d9e908; published to Dropbox under
`/walios-pkgs/pg-shared-libs/pg-shared-libs-16/<sha8>/`, `shlibs/published.json`):
- 198 libraries, 65,740,473 bytes (`walios-shlibs.tar.gz` 20,291,088 bytes). 29 programs relinked against them, 0 failed:
  495,638,702 → 97,768,037 bytes together (xfwm4 18,128,955 → 3,382,913; xfce4-panel 22,374,095 → 6,555,192; xfdesktop
  18,734,962 → 3,483,708; thunar 18,711,225 → 3,800,838). Each program still carries its libc, libc++, libffi, OpenSSL (about 2.8 MB).
- `shlibs/check-links.mjs` (offline, also run by the build into the report): 0 problems over the 29 programs.
- Runs 6 to 16 each found the next problem one at a time (owner unhappy about the count); from run 14 on, check-links found every
  remaining problem of a build at once without booting: run 13/14 39 (all zlib), run 15 59 (cairo-trace in 13 programs, -lz in 2,
  3 accepted xfconf helpers), run 16 0. Fixed on the way: plan.js output, non-PIC libffi/libc++, partial overlays (now the static
  desktop's release chain), `__wali_needed` putting the static GTK back, libraries without a table, libc symbols, transitive and
  `__wali_needed` library packages, `.lo` archive members, cairo's tracers.

## 3. Measurements

`sh t-shlibs-desktop.sh <browser> <static|shared> [png]`: the same package list as `desktop.sh`; boots Penguin, starts
`startxfce4-walios`, waits until xfwm4, xfce4-panel, xfdesktop and thunar run and the Xvfb screen has not changed for 5 s
(`shlibs/desktop-guest.sh`). Prints the download (package files, compressed and unpacked), the initramfs size, the times, the shared
memory the pool touched (`[pool] touched`, 64 KiB pages; Penguin programs have no `/proc/<pid>` VmRSS, they show as `{xfwm4}`).

Release 16; static and shared taking turns, two rounds per browser (plus the earlier static runs), best of each. Mac mini,
4 CPUs, BLOCKS=4095.

| | static Chromium | shared Chromium | static Firefox | shared Firefox | static WebKit | shared WebKit |
|---|---:|---:|---:|---:|---:|---:|
| download, compressed | 166,212,025 B | 84,349,559 B | 166,212,025 B | 84,349,559 B | 166,212,025 B | 84,349,559 B |
| download, unpacked | 448,564,517 B | 220,478,757 B | 448,564,517 B | 220,478,757 B | 448,564,517 B | 220,478,757 B |
| initramfs | 543,382,656 B | 241,174,176 B | 543,382,656 B | 241,174,176 B | 539,600,164 B | 239,816,412 B |
| X ready | 5.77 s | 5.77 s | 5.83 s | 5.82 s | 5.91 s | 5.82 s |
| settled (4 programs, screen still 5 s) | 20.99 s | 21.37 s | 21.12 s | 22.13 s | 18.86 s | 20.05 s (2 of 9 runs) |
| shared memory touched | 323,289,088 B | 458,227,712 B | 304,283,648 B | 487,194,624 B | 310,116,352 B | 458,096,640 B |
| runs that settled | 3 of 3 | 3 of 3 | 3 of 3 | 2 of 2 | 3 of 3 | 2 of 9 |

The screen is the same (`shlibs-desktop-<browser>-<static|shared>.png`). Download and image are about half; start and settle times
are within a second; memory touched is 135 to 183 MB more with shared libraries. Library data and bss are about 5.3 MB per process
(60 to 67 libraries each), so that is not most of it; not explained yet (candidates: one 64 KiB page at least per library per
process, `room()` zeroing pages a static program's bss would leave untouched, TLS per library per thread, malloc patterns).

### Memory, whole browser and pool (release 16, Mac mini, `MEM=1`; shlibs/mem-hook.mjs sums ps RSS and `footprint` over the browser's processes when the desktop settles)

Before the fixes below (best run; Firefox and WebKit from the second sampling round, after the hook learned to find WebKit's XPC processes):

| | Chromium static | Chromium shared | Firefox static | Firefox shared | WebKit static | WebKit shared |
|---|---|---|---|---|---|---|
| browser footprint | 3,459,252,224 B | 5,494,538,240 B | 3,509,583,872 B | 6,390,022,144 B | 3,842,442,240 B | 6,087,459,840 B |
| browser RSS | 4,039,507,968 B | 5,914,640,384 B | 4,306,059,264 B | 7,020,019,712 B | 4,447,223,808 B | 6,936,723,456 B |
| pool touched | 319,029,248 B | 471,465,984 B | 318,046,208 B | 541,392,896 B | 322,109,440 B | 409,927,680 B |

Pool split per process (offline, scratch split.mjs on release 16): the 6 desktop processes load 59 to 67 libraries (xfconfd 10).
Summed over the processes: rodata 26,375,843 B, data 1,300,065 B, TLS data 50,032 B, bss 246,076 B; GOT entries are wasm globals
and relocations are applied in place, so 0 pool bytes for both. libgtk-3 is the biggest (rodata 2,196,880 B in each of 5 processes).
Start-up heap: not measured separately.

The waste was in the loader: `room()` took at least one whole 64 KiB page per library (data) and one more per library per thread
for TLS, even for 0 bytes of TLS (every shared-memory library exports `__wasm_init_tls`). With 35 threads in the 6 processes
(thunar 8, panel 6, xfdesktop 6, xfwm4 5, xfsettingsd 5, xfconfd 5; static and shared the same) that was about 43.7 MB of data
pages plus TLS pages. Fix (wali-adapter.js): room packs requests into the same pages; no TLS room for 0 bytes.

Second fix (ld-link.js): trampoline and fpcast-thunk modules were compiled by every worker; they now go through ld-cache.js
for the whole tab like the libraries.

After both fixes (best run):

| | Chromium static | Chromium shared | Firefox static | Firefox shared | WebKit static | WebKit shared |
|---|---|---|---|---|---|---|
| browser footprint | 3,482,320,896 B | 5,240,782,848 B | 3,909,091,328 B | 6,230,638,592 B | 3,896,886,272 B | 6,337,053,696 B (3 of 4 programs) |
| pool touched | 315,359,232 B | 348,979,200 B | 307,888,128 B | not printed | (not printed) | 317,194,240 B (3 of 4) |
| settled | 20.90 s | 21.58 s | 21.19 s | 22.14 s | 18.86 s | xfwm4 overflowed |

So the pool is now within about 34 MB of static (Chromium). The rest of the browser difference, about 1.76 GB in Chromium, is
outside the pool. Chromium's `footprint` puts it in the renderer's "App-Specific Tag 14" (static 505 MB, shared 1,450 to 1,530 MB)
and "Tag 16" (static 2,738 MB, shared 3,474 to 3,621 MB). Forcing V8's lazy wasm compilation (`JSFLAGS=--wasm-lazy-compilation`) did not
change it (shared 5,281,677,312 B), so compiled code is not the bulk. Every worker instantiates 59 to 67 library instances, with their tables,
globals and JS wrappers; 175 library compiles happened in one run for 70 unique libraries, because workers compile before the
shared copy reaches them. Not yet split further: `performance.memory` is not available in workers, and
`measureUserAgentSpecificMemory` needs cross-origin isolation for the page.

Checks on these fixes (BLOCKS=4095): `sh full.sh` gave fork 18, mods 15, stop 13, start 16 ok and 0 FAIL in Chromium,
Firefox and WebKit; `t-shlibs.sh <b> fpcast` gave 15 ok in node, Chromium, Firefox and WebKit.

### Where it was: every worker's copy of the library info (fixed)

Attribution (Chromium, release 16, on 0139801). Tools that work with Penguin's workers, which sit in wasm or `Atomics.wait` and never return to
their event loop:
- **V8's own trace** `--js-flags='--trace-gc --trace-gc-verbose'` (`MEM=1 GCTRACE=1`): every isolate prints its spaces at each garbage
  collection; mem-hook.mjs reads it off Playwright's `pw:browser` log and keeps each isolate's last one. These are the numbers below.
- Not usable here, shown with shlibs/mem-probe.mjs (a page with idle workers, where they all work):
  - the memory-infra dump (CDP `Tracing.requestMemoryDump`, deterministic, detailed) returns `success: false` for the desktop, because every
    worker isolate must answer it on its own thread;
  - `Target.getTargets` and auto-attach list only 1 worker, since Penguin's workers are nested, and heap snapshots of the one reachable time out;
  - `performance.measureUserAgentSpecificMemory()` exists but throws "not available" in headless Chromium, even cross-origin isolated.

V8 heaps, summed over isolates (each at its last garbage collection):

| | static | shared, before | shared, after the fix |
|---|---|---|---|
| isolates (page and workers) | 107 | 108 | 109 |
| all spaces committed | 379,240,448 B | 1,948,778,496 B | 1,199,931,392 B |
| old space committed | 151,257,088 B | 849,608,704 B | 549,453,824 B |
| new space committed | 107,741,184 B | 855,375,872 B | 409,993,216 B |
| biggest isolate | 15,859,712 B | 68,501,504 B | 42,926,080 B |

About 47 shared workers held 20 to 68 MB each against at most 16 MB static. What they held: the parsed info of every library they had
received (ld-parse.js `parse`: a Map of every export with an object per entry, the import list), 24,215,134 B of heap per copy for all 198
libraries. Every worker got its own copy of each library through ld-cache.js (structured clone), and again in each thread's link state.

Fix (ld-parse.js `pack`/`unpack`, ld-link.js): the info of a library is packed once into one flat buffer on a SharedArrayBuffer (6,790,853 B
for all 198), which posting shares instead of copying; the loader reads it in place (exports through a hash table in the buffer, the
last name's hash kept, so lookups take the same time as the Map: 146 to 168 ms against 126 to 159 ms for 32,090 lookups across 198
libraries). Round trip checked against `parse` for all 198 libraries (scratch pack-check.mjs): 0 mismatches.

Whole-browser footprint after the fix (one run each, all 4 programs settled):

| | static | shared, before (71b8ce5) | shared, after |
|---|---|---|---|
| Chromium | 3,492,806,656 B | 5,240,782,848 to 5,347,737,600 B | 3,508,535,296 B |
| Firefox | 3,946,840,064 B | 6,230,638,592 B | 3,091,202,048 B |
| WebKit | 3,932,570,624 B | 6,337,053,696 B | 5,532,320,768 B |

The V8 numbers after the fix are still above static (each isolate's last garbage collection may be well before the sample), but the
footprint, which counts what the process really holds, is within 15,728,640 B of static in Chromium.

WebKit is still 1,599,750,144 B above static. `footprint` of its web content process puts it in "WebKit Malloc" (shared 4,661 MB, static
2,967 MB); compiled code ("JS JIT Generated Code") is 66 MB against 50 MB, and the programs' memories ("WebAssembly Memory") 470 MB
against 649 MB. Not split further: JavaScriptCore has no per-worker trace like V8's. A likely part: JavaScriptCore does not share two
compiles of the same bytes as V8 does, and the libraries are compiled 175 times for 70 (owner's item 1, compiling once per tab).

**Compiling once per tab: tried, works, does not help WebKit, not kept** (scratch `tried/compile-once/`: ld-preload.js and the diff). The page
found the shared libraries in the initramfs (newc cpio, wasm files whose first section is dylink.0), and a worker of its own converted
and compiled them while the kernel booted: 198 of 198 in 248 to 285 ms. The fleet handed them to every worker (fast.js `lib`, and the
setup message for later workers). A worker that missed by path and statx read the file and looked it up by content (size and two 32-bit
hashes) before compiling. Counted on the page: 0 compiles in workers, in WebKit and in Chromium, against 175 before. Whole-browser footprint, shared:

| | before (58f8f49) | compiled once |
|---|---|---|
| WebKit | 5,532,320,768 B (4 of 4 programs) | 5,827,249,152 / 5,716,362,240 / 5,896,684,544 B (3 of 4: xfwm4 overflowed each time) |
| Chromium | 3,508,535,296 B | 3,490,709,504 / 3,528,458,240 / 3,523,215,360 B |

So repeated compiles are not WebKit's extra 1.6 GB. Compiling every library of the initramfs also compiles the 128 that no desktop program
loads. Left to try for WebKit, each tried only in Chromium so far: fewer instances per thread (owner's item 2, scratch `ld-link.lazy.js`) and fewer
exported functions (scratch `ld-slim.js`). JavaScriptCore makes a function object per export per instance, and about 50 workers
instantiate 59 to 67 libraries each.

Checks on the fix (BLOCKS=4095): `sh full.sh` gave fork 18, mods 15, stop 13, start 16 ok and 0 FAIL in Chromium, Firefox and WebKit;
`t-shlibs.sh <b> fpcast` gave 15/15 ok (both starts) in Node, Chromium, Firefox and WebKit.

### Where the rest of the browser's memory is not (Chromium, release 16, after 71b8ce5)

Static 3.48 GB against shared 5.21 to 5.39 GB whole-browser footprint, run to run. Tried, each measured on the desktop (4 of 4 programs settled each time), none kept:

- **Garbage**: a forced GC in every worker after loading (`--expose-gc`): shared 5,408,555,008 B, no change.
- **Compiled code**: V8's lazy wasm compilation (`--wasm-lazy-compilation`): 5,281,677,312 B, no change. (Later found: remote.mjs passed
  only variables named in the top-level files, so `JSFLAGS` never reached the Mac and this run had no such flag; t-shlibs-desktop.sh now names it.) Libraries are compiled 175 times for 70
  (workers compile before the tab's copy reaches them), but in Node compiling the same bytes again in one process costs about 65 MB of RSS
  for 60 libraries against 170 MB the first time, so V8 shares most of it. Compiling once per tab would need a worker to wait for another's
  module, and a worker running a program cannot receive messages; not done.
- **Exported functions** (scratch `ld-slim.js`): V8 makes a JS function per exported function per instance (365 bytes each in Node; 27,903 exports in
  xfwm4's 60 libraries). Moving them into a table of their own, fetched only when bound: Node 42.7 → 34.8 MB per worker's library set; desktop
  5,240,782,848 → 5,208,276,992 B, within run-to-run noise. Not kept.
- **Library instances per thread** (owner's fix 2; scratch `ld-link.lazy.js`): threads instantiate only libraries with thread-local data (5) and the rest on
  first use, through trampolines and table stand-ins. It works: 31 threads instantiated 81 libraries on demand (glib 31, gobject 15, gio 13,
  fontconfig, expat, pangoft2 5 each) instead of 59 to 67 each, and the desktop settles (21.82 s). But memory went up (5,949,620,224 B): the stand-in module
  (one per table slot, 32 parameters each under fpcast) costs about 89 MB per compile and 7 MB per thread, and the instances it avoids cost
  Chromium only about 60 KB each (Node: about 500 KB, a copy of the dispatch table per instance; Chromium's newer V8 evidently shares it). Not kept.
- **Loaded info per worker**: every worker and the page hold the parsed info of every library (about 17.8 MB for all 198, 8 MB for 70); the page's
  JS heap is 48.8 MB shared against 8.2 MB static. A few hundred MB at most over the desktop; not changed yet. (Wrong: this was most of
  it, see the section before; fixed.)
- Same number of tasks in both (93 static, 94 shared). Chromium's own memory dump (memory-infra) fails for the renderer (`success: false`), and
  workers have no `performance.memory`, so the remaining 1.7 GB is not attributed yet: macOS puts it in the renderer's PartitionAlloc
  ("Tag 14": 505 MB static, 1,450 to 1,700 MB shared) and V8 ("Tag 16": 2,738 MB static, 3,300 to 3,600 MB shared) regions.

Tools: `MEM=1` (shlibs/mem-hook.mjs: whole browser, footprint categories, `JSFLAGS=` for Chromium), shlibs/v8-inst.mjs (one worker's library set in
Node on the Mac: compile, instantiate, heap snapshot by object type).

WebKit's xfwm4 stack overflow (the owner's third item): not worked on in this round.

WebKit, shared: xfwm4 ends with `RangeError: Maximum call stack size exceeded` in 7 of 9 runs (static: never). The stack (host
patched for the trace, not committed): a deep repeating 8-function cycle in a library, likely GTK/GObject signal nesting, with the
kernel's `writev` to the X socket on top; WebKit cuts the trace at 100 frames. Shared calls add frames (the program's imports go
through trampolines, cast calls through fpcast thunks), which WebKit's smaller worker stack does not survive.

## 4. What walios's kernel would need (not changed; walios `main` untouched)

walios's `kernel/wali-worker.js` (kernel thread) and `kernel/wali-proc-worker.js` (one worker per process) already have a
`dlopen` that places a side module (dylink.0 memory/table, GOT.mem/GOT.func, `dlRecs` relinked by threads). Load-time linking
needs, before the farm could switch its default:
1. Kernel thread, `compileGuest` / `_workerPlan` (wali-worker.js ~4120, ~9890): read `walios.needed` / `walios.ld` of a program,
   resolve the libraries through the VFS (same search list), compile each once into `modCache` under its own key (content print,
   as `printKey` already does), and pass the list of library modules with the plan. `names`/`sigs` (the host-call table) must not
   include the main's `env.*` function imports, which libraries define, or the worker would turn them into host calls.
2. Process worker, `init` (wali-proc-worker.js ~700): before instantiating the main, instantiate the libraries the way `dlopen1`
   does, but deps-first, with the main's `env` imports bound through a trampoline table (the main is instantiated before its
   exports exist for the libraries that call back into it). Port of `ld-link.js` `load()`: placement, `bind()` with the own-slot
   reuse from `walios.slots`, data relocs, TLS. walios gives each process its own memory, so "memory base" is a `malloc`-free region
   the kernel reserves (as dlopen does with `memory.grow`), not a block.
3. fpcast thunks for imports placed in the table (`thunkModule`), and the refusal of a fpcast/plain mix.
4. The constructor hook import `wali.__wali_ld_ctors` (or run library constructors before `_start` when a program lacks it).
5. `fork`: walios's default fork runs the child in the parent until `exec` (no copy), so nothing to relink; the asyncified programs
   (asyncify-fork.txt: vte3, xfce4-terminal, shells) are left static in this branch. Threads: extend `postDlState`/`dlRecs` with the
   load-time libraries (same addresses, new TLS), as `relinkForThread` does for dlopen'd ones.
6. Warm spares (wali-worker.js ~3350) are per module; a program with libraries needs its spare to have the libraries instantiated
   too, or a spare start loses most of its gain.
7. `dlopen`/`dlsym(RTLD_DEFAULT)` should see the load-time libraries (`ldLookup` here).
8. The farm: `wali-cc-shared.sh` as an option of `toolchain.sh`, `--export-all` (or default visibility for `-fPIC` builds), and
   a package layout for `/usr/lib/*.so` (one package per library or per source package, with `walios.needed` driving dependencies).

## Full check (CLAUDE.md, `sh full.sh`, BLOCKS=4095, on 703ace0, after the loader fixes below)

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| t-fork.sh | 18 ok | 18 ok | 18 ok |
| mods.py (walios-extras, walios-numpy) | 15 ok | 15 ok | 15 ok |
| stop.sh | 13 ok | 13 ok | 13 ok |
| t-start.sh | 16 ok | 16 ok | 16 ok |

No FAIL in any run. Earlier on 4c19ccf: the same counts. The two-library test (`t-shlibs.sh <browser> fpcast`) on 703ace0: 15 ok in
node, Chromium, Firefox and WebKit.

## Not done / open

- WebKit: the shared desktop's xfwm4 overflows the stack in 7 of 9 runs (above), and in 3 of 4 runs of this round (not worked on). Next: bind the program's imports straight to
  library functions instead of trampolines (instantiate libraries first, the program's libc through late binding), and count
  frames per call level on WebKit.
- Memory: fixed in Chromium (shared 3,508,535,296 B, static 3,492,806,656 B) and Firefox (shared 3,091,202,048 B, static 3,946,840,064 B) by
  sharing the library info (58f8f49). WebKit is still 1,599,750,144 B above static, all in "WebKit Malloc". Compiling once per tab removes the
  175 worker compiles but not that memory (above); not kept. Next for WebKit: fewer instances per thread, fewer exported functions.
- libc, libc++, libffi, OpenSSL stay static in every program (about 2.8 MB each): their archives are not PIC.
- libncurses++ libraries fail to link (`__wasm_lpad_context` TLS relocation); no desktop program needs them.
- Asyncified programs (vte3, xfce4-terminal, shells) are left static.
- `GModule-CRITICAL g_module_symbol: assertion 'module != NULL'` in every program, static ones too.
- The static link step runs only on Actions (about 35 min a run); the Mac mini is not set up for it (no wasm toolchain installed by us), and the owner has not
  decided whether to put one there.
- walios's kernel: not changed (section 4 lists what it would need).
