# Hibernating idle tasks (pg-hibernate, 2026-12-20)

**Answer.** Idle kernel threads now give up their Web Worker, behind one option (`hibernate`, off by default), in Chromium, Firefox and
WebKit, with no JSPI. In the idle tab 14 kernel threads sleep without a worker: 23 workers become 8 or 9 in all three browsers. Memory at
idle, best of 3 turns, off / on: Chromium 762 / 718 MB, Firefox 1,022 / 1,071, WebKit 975 / 997: a saving shows only in Chromium; in Firefox
and WebKit it is smaller than the spread between runs. A hibernated kernel thread is running again 0.2 to 0.6 ms (median) after the
scheduler wakes it. bench.py is unchanged. The full check, t-idlemem and t-pyrw pass with the option off and on.
User programs (sh, sleep, pengd) do **not** hibernate: see "Why not programs" below.

## How it works
- `hib/build.sh` (runs on the Mac, Binaryen) makes `vmlinux-hib.wasm` from the kernel package's `vmlinux.wasm`:
  1. In `__switch_to` (where a switched-out task waits until the scheduler gives it a CPU) the one `memory.atomic.wait32` becomes a call
     to a new import `kernel.hib_wait` with the same operands and result. That is the only place a blocked task waits (spin locks,
     `arch_cpu_idle` and the rest keep their own waits).
  2. The kernel's 5 mutable globals are exported (`hib_g___stack_pointer`, `__tls_base`, `current_cpu`, `current_task`, `thread_done`).
  3. Asyncify with `asyncify-onlylist` = the 15 functions of `hib/funcs.txt` and `asyncify-imports` = `kernel.hib_wait` only. Every other
     kernel function is byte for byte what it was. The kernel's custom sections (`.linux.*`) are copied over.
- `hib.js`, wired in by `patch-hib.mjs` (patch-host.mjs runs it). Without the option the original `vmlinux.wasm` is loaded and nothing changes.
  With it, `hib_wait` is `Atomics.wait` in steps of 1 s; after `ms` (default 5,000) blocked, for a kernel thread:
  - **Safety check**: `new Error().stack` at the import must show, between the import and the worker's `start_fast`, only wasm frames of
    the kernel (module name `vmlinux.o`) whose names are in the instrumented list, starting at `__switch_to` and ending at `task_entry`,
    and no JavaScript frame. Otherwise the task keeps waiting in its worker exactly as today. Formats seen: Chromium
    `at vmlinux.o.NAME (...wasm-function[N]...)`, Firefox `vmlinux.o.NAME@...wasm-function[N]...`, WebKit `NAME@vmlinux.o:wasm-function[N]`.
  - **Unwind**: the Asyncify data goes into the free part of the task's own kernel stack (128 KB; from 1 KB above its bottom to 512 bytes
    below the stack pointer), the globals are saved, `asyncify_start_unwind`, the import returns; the kernel frames unwind back to
    `start_fast`, which posts the record (entry, argument, globals, data address, state word) to the page and retires the worker like
    one whose task ended (it takes other work, or the fleet's rest ends it).
  - **Wake**: the page (`index.js`'s fleet) watches the task's state word with `Atomics.waitAsync` (10 ms polling where it is missing).
    When the scheduler writes a CPU number there (or -2, a remote access), it starts the record like a kernel thread start: an idle
    worker sets the globals on its ready kernel instance, `asyncify_start_rewind`, calls the same entry; the rewind reaches `hib_wait`,
    which stops it and returns to `__switch_to`'s loop, which sees its CPU and runs on.
  - A wrong guess can only cost memory: a stack that fails the check is never unwound.
- Option: `bootMachine({ hibernate })` / `startMachine({ hibernate })` / `self.PENGUIN_MACHINE = { hibernate }` / `globalThis.PENGUIN_HIBERNATE`:
  `true`, or `{ ms, stacks, keep }` (`stacks: true` records the stack of every task blocked longer than `ms` in the memory report,
  `'log'` also on the console; `keep: true` records without hibernating). The kernel file: `bin/vmlinux-hib.wasm` (build it on the Mac:
  `bash hib/build.sh vmlinux.wasm bin/vmlinux-hib.wasm hib/funcs.txt`; `patch-hib.mjs` copies it into `host/`). `sh hib/hosts.sh` makes
  `host-hib/` (on) and `host-stk/` (stacks only) for `run-chrome.mjs` with `HOSTDIR=`.

## Step 1: where tasks idle
Recorded with `{ hibernate: { ms: 4000, stacks: true } }` (no hibernation yet): the stack at `hib_wait` of every task blocked over 4 s.
Idle tab: `t-idlemem.mjs` in Chromium, Firefox and WebKit (the same stacks in all three). XFCE desktop: `t-x11-desktop.sh chromium` with
`HOSTDIR=host-stk` (4 CPUs). Frames innermost first; `#N` is a program's wasm function N (the programs have no function names).

Kernel threads: 7 stacks, all `__switch_to < __schedule < schedule < X < ... < kthread < task_entry_inner < task_entry`, then `start_fast`:

| X (then up to `kthread`) | tasks |
|---|---|
| `worker_thread` | every kworker (per CPU, `H`, unbound `u`) |
| `kthread_worker_fn` | pool_workqueue_release |
| `smpboot_thread_fn` | cpuhp/N, migration/N, ksoftirqd/N |
| `devtmpfs_work_loop < devtmpfsd` | kdevtmpfs |
| `kswapd` | kswapd0 |
| `khvcd` | khvcd |
| `rcu_gp_kthread` | rcu_sched |
| (none: `kthreadd < task_entry_inner < task_entry`) | kthreadd |

The idle tab (2 CPUs, after its commands): 27 tasks, 22 of them kernel threads. The desktop: 82 tasks blocked, 43 of them kernel threads,
all on the stacks above.

Programs: kernel frames of the system call, then JavaScript of the WALI adapter, the program's frames, the adapter again, and the kernel's
entry. For example `sleep` in the idle tab:
`__switch_to < __schedule < schedule < do_nanosleep < hrtimer_nanosleep < common_nsleep_timens < sys_clock_nanosleep < wasm_do_syscall <
wasm_syscall < js:K1 < js:K < js:nanosleep < js:f < js:bag.<computed> < #3489 < #3490 < #719 < #720 < #3208 < #3212 < #3210 < #3217 < #237 <
js:entry < js:loop < js:Object.run < js:call_start < js:call < run_user < exec_entry_inner < wasm_exec_entry < start_fast`.
The idle tab's sh (helper) waits in `sys_ppoll`; pengd and init were not recorded there (most likely they run on workers made before the fleet, which get no options). On the desktop: GLib's gmain and gdbus threads in
`sys_ppoll` (13), thread pools and pango's font thread in `sys_futex` (17), xfwm4, xfce4-panel, xfdesktop, xfsettingsd, xfconfd, thunar in
`sys_ppoll`, dbus-daemon in `sys_epoll_pwait`, nc in `sys_accept`, init in `sys_wait4`; threads enter through `js:Object.threadChild <
js:call_entry < js:call < run_user < task_entry_inner < task_entry`.

## Why not programs
Programs were not done; kernel threads only. The design's escape clause was for the other side (kernel threads on too many stacks); here it
is the programs that do not fit "instrument a list of functions":
- **JavaScript in the middle.** Between the kernel's system-call frames and the program's frames sit the WALI adapter's frames (`K1 < K <
  <the call> < f < bag.<computed>`), and between the program and the kernel's entry `entry < loop < run < call_start < call`. Asyncify can
  only unwind wasm. Those JavaScript functions keep their state in their own locals (the call's arguments, signal and longjmp escapes,
  the run loop) and would have to be rewritten so they can be re-entered half way, in the same state: a redesign of the adapter, not a list.
- **Two modules unwinding together.** The kernel would unwind its syscall frames, the adapter would then start the program's unwind, and
  the program's unwind returns into the kernel's outer frames (`run_user`...), which unwind into the same Asyncify buffer. Possible with
  Asyncify, but every program has to be rebuilt with its own list (busybox, Python, Xvfb, every XFCE program, each thread entry), and the
  programs have no function names, so the lists are by function index, per build.
- **Many kernel paths.** Each kind of wait is another set of kernel functions in the list (poll, nanosleep, wait4, futex, epoll, accept, read
  on a tty or pipe...), some of them hot (futex, poll).
- **What it would bring.** The idle tab has 4 or 5 program tasks (pengd, init, the helper's sh, sleep) against 22 kernel threads. On the
  desktop it is half and half (39 program tasks, 43 kernel threads).
So the wake latency was measured for hibernated kernel threads, and the `echo` after idle is reported as the user-visible delay.

## Numbers
Mac mini, `TIMING=1` (runs alone), off and on taking turns, 3 turns. `t-idlemem.mjs` `IDLE=30` with default options (2 CPUs) and with
`PENGUIN_OPTS='{"hibernate":true}'` (5 s). MB is the browser's footprint summed over its processes at the first idle mark; workers are the
fleet's workers alive then. 11 of 11 ok in every run.

| idle tab | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| MB off, 3 turns | 762, 784, 768 | 1,101, 1,022, 1,067 | 975, 1,045, 1,039 |
| MB on, 3 turns | 718, 718, 761 | 1,074, 1,071, 1,084 | 1,029, 997, 1,046 |
| MB best, off / on | **762 / 718** | **1,022 / 1,071** | **975 / 997** |
| workers off / on | 23 / 9 | 23 / 8 | 23 / 8 |
| kernel threads asleep | 14 | 14 | 14 |

14 or 15 workers fewer in every browser. In Chromium that is 44 MB at idle (best of each); in Firefox and WebKit no saving shows: the runs of one
setting differ by up to 79 MB, more than 15 kernel-thread workers cost there (t-workermem.mjs: a worker with the kernel instance, light
bundle, a few MB in Firefox, 1 to 2 MB in WebKit).

Wake latency of a hibernated kernel thread (from the page seeing the scheduler's write to the task running again in `__switch_to` on
another worker; `t-idlemem.mjs`, `hib.wakeMs` in the memory report, 11 or 12 wakes per run), ms: median 0.39 / 0.58 / 0.22, max 4.88 / 5.48 /
1.46 (Chromium / Firefox / WebKit). With a 1 s threshold during `t-fork.sh` (4 CPUs): 36 asleep, 17 woken, median 0.33, max 0.79.
The first command after idle (`echo hello; uname -s; ls / | wc -l` through pengd, `again:` in t-idlemem), ms, off / on: Chromium 8, 9 / 8, 7;
Firefox 10, 10 / 11, 11; WebKit 7, 7 / 8, 7. No shell hibernates (programs were not done), so this is the delay a user sees, not a
shell's resume.

bench.py (`t-warm.sh`, `TIMING=1 BLOCKS=4095`, `HOSTDIR=host` against `HOSTDIR=host-hib`, 2 turns of 5 runs each), sum of 7 workloads, ms:

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| best, off / on | 262.7 / 261.5 | 313.0 / 310.8 | 272.8 / 272.2 |
| first run, off / on | 351.4, 351.5 / 352.4, 348.5 | 394.4, 392.3 / 390.0, 390.9 | 278.7, 276.6 / 274.4, 275.7 |

Hot code is unchanged: Python's loop never reaches the 15 instrumented functions except through a context switch.

## Checks
All on the Mac, on the final code (head of pg-hibernate):
- `sh full.sh`, hibernation off (default): t-fork 18, mods 15, stop 13, t-start 16 ok, 0 FAIL, in Chromium, Firefox and WebKit.
- `HOSTDIR=host-hib sh full.sh` with 2 s and again with 1 s (tasks hibernate and wake inside the tests): the same, 18 / 15 / 13 / 16 ok,
  0 FAIL, in all three browsers.
- `t-idlemem.mjs`: 11 of 11 in every run above, off and on, all three browsers.
- `t-pyrw.mjs`: 13 ok, 0 WRONG in all three browsers, off and with `HOSTDIR=host-hib` (1 s).
- The safety check (`safe()` in hib.js) on the recorded stacks: true for every kernel thread, false for sh and sleep, in all three browsers.
Not run: t-pkg-walios, the suites, sandpie.

## Files
`hib.js` (all of it), `patch-hib.mjs`, `hib/build.sh`, `hib/funcs.txt`, `hib/stacks.mjs`, `hib/hosts.sh`; one line each in `patch-host.mjs`,
`kernel/machine.js`, `kernel/machine-worker.js` ([other] commit). `bin/vmlinux-hib.wasm` is not in git (bin/ is ignored): build it on the
Mac with `hib/build.sh` (the Mac has it in `~/penguin/hib/vmlinux-hib1.wasm`); without it `patch-hib.mjs` says so and the option cannot be used.

## Open
- Programs (above). The next simple step, if wanted: pengd and the helper's sh only, the two tasks every tab has.
  Leave Xvfb out: under any Asyncify (fork-only too) it dies at start, its keymap piped to xkbcomp arriving as a syntax error
  (pg-asyncify-xfce, notes/asyncify-xfce.md, 303b4f5). Every program is linked statically (no shared libraries to instrument apart).
- In the timed idle tab 14 kernel threads were asleep at the mark; which of the others woke within 5 s, or were awake for work, was not examined.
- Firefox and WebKit: the workers go but the memory does not show it; whether an ended worker's memory comes back later was not measured.
