# Speed and memory per tab (pg-speed, 2026-12-19)

Files: `to-block.js`, `to-block.mjs`, `pool.js` (back to the original with one line), `t-access.mjs`, `t-pool.mjs`, new `t-speed.sh`, `t-tabmem.mjs`,
`t-tabmem.sh`, `t-trap.mjs`. In others' files: `remote.mjs` (one Mac folder per worktree) and `rootfs.mjs` (the converter's options are part of the cache key).

Short answer:
- **Speed.** Penguin's Python is slower than walios's: bench.py 255.3 ms against 195.5 in Chromium, 306.3 against 245.7 in Firefox, and 270.9 against
  218.1 in WebKit. Almost all of the difference is the conversion (limit checks, loop checks, adding the block start). Of the two new check forms,
  only WebKit's gained (282.9 down to 270.9 ms); it is now the default there. Program start is close in WebKit and slower in Chromium and Firefox.
- **Memory.** An idle Penguin tab costs 642 MB in Chromium against 204 for walios, 911 against 506 in Firefox and 805 against 251 in WebKit.
  The shared program memory is a small part of that. Most of it is about 69 workers (one per Linux task, kernel threads included, about 4.6 MB each
  in Chromium) and the kernel's own memory. After a program used 300 MB, walios gives it back and Penguin does not.
- **Giving memory back: not built.** The reasons, and what it would take, are at the end.

## Speed (Mac mini, run alone with `TIMING=1`, walios and Penguin taking turns, best of each)

`t-speed.sh` runs the same lines on either kernel: `node -r ./pw-159.cjs run-chrome.mjs walios|linux "$(cat t-speed.sh)" 4`.

| | Chromium walios | Chromium Penguin | Firefox walios | Firefox Penguin | WebKit walios | WebKit Penguin |
|---|---:|---:|---:|---:|---:|---:|
| bench.py, 7 workloads, sum of medians, ms | 195.5 | 255.3 | 245.7 | 306.3 | 218.1 | 270.9 |
| fork, `(true)`, us | 275 | 575 | 475 | 500 | 225 | 275 |
| fork and exec `/bin/true`, us | 125 | 375 | 175 | 450 | 125 | 275 |
| `a \| b`, us | 700 | 500 | 250 | 600 | 150 | 350 |
| `sh -c true`, us | 350 | 450 | 350 | 500 | 150 | 250 |
| `python3 -c pass`, ms | 6 | 9 | 8 | 11 | 9 | 7 |
| `python3 -S -c pass`, ms | 4 | 6 | 5 | 8 | 5 | 5 |
| `python3 -c "import json, re"`, ms | 14 | 19 | 22 | 24 | 18 | 16 |

The us numbers come from 200 to 400 runs timed by `/proc/uptime`, which steps by 10 ms on walios, so they are good to about 25 us. The Python start
numbers are 10 runs each, good to 1 ms. The first `python3` of a walios page in WebKit takes about 110 ms (compiling); later ones do not.

System calls from Python (`micro.py`, Chromium, us per call), walios against Penguin: getppid 0.46 and 0.30, read 64 B 0.59 and 0.55, pipe write and
read 1.40 and 1.24, stat 1.51 and 1.60, open, read and close 2.66 and 2.25. System calls are not where Penguin loses.

### Where bench.py loses (`t-cost.sh`: several versions of Python in one page, taking turns, best of each, ms)

| Python converted… | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| as today (limit check with a branch) | 255.8 | 309.1 | 281.2 |
| without limit checks | 228.9 | 285.2 | 211.8 |
| without limit checks and loop checks | 218.3 | | |
| not converted, its own memory (what walios runs) | 198.7 | | |

So in Chromium: limit checks cost about 27 ms, loop checks about 10, adding the block start to every address the rest, about 20.
In WebKit the converted program without checks is faster than walios; the checks are what cost there.

### What I tried for the checks

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| today: branch (`if`) | 255.8 | 309.1 | 281.2 |
| pointer parameters checked once by the caller (`params`) | 258.8 | 306.9 | 281.2 |
| address cut to a select, the engine's own bound check traps (`pick`) | 272.5 | 308.9 | 268.6 |
| division by the result (`div`) | | 328.6 | 269.6 |
| address masked with a power of two (`mask`, needs blocks that own a power-of-two span) | 272.2 | 309.8 | 276.6 |

- **params**: 76,945 checks of Python's 79,910 are done by the caller; correct (`t-access.mjs`, 6,000 random programs), no faster. It stays an option, off.
- **mask**: correct, no faster, and the pool had to give each block a power-of-two span. The pool is back to its original; `mask` stays an option for tests.
- **Per browser**: `pick` is now the default in WebKit, `if` elsewhere. `to-block.js` picks it from `BROWSER` in Node and from the user agent in
  the browser (`t-trap.mjs` checks it in the three browsers' workers). In Chromium and Firefox the output is byte for byte what it was.
  `pick` needs a memory of fewer than 65,536 pages, so `createPool` keeps it at 65,535.

### Not done for speed
- A cheaper loop check (about 10 ms in Chromium).
- Python warm-up: the first bench.py round in a fresh Chromium page is slow on both kernels (walios 252.8 against 195.5 later). Not tried.
- Program start in Chromium and Firefox (fork and exec 375 and 450 us against 125 and 175). Not looked into; walios may run `/bin/true` without a new
  worker, not checked.

## Memory of a tab

`HOOK=./t-tabmem.mjs node -r ./pw-159.cjs run-chrome.mjs walios|linux "$(cat t-tabmem.sh)" 4`, with `DETAIL=1` for each process and the page's memories.
It adds up the memory of every process the browser started, as the Mac counts it (`footprint`), 2.5 s after each step. MB; the empty browser is the first line.

| | Chromium walios | Chromium Penguin | Firefox walios | Firefox Penguin | WebKit walios | WebKit Penguin |
|---|---:|---:|---:|---:|---:|---:|
| browser, empty page | 44 | 44 | 294 | 293 | 111 | 110 |
| idle at the prompt | 204 | 642 | 506 | 911 | 251 | 805 |
| after bench.py once | 353 | 733 | 641 | 976 | 354 | 883 |
| after 30 shells | 374 | 774 | 658 | 1,005 | 376 | 949 |
| after a Python that used 300 MB | 686 | 1,054 | 657 | 1,303 | 671 | 1,251 |
| 15 s later, nothing running | 353 | 1,016 | 654 | 1,304 | 342 | 1,244 |

Repeats in Chromium gave the same within 40 MB. In Firefox walios did not grow for the 300 MB program at all; not looked into.

What an idle Penguin tab holds (Chromium, the tab's process 591 MB, walios's 136):
- **Workers: 67 to 69**, one per Linux task. 56 tasks run at the prompt with 4 virtual CPUs, most of them kernel threads that only sleep
  (`kworker/R-*` rescuers, `cpuhp`, `migration`, `ksoftirqd` per CPU, rcu); the rest are the 8 ready workers. With 1 CPU: 30 tasks, 40 workers,
  the process 479 MB against 612. That is about 4.6 MB per worker. Without the 8 ready workers (`POOL=0`): 612 against 646.
- **The kernel's memory** has grown to 300 MB. Linux uses about 157 MB of it at idle, 118 MB of that file cache: the start-up files unpacked into RAM.
  The archive itself (about 40 MB with Python) is also held in the kernel's memory and by the page.
- **The shared program memory**: 128 MB reserved, 36 to 45 MB of it used at the prompt.
- Ready program images (`fast.js`): 18 MB, 29 after Python ran.

So most of the idle difference does not come from the shared memory. Two cheaper things would cut it, both in files I do not own:
kernel threads without a worker of their own (or fewer of them), and files not kept in the kernel's RAM. The swap-in will bring walios's own files,
which changes the second one anyway.

## Giving memory back: not built

What is known (penguin-memory's `notes/memory.md`, measured again here): a browser gives a shared memory's pages back only when the whole memory is dropped,
every worker that had it has ended and the page never had it. No browser has `memory.discard`. The shell cannot be moved to a new memory.

The idea of two shared memories (a small one for busybox, a large one made new when its last program ends) needs, in the host:
1. A large memory that no long-lived worker ever had. Today every worker, kernel threads included, gets the pool in its first message from the page
   (`patch-blocks.mjs`: `pool: options.pool` in `start_worker`). The page would have to pass the large memory on without having it (a keeper worker
   that makes it), and only to workers that run a program in it.
2. `exec` of a large program in a new worker that gets the large memory: today `exec` stays in the caller's worker, which has the small one.
3. Firefox does not pass a shared memory through a MessagePort, so there the keeper cannot hand it to workers it did not start.
4. When the large memory is empty: end its workers (not put them back among the ready ones) and the keeper; make a new one on the next large `exec`.

Points 1, 2 and 4 change `worker.js` and `index.js` through `patch-blocks.mjs`, `patch-fast.mjs` and the host itself, which belong to other briefs, and
point 3 has no known way out in Firefox. I did not start on it. With the numbers above, the larger saving per tab is in the workers and the kernel's
memory; giving back would only change the "15 s later" line (Chromium: 1,016 MB, of which about 300 MB was the Python program).

## Checks (Mac, `BLOCKS=4095`, `sh full.sh 1`, after the last change)

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| `t-fork.sh` | 18 ok | 18 ok | 18 ok |
| `mods.py` with numpy | 15 ok | 15 ok | 15 ok |
| `stop.sh` with numpy | 13 ok | 13 ok | 13 ok |
| `t-start.sh` | 16 ok | 16 ok | 16 ok |
| `t-limit.sh` | 7 ok | 7 ok | 7 ok |
| `t-crowd.sh` | 13 ok | 13 ok | 13 ok |
| `t-busy.sh` | 6 ok | 6 ok | 6 ok |
| `t-idle.sh` | 2 ok | 2 ok | 2 ok |

No FAIL anywhere. Node: `t-access.mjs 4000` ok (seed 678337090), and 6,000 with `params` and with `mask` before; `t-pool.mjs 400 20 12 100` and
`128 20 10` ok after the pool went back to its original.
