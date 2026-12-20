# Idle memory of a tab (pg-idle-mem, 2026-12-20)

Answer: an idle Penguin tab now costs 1,147 / 1,455 / 1,393 MB (Chromium / Firefox / WebKit) against 1,441 / 1,836 / 2,390 before. walios
costs 218 / 589 / 287. Penguin is still 900 to 1,100 MB above walios; what is left, item by item, is below, with what each would take.

Changed: 2 virtual CPUs by default (it was `navigator.hardwareConcurrency` up to 8: 8 on the Mac mini); one pool of unbound kernel workers
(`workqueue.default_affinity_scope=system`); and the machine rests: 20 to 25 s after the last program start, idle workers beyond 2 end.
Files: `fast.js`, `patch-fast.mjs` (the rest), `kernel/machine.js`, `kernel/machine-worker.js`, `kernel/tab.js` (CPUs, boot argument, options,
the memory report). New tests: `t-idlemem.mjs`, `t-workermem.mjs`, `t-rest-hook.mjs`.

## Numbers

`TIMING=1 IDLE=30 BROWSER=<b> ENGINE=penguin|walios node -r ./pw-159.cjs t-idlemem.mjs`, Mac mini. The page starts a classic worker that loads walios's
`walios-backend.js`, as sandpie does; for Penguin it also loads `kernel/tab.js` and calls `PenguinTab.patch()`, so both engines get the same
`wali-worker.js` messages. Five commands (`echo`/`ls`, `seq | sort`, `tar` of 50 files in /tmp, a file in /root, `python3 -c "import json"`), then
`IDLE` seconds of rest, then the memory of every process the browser started, summed (`footprint`, MB). Then a Python that fills 300 MB, the same
15 s later, the five commands again and `IDLE` seconds of rest. "Before" is this tree with `PENGUIN_OPTS='{"cpus":8,"restMs":0}'` (the old defaults
on this Mac). Before, after and walios took turns, twice each; the lower of the two runs is shown.

| MB | Chromium walios | Chromium before | Chromium after | Firefox walios | Firefox before | Firefox after | WebKit walios | WebKit before | WebKit after |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| browser, empty page | 44 | 44 | 44 | 336 | 336 | 337 | 90 | 90 | 90 |
| idle after the commands | 218 | 1,441 | 1,147 | 589 | 1,836 | 1,518 | 287 | 2,390 | 1,418 |
| Python with 300 MB, at its end | 548 | 1,760 | 1,494 | 897 | 2,171 | 1,841 | 543 | 2,659 | 1,782 |
| 15 s later | 234 | 1,754 | 1,502 | 579 | 2,156 | 1,837 | 537 | 2,573 | 1,628 |
| the commands again, then rest | 213 | 1,747 | 1,487 | 577 | 2,163 | 1,839 | 251 | 2,623 | 1,528 |

- Chromium: `IDLE=30`, final code. "Before" here already had the workqueue argument (it is now always given); that is about 5 workers.
- Firefox and WebKit: `IDLE=25`, before the last two changes (the workqueue argument; kernel threads no longer count as activity for the rest).
  The final code, one run each with `IDLE=30`: Firefox 1,455 / 1,781 / 1,786 / 1,764, WebKit 1,393 / 1,531 / 1,535 / 1,452 (37 and 38 Linux tasks).
- The rest is checked every 5 s, so it comes 20 to 25 s after the last start. At `IDLE=25` it had not come yet in one Chromium run of two
  (1,400 MB without it, 1,304 with it, same window); hence `IDLE=30`.
- All 11 checks of the test (the commands, the 300 MB program, the commands again after the rest) passed in every run. Second runs were within
  50 MB of the first. Runs hours apart drift by up to 300 MB (Chromium "after" was 1,167 in the morning and 1,417 to 1,455 later, with the same
  code), which is why before and after were taken in turns.

## Where an idle Penguin tab's memory goes

Chromium, 2 CPUs. Parts that `t-idlemem.mjs` reports (`mem` of `kernel/machine-worker.js`, `/proc` inside Linux) and experiments, MB:

| part | size | how known |
|---|---:|---|
| workers | about 40 to 45 alive: 37 to 38 Linux tasks, 2 idle, the swap worker | each one 4.7 in Chromium, 7.9 in Firefox, 1 to 2 in WebKit (`t-workermem.mjs`, 40 workers; Firefox: 2.5 for the worker, 4.4 for the host's 242 KB worker bundle, 1.0 for the kernel instance) |
| kernel memory | 448 reserved, 224 without Python | the kernel grows its memory by doubling; Linux uses about 90 without Python |
| Python's files in the kernel's RAM | 152 | "Cached", all of it Unevictable (ramfs) |
| shared program memory | 85 to 126 touched at idle; 420 to 500 after the 300 MB program | the pool's `touched` |
| Python in all (files, code, program copies) | about 600 | the same window: 1,455 with the commands, 835 without Python (`NOPY=1`) |

The Mac's own split of the tab's process (`FOOT=40`): Penguin 959 MB in V8's allocations (wasm memories, worker heaps, code) and 305 MB in
PartitionAlloc (array buffers, Blink); walios 123 and 108.

- **Kernel threads.** 94 tasks with 8 CPUs, 42 with 2, 37 with one unbound pool: per CPU `cpuhp`, `migration`, `ksoftirqd`, three `kworker/N`;
  and 8 rescuers (`kworker/R-*`), `kworker/u` (about 9, 4 with one pool), `kswapd0`, `khvcd`, `hwrng`, rcu. Each task is a worker for its whole life (a sleeping kernel thread
  waits inside its worker's wasm stack), so CPUs were the largest lever. More CPUs: `PenguinTab.options = { cpus: 4 }` (or `self.PENGUIN_MACHINE`)
  before the first conversation. With 2 CPUs at most two Linux tasks run at once.
- **64 KB pages.** tombl's arch allows only 64 KB pages (`HAVE_PAGE_SIZE_64KB`), so every file in RAM takes at least 64 KB. Python's companion
  tars (stdlib 84 MB, site-packages 38 MB as the kernel counts them) are unpacked into the base, which is ramfs: 152 MB that never goes.
  `mem=` on the command line is ignored (the devicetree sets the RAM).
- **Ready workers.** Up to 12 idle workers stayed, each with a kernel instance, some with a program memory ready. The rest ends all but 2:
  7 to 8 at the first rest of `t-idlemem.mjs`, 16 to 29 by its end. `WORKER_POOL=0` alone saved 10 MB.
- **After a large program.** Its pages in the shared memory stay touched: 420 to 500 MB touched after the 300 MB program, against 85 to 126 before.
  walios gives it back because each program has its own memory, dropped with its worker. In the one shared memory no browser can drop pages
  (penguin-memory's section below), and separate memories are ruled out (owner, 2026-12-17). Not changed.

## The rest (`fast.js`)

Every program start counts in a word of the fleet's table (`STARTS`); kernel threads count apart (`KSTARTS`) and do not keep the machine awake. The fleet (in the thread that boots Linux) looks every 5 s: if nothing started
for `PENGUIN_REST_MS` (20,000; 0: never), it takes idle workers beyond `PENGUIN_REST_KEEP` (2) away from the others (the same compare-and-swap that
hands a worker a program, so none is taken twice), READY ones first, and tells them to end. Such a worker gives its spare block back to the shared
memory and closes itself. While resting the fleet makes no new idle workers; the next start makes what it needs and ends the rest.
`kernel/machine.js` takes `restMs` and `restKeep` as options.

## Checks

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| `t-fork.sh` | 18 ok | 18 ok | 18 ok |
| `mods.py` with numpy | 15 ok | 15 ok | 15 ok |
| `stop.sh` with numpy | 13 ok | 13 ok | 13 ok |
| `t-start.sh` | 16 ok | 16 ok | 16 ok |
| `t-idlemem.mjs` (commands after the rest, the 300 MB program) | 11 ok | 11 ok | 11 ok |

`sh full.sh` on the Mac with the final code. With the first version of the rest (where kernel threads also counted as activity), the same four in
Chromium with the rest after 0.5 s (`HOOK=./t-rest-hook.mjs`): 18, 15, 13, 16 ok; in `t-fork.sh` the rest ended 7 workers between steps; and the
whole `full.sh` in the three browsers: all ok. Node: `t-fork.sh` 18 ok.

## Not done, by size

1. **Python's files out of the kernel's RAM** (about 150 MB per tab that ran Python). The companion tars could be served read-only by the packages'
   FUSE device (`pkg-fs.js`, `pkg-worker.js`) instead of being unpacked into ramfs, with the sessions' overlay taking that tree as a lower layer
   (`kernel/guest/session.sh`). Then only pages of files read stay in the kernel, and they can be reclaimed. Files of pg-pkg and pg-core.
2. **Fewer kernel threads.** The 8 rescuers and the per-CPU threads come with the kernel; removing them needs a change in tombl's arch.
3. **Firefox: a lighter bundle for kernel-thread workers** (4.4 MB of each worker's 7.9 there).
4. **Memory of a finished large program:** only a second shared memory that is dropped when empty would give it back (penguin-memory's idea below).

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
