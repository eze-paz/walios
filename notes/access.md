# Cheaper memory accesses in the shared memory (penguin-access, 2026-12-17)

bench.py on the Mac, sum of 7 workloads, best of each version taking turns in one page (compiled code warm), ms:

| | separate | before | now | no checks (unsafe, the floor) |
|---|---:|---:|---:|---:|
| Chromium | 207.7 | 288.0 | **266.1** | 231.1 |
| Firefox | 248.1 | 355.8 | **311.7** | 271.1 |
| WebKit | 157.2 | 403.7 | **283.8** | 181.7 |

Separate memories are not reached. The floor is what remains with every limit and loop check taken out: each access still needs one addition to find its block.
WebKit: most of the cost is the checks, not the block's start (24.5 ms of the 246.5 ms it was behind).
A second form of the check brings WebKit to 271.5, but Chromium to 281.7. It is an option, `{ trap: 'pick' }`, not switched on.

The 989.9 / 918.5 / 548.1 ms in the task were measured on the PC; the numbers here are from the Mac mini, which is faster, so compare them only with each other.

## Times

### Cold and warm

`t-warm.sh`: bench.py five times in a new page, sum of the 7 workloads, ms.

| | separate | before | now |
|---|---:|---:|---:|
| Chromium, first run | 275.4 | 439.7 | 356.6 |
| Chromium, best later run | 207.1 | 291.7 | 265.8 |
| Firefox, first run | 287.9 | 509.3 | 389.4 |
| Firefox, best later run | 248.3 | 357.1 | 312.4 |
| WebKit, first run | 159.4 | 417.8 | 285.9 |
| WebKit, best later run | 159.4 | 407.4 | 285.6 |

Chromium's row is from before the globals became private; that changed nothing there.

The first run is slow with separate memories, too. The likely reason: Python's main loop is one long call, and browsers do not change to optimised code in the middle of a call, so
the first run stays in quickly made code. Later Pythons in the page start with the optimised code. Chromium's second run can still be cold (353.7 here).
The converter cannot change that; a short warm-up of Python by the page could. Not tried.

WebKit has no cold first run.

### numpy, ms

| | Chromium: separate | before | now | Firefox: separate | before | now | WebKit: separate | before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| matmul | 3.48 | 4.10 | 3.77 | 3.36 | 4.82 | 4.72 | 3.38 | 3.86 | 3.68 |
| inv | 1.57 | 2.56 | 2.44 | 1.42 | 3.76 | 3.66 | 1.40 | 2.66 | 2.28 |
| sort | 13.49 | 15.84 | 15.16 | 13.16 | 18.70 | 17.54 | 12.66 | 15.58 | 14.70 |
| sum | 1.19 | 1.33 | 1.32 | 0.26 | 0.56 | 0.50 | 0.18 | 0.34 | 0.32 |
| fft | 1.53 | 1.64 | 1.69 | 0.76 | 0.94 | 0.92 | 0.70 | 0.80 | 0.74 |

### Converting (Mac, best of three; measured before the globals became private)

| | before | now |
|---|---:|---:|
| Python | 334 ms, 13,908,503 bytes | 346 ms, 11,313,732 bytes |
| busybox | 59 ms, 2,557,939 bytes | 218 ms, 2,055,493 bytes |
| numpy, 66 modules | 1,249 ms, 43,740,498 bytes | 1,843 ms, 34,272,052 bytes |

Converting got slower, files got smaller. The results are kept on disk, so each module pays once.

## What the converter does now

It follows every value through a function and leaves a check out when the address is a checked pointer plus or minus less than a page. Of Python's 239,098
accesses 79,910 still have a check (busybox 17,965 of 52,857, numpy 336,528 of 1,016,321). In the benchmark about half of the executed accesses still are checked,
because the hot ones follow pointers just loaded from memory, and nothing is known about those.

| tried | result (short slices, ms) |
|---|---|
| following values, instead of only repeated locals | the main gain |
| block start kept in a local until something may move the block | Chromium 250.6 with, 263.3 without; Firefox 331.7 with, 330.7 without. Kept |
| a page below the block that also belongs to it, so that "pointer minus a little" needs no check | kept; moved the two header words |
| loop check reads its word with an ordinary load instead of an atomic one | Chromium 253.1 to 250.6, Firefox 343.8 to 331.7. Kept |
| constants moved into the instruction | 252.1 to 249.2. Kept |
| checking the pointer instead of pointer plus constant | 252.1 to 268.8, worse. Dropped |
| looking at the loop word every round instead of every 1,024 in innermost loops | Python 248.9 to 246.4, but numpy `matmul` 3.65 to 3.88 and `inv` 2.40 to 2.85, Firefox `inv` 3.82 to 4.64. Dropped |
| branch hints on the limit checks | Firefox 332.4 to 334.6, nothing; Chromium 251.0 to 272.0, worse. Dropped |
| all checks of a function jump to one trap at its end | Firefox 332.4 to 333.6, Chromium 251.0 to 249.7, nothing. Dropped |
| **start and limit as private globals**, set through the exported function `__blk_set(start, limit)` | WebKit 296.0 to 280.7, Firefox 327.2 to 301.6, Chromium 251.1 to 252.8. Kept. Browsers seem to read an exported global through an extra pointer |
| no branch: an address past the limit becomes 4 GB - 1, where the browser itself stops the program (`trap: 'pick'`) | WebKit 280.7 to 267.1, Firefox 301.6 to 306.1, Chromium 252.8 to 264.3. Option |
| trap by dividing by the result of the comparison (`trap: 'div'`) | WebKit 280.7 to 270.1, Firefox 301.6 to 324.3, Chromium 252.8 to 251.3. Option |
| the limit in a local | WebKit 298.9 to 303.1. Dropped |
| in WebKit: loop word every round, no hints, no folding | nothing |
| comparing with a constant instead of the limit (unsafe, only to see) | WebKit 293.7 to 274.6: even the bare comparison is dear there |

`pick` needs the shared memory to end before 4 GB (it has at most 65,535 pages of 65,536), else the last byte would be reachable.
To use it in Safari, programs must be converted per browser: `OPTS='{"trap":"pick"}' node to-block.mjs in out`. Today `bin/python.blk.wasm` and `bin/busybox.blk.wasm` are one file for all.

Not tried: telling a function that its pointer parameters were already checked by the caller. About 277 of 1,876 million executed checks are on parameters.

The ordinary load in the loop check is safe because the tick call is in the same loop, so a compiler may not move the load out. `stop.sh` covers it.

## Safety

Unchanged rule: a program without threads touches only its block, the page after it, and now also the page before it. `pool.js` gives no page to two blocks.
In the page before, the two header words are at its very start, and the converter's reach ends 64 bytes short of it.

`node t-access.mjs [random programs] [seed]` (plain Node, about 2 minutes for 10,000):
- 109 kinds of access (loads, stores, atomics, SIMD, bulk copy, fill, init) at the edges, with offsets up to 4 GB, exceptions, a block that moves.
- Random programs, original against converted: same result, nothing outside changed, nothing outside visible.
- Last run in Node on the final converter: 10,000 programs, all ok; 40,000 on the versions before it.
- `BROWSER=webkit node -r ./pw-159.cjs t-access-web.mjs 3000`: the same test inside a browser. Passed in Chromium and Firefox (6,000 programs each) and WebKit (3,000), all on the Mac, with all three forms of the check.
- I broke the converter on purpose in 15 ways. With 5,000 random programs the test first missed 6 of them; it was made harder until it caught all 15.

## For others

**Header words moved:** tick at block start - 65532, size at block start - 65528 (were -12 and -8). `pool.js` on this branch has the three changed offsets.
penguin-memory's rewrite of `pool.js` still uses -12 and an array of two from there. On merging: `header` writes `[0, n * PAGE]` at -65532, and `tickAll`, the tick
for one block and `ticked` use -65532. With the old places Linux panics at start.

**`pool.js` no longer sets `__blk_G.value` and `__blk_L.value`:** it calls `__blk_set(start, limit)` (the small function `place` above `Block`, used in `sync` and `adopt`).
penguin-memory's `pool.js` needs the same two lines. `__blk_T` is still an exported global.

**Reconvert on merging:** `node to-block.mjs bin/python_cxx.wasm bin/python.blk.wasm`, the same for busybox, then `node patch-host.mjs`. `bin/` is not in git.

**What the converter relies on in `pool.js`:** a program's limit never shrinks while one of its functions runs; the page before and the page after a block belong to it
alone; a block moves only in a system call or at a tick.

**Better if `pool.js` did it:** zero both of those pages when a block is made. A faulty program can read them without being stopped and could see what an earlier
program left there. Not a way to reach a running program.

Changes in files I do not own: `pool.js` (3 offsets; `place`, in an `[other]` commit), `run-chrome.mjs` (`MULTI` takes versions from `to-block.mjs`). The first ones are inside ordinary commits
(bb9871a, 2599cb5), not in `[other]` commits as the rules ask.

Measuring: `bash t-cost.sh sep,new 4 cpu|bench|np` (other versions: names in `to-block.mjs`; `old` needs a converter in `bin/old-to-block.js`), `TIMING=1 node t-convert.mjs new`.

## Full check

With `BLOCKS=4095`, and `t-fork.sh` also without it:

| | t-fork | mods | stop | t-start | t-fork, separate |
|---|---:|---:|---:|---:|---:|
| Chromium | 18 ok | 15 ok | 12 ok | 16 ok | 18 ok |
| Firefox | 18 ok | 15 ok | 12 ok | 16 ok | 18 ok |
| WebKit (Mac) | 17 ok, 1 failed | 15 ok | 12 ok | 16 ok | 17 ok, 1 failed |

The one failure is `recursion`. It also fails with separate memories, where nothing is converted; penguin-webkit found the cause (too many locals in busybox) and has a fix on its branch.
On the PC's WebKit an earlier version of the converter passed all 18.
