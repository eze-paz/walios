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
