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

- WebKit: the shared desktop's xfwm4 overflows the stack in 7 of 9 runs (above). Next: bind the program's imports straight to
  library functions instead of trampolines (instantiate libraries first, the program's libc through late binding), and count
  frames per call level on WebKit.
- Memory touched: 135 to 183 MB more than static, not explained (above).
- libc, libc++, libffi, OpenSSL stay static in every program (about 2.8 MB each): their archives are not PIC.
- libncurses++ libraries fail to link (`__wasm_lpad_context` TLS relocation); no desktop program needs them.
- Asyncified programs (vte3, xfce4-terminal, shells) are left static.
- `GModule-CRITICAL g_module_symbol: assertion 'module != NULL'` in every program, static ones too.
- The static link step runs only on Actions (about 35 min a run); the Mac mini is not set up for it (no wasm toolchain installed by us), and the owner has not
  decided whether to put one there.
- walios's kernel: not changed (section 4 lists what it would need).
