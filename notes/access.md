# Cheaper memory accesses in the shared memory (penguin-access, 2026-12-17)

bench.py in Chromium on the Mac: **290.5 ms before, 267.9 ms now, 207.2 ms with separate memories.** The target (separate memories) is not reached.
About 231 ms is the floor of this way of sharing: that is what remains with every limit check and loop check taken out. What is left is the one
addition that every access needs to find its block. Safety is the same as before, and is now tested much harder.

The 989.9 / 918.5 / 548.1 ms in the task were measured on the PC; the numbers here are from the Mac mini, which is faster, so compare them only with each other.

## Times

Best of each version, taking turns in one page, ms. "before" is the old converter with only the new header places. "no checks" is unsafe and only shows the floor.

| Mac mini | separate | before | now | no checks |
|---|---:|---:|---:|---:|
| Chromium, bench.py | 207.2 | 290.5 | 267.9 | 231.4 |
| Chromium, the same work in short slices | 199.3 | 279.3 | 252.7 | 219.3 |
| Firefox, bench.py | 246.5 | 358.9 | 332.5 | 281.1 |
| Firefox, short slices | 250.0 | 354.7 | 334.4 | 281.7 |

### Cold and warm

`t-warm.sh`: bench.py five times in a new page, sum of the 7 workloads, ms.

| | separate | before | now |
|---|---:|---:|---:|
| Chromium, first run | 275.4 | 439.7 | 356.6 |
| Chromium, best later run | 207.1 | 291.7 | 265.8 |
| Firefox, first run | 287.9 | 509.3 | 421.7 |
| Firefox, best later run | 248.3 | 357.1 | 338.1 |

The first run is slow with separate memories, too. The likely reason: Python's main loop is one long call, and browsers do not change to optimised code in the middle of a call, so
the first run stays in quickly made code. Later Pythons in the page start with the optimised code. Chromium's second run can still be cold (353.7 here).
The converter cannot change that; a short warm-up of Python by the page could. Not tried.

Firefox's warm time is also much better than its cold one (on the old converter 357 after 509), unlike the earlier measurement where it stayed at 491. I do not know why that one stayed.

| bench.py, Chromium | separate | before | now |
|---|---:|---:|---:|
| nbody | 35.7 | 48.5 | 43.7 |
| float | 30.2 | 41.9 | 38.9 |
| spectral_norm | 42.5 | 62.2 | 57.9 |
| fannkuch | 26.0 | 37.7 | 35.7 |
| json | 15.3 | 21.5 | 19.5 |
| regex | 36.8 | 47.6 | 43.6 |
| dispatch | 20.7 | 31.1 | 28.6 |

| numpy | Chromium: separate | before | now | Firefox: separate | before | now |
|---|---:|---:|---:|---:|---:|---:|
| matmul | 3.54 | 4.09 | 3.76 | 3.38 | 4.82 | 4.78 |
| inv | 1.57 | 2.56 | 2.43 | 1.42 | 3.74 | 3.84 |
| sort | 13.54 | 15.79 | 15.11 | 13.18 | 18.66 | 17.68 |
| sum | 1.19 | 1.34 | 1.32 | 0.26 | 0.56 | 0.50 |
| fft | 1.53 | 1.62 | 1.60 | 0.76 | 0.94 | 0.92 |

`inv` in Firefox did not get better (3.74 before, 3.84 now). Its short inner loops pay for the loop check: 1.52 with no checks at all.

WebKit runs on the PC, one round of each, so these are rough (short slices and numpy):

| WebKit, PC | separate | before | now |
|---|---:|---:|---:|
| the 7 workloads of bench.py | 1,187.8 | 2,980.2 | 1,591.3 |
| matmul | 14.12 | 23.28 | 24.00 |
| inv | 12.96 | 21.14 | 17.38 |
| sort | 27.68 | 48.38 | 29.98 |
| sum | 1.72 | 2.42 | 2.46 |
| fft | 3.60 | 4.16 | 4.26 |

| converting (Mac, best of three) | before | now |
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
| trapping by division, the limit in a local | nothing. Dropped |

Not tried: telling a function that its pointer parameters were already checked by the caller. About 277 of 1,876 million executed checks are on parameters.

The ordinary load in the loop check is safe because the tick call is in the same loop, so a compiler may not move the load out. `stop.sh` covers it.

## Safety

Unchanged rule: a program without threads touches only its block, the page after it, and now also the page before it. `pool.js` gives no page to two blocks.
In the page before, the two header words are at its very start, and the converter's reach ends 64 bytes short of it.

`node t-access.mjs [random programs] [seed]` (plain Node, about 2 minutes for 10,000):
- 109 kinds of access (loads, stores, atomics, SIMD, bulk copy, fill, init) at the edges, with offsets up to 4 GB, exceptions, a block that moves.
- Random programs, original against converted: same result, nothing outside changed, nothing outside visible.
- Last runs: 40,000 programs, all ok (10,000 of them on the final code; after the others only a lookup table changed, with the same bytes for Python, busybox and numpy).
- I broke the converter on purpose in 15 ways. With 5,000 random programs the test first missed 6 of them; it was made harder until it caught all 15.

## For others

**Header words moved:** tick at block start - 65532, size at block start - 65528 (were -12 and -8). `pool.js` on this branch has the three changed offsets.
penguin-memory's rewrite of `pool.js` still uses -12 and an array of two from there. On merging: `header` writes `[0, n * PAGE]` at -65532, and `tickAll`, the tick
for one block and `ticked` use -65532. With the old places Linux panics at start.

**Reconvert on merging:** `node to-block.mjs bin/python_cxx.wasm bin/python.blk.wasm`, the same for busybox, then `node patch-host.mjs`. `bin/` is not in git.

**What the converter relies on in `pool.js`:** a program's limit never shrinks while one of its functions runs; the page before and the page after a block belong to it
alone; a block moves only in a system call or at a tick.

**Better if `pool.js` did it:** zero both of those pages when a block is made. A faulty program can read them without being stopped and could see what an earlier
program left there. Not a way to reach a running program.

Changes in files I do not own: `pool.js` (3 offsets), `run-chrome.mjs` (`MULTI` takes versions from `to-block.mjs`). The first ones are inside ordinary commits
(bb9871a, 2599cb5), not in `[other]` commits as the rules ask.

Measuring: `bash t-cost.sh sep,new 4 cpu|bench|np` (other versions: names in `to-block.mjs`; `old` needs a converter in `bin/old-to-block.js`), `TIMING=1 node t-convert.mjs new`.

## Full check

With `BLOCKS=4095`, and `t-fork.sh` also without it:

| | t-fork | mods | stop | t-start | t-fork, separate |
|---|---:|---:|---:|---:|---:|
| Chromium | 18 ok | 15 ok | 12 ok | 16 ok | 18 ok |
| Firefox | 18 ok | 15 ok | 12 ok | 16 ok | 18 ok |
| WebKit (PC) | 18 ok | 15 ok | 12 ok | 16 ok | 18 ok |
