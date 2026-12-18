# WebKit: program start, stack, many programs (2026-12-17)

**On a Mac, WebKit 27.2 is not slow.** The slowness was Playwright's WebKit 26.5 on the owner's Windows PC, which nobody uses as a browser.
What WebKit on a Mac did have was too little stack for the shell. That is fixed (`fewer-locals.js`).
The page that crashed with very many programs was Chromium's, at about 375 workers. Now the program that is one too many gets an error.

## Start times

Best of three rounds, ms, Mac mini:

| | WebKit | Chromium | Firefox |
|---|---:|---:|---:|
| first Python in a page | 80 to 90 | 70 to 80 | 120 to 130 |
| boot to first output | about 300 | about 200 | about 340 to 480 |

Later Python starts in WebKit take 10 to 40 ms. A first Python that ends with an error takes 70 to 80 ms, later ones 30 to 50.

### Why it was slow on the PC

WebKit there runs Python in its interpreter at first, and growing the memory is slow. Linux, instances and system calls are not the problem.
First `python3 -c pass` in a page, one traced run, 2,467 ms: Python's own wasm, cold, with growing its memory 1,952; compiling 403; making the
instance 64; Linux (330 system calls) 31; reading the program file 16.

- A loop of 1,000,000 rounds in Python took 790 ms normally, 1,890 ms without WebKit's best compiler and 25,200 ms with the interpreter alone.
- One `memory.grow` of a 4 GB shared memory takes about 40 ms there, even by one page. On the Mac it takes under 1 ms.

### Tried and dropped

Both helped on the PC only, where the first Python went from 2,460 to 1,280 (first change) to 200 ms (both). On the Mac:

| | first Python in WebKit, Mac | in git |
|---|---:|---|
| neither | 80 to 90 ms | |
| growing the memory in steps of 64 MB | 80 to 90 ms | f417933 |
| also running Python ahead of time while Linux boots | 30 to 70 ms, but boot to first output 380 ms instead of 300 | 6bde25d |

Running ahead of time also took Firefox's first Python from 120 to 130 ms down to 20. It costs memory, boot time and a fair amount of code for a gain that happens
once per page. If that is ever wanted, take it from 6bde25d.

## Stack: programs that call themselves

`recursion` in `t-fork.sh` (6 nested subshells) failed in WebKit on the Mac. Cause: walios's busybox got its fork support added as the last build
step, and nothing tidied up after it. Its functions have up to 1,536 locals, nearly all short-lived. The browser's first, unoptimised code keeps a place
on the stack for each of them, and WebKit gives a worker much less stack than the others. A page cannot ask for more.

`fewer-locals.js` lets locals that are never needed at the same time share a place: 36,894 locals become 3,736 in the 216 functions it changes, the most in
one function goes from 1,538 to 87 (both with parameters). The program does exactly the same. It takes about 200 ms per busybox, once.
Python gains nothing from it (its functions are small already).

`t-deep.sh`, shared memory, Mac:

| | WebKit before | now | Chromium before | now | Firefox before | now |
|---|---:|---:|---:|---:|---:|---:|
| nested subshells that work (the test stops at 40) | 4 | 40 | 40 | 40 | 40 | 40 |
| shell function calling itself, works at | 6 | 150 | 292 | 292 | 96 | 570 |
| and not at | 8 | 188 | 366 | 366 | 121 | 713 |

A program that goes too deep ends as on Linux: status 139, "Segmentation fault" from the shell, and the system goes on. Inside `$( )` the output is simply empty,
so it can look silent there; the status is still 139.

Where it runs: `to-block.mjs` does it before converting, `rootfs.mjs` for the version with separate memories. **After merging, run
`node to-block.mjs bin/busybox.wasm bin/busybox.blk.wasm` once in each folder** (`setup-worktree.mjs` does it for new ones). A program with fork support that
a user installs needs the same step before `toBlock`; nothing does that yet. Better still: walios could build busybox with one more pass at the end
(binaryen's `--coalesce-locals` gave the same depths), which would also help walios itself.

Tests: `node t-locals.mjs` makes random functions with jumps, loops and exceptions and compares them before and after (20,000 functions, 0 differ; it notices when
either of the two safety rules is taken out). Binaryen's own random programs: 276, 0 differ (not kept, needs binaryen).

## Many programs at once

`t-many.sh`, shared memory, Mac. Alive together, each confirmed by its exit status:

| | WebKit | Chromium | Firefox |
|---|---|---|---|
| small programs | 400 | 260 | 400 |
| Pythons | 50 | 250 | 50 |

These are the sizes tried, not the limits, except in Chromium. Nothing stopped or froze in WebKit.

**Chromium crashed the page at about 375 workers** when that many programs were started on a fresh page (every one of more than 12 runs, with the old and the new busybox; after a first round of 300 programs, 400 did work).
What ran out is the space for compiled JavaScript: all workers of a page share one space of fixed size (128 MB as far as I know, not looked up), and each worker whose
JavaScript gets warm takes a block of it. With V8's first compiler off (`--no-sparkplug`) 400 programs ran; with the other two off they still crashed. Limiting how many workers start at
the same time (4, 16, 64) changed nothing and is not in the code. A page cannot change the setting, so Linux now allows 320 tasks in Chromium
(`sysctl.kernel.threads-max` at boot, from `patch-fast.mjs`; `globalThis.MAX_TASKS` sets another number, 0 none). About 50 of them belong to the kernel,
and each thread counts. One more program gives "can't fork: Resource temporarily unavailable", and the system goes on.


## Checks on the final code (Mac)

| | Chromium | WebKit | Firefox |
|---|---:|---:|---:|
| `t-fork.sh`, separate memories, of 18 | 18 | 18 | 18 |
| `t-fork.sh`, shared, of 18 | 18 | 18 | 18 |
| `mods.py`, of 15 | 15 | 15 | 15 |
| `stop.sh`, of 12 | 12 | 12 | 12 |
| `t-start.sh`, of 16 | 16 | 16 | 16 |
| `t-start.sh` and 30 Python starts, three times | all | all | all |

In the first pass four runs in a row did not finish: `stop.sh` and `t-start.sh` in Chromium, then both `t-fork.sh` in WebKit. Their output was lost, so the reason is
not known. Each was run three more times and finished completely. Everything before and after them passed.

Program start in Chromium (`short2.sh`, best of three, taking turns), old and new busybox: fork 466 and 466 us, start `/bin/true` 533 and 500, fork then exec 1,350 and 1,350,
`a | b` 800 and 800.

Not run on the final code: WebKit on the PC; `t-many.sh` with separate memories. `t-deep.sh` with separate memories in WebKit did not finish in 100 s (20 nested subshells and
150 calls had worked by then); not looked into.

## Not explained

In Playwright's WebKit on the PC, Linux stood still three times: twice with separate memories (once with "rcu_sched detected stalls"), once while booting with
shared memory. Not seen on the Mac.

## Tools

- `TRACE=1 node patch-host.mjs`, a run with `TRACE=t.json`, then `node trace-py.mjs t.json 100`: for each program start over 100 ms, the time in
  file reading, compiling, instance, Linux, growing memory and its own code.
- `BOOTLOG=1 node patch-host.mjs` and `VERBOSE=1`: when each step of booting is done.
- `page.mjs file.js`: measures one browser feature in an empty page.
- `t-pystart.sh`: Python starts. `t-deep.sh`: how deep. `t-many.sh`: many programs at once.
