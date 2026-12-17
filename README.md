# Penguin: walios's programs on a real Linux kernel (spike)

Question: can the real Linux kernel, compiled to WebAssembly, run walios's existing wasm packages
without rebuilding them? **Yes.** 2026-12-16, local experiment, not for publishing.

- Kernel: `vmlinux.wasm` (Linux 7.1.5) as published on low.land, from tombl/linux (GPL-2.0) and
  tombl/distro (MIT host code). Unchanged.
- Programs: walios's published `busybox.wasm` and `python.wasm`. Unchanged.
- New code: `wali-adapter.js` (system calls by name -> the kernel's numbers and structs, mmap inside the
  program's memory, fork by Asyncify + the kernel's copying clone, threads) and `patch-host.mjs`
  (the edits to the host's worker.js, plus a pool of ready workers).

## Results

| check | result |
|---|---|
| shell: fork, nested subshells, pipes, signals, job control, fifo, tar (`t-fork.sh`) | 18 of 18 in Node, Chromium 159, Firefox 151; WebKit: see below |
| Python (`t-py.py`) | files, mmap, TCP, threads, timer signal, subprocess work |
| `.so` modules (`t-mods.py`) | zlib, sqlite3, numpy 2.5.5 in Chromium, Firefox, WebKit; pandas 3.1.1 groupby in Chromium |
| Python CPU benchmark, total of 7 workloads, two runs each | real Linux 973.4 and 1,000.1 ms; walios 1,195.9 and 970.8 ms (busy PC: no real difference) |

Chromium, this PC (busy, so rough):

| | real Linux | walios |
|---|---:|---:|
| getppid | 2.64 us | 16.01 us |
| read 64 B | 5.44 us | 25.74 us |
| pipe write + read | 10.75 us | 49.06 us |
| stat | 19.37 us | 47.72 us |
| open + read + close | 24.73 us | 100.51 us |
| 50 MB through two pipes | 3,520 and 6,230 ms | 35,190 ms |
| fork + exit + wait (best run) | 14 ms | 4 ms |
| fork + exec (best run) | 30 ms | 2 ms |

Process start in this table is from before the fast start, see the last section.

WebKit: 18 of 18 shell checks, and Python starts; slow.

## Not done

- With separate memories a program stuck in a loop that makes no system call cannot be stopped, not even with `kill -9`, and with one virtual CPU it freezes the system. The shared memory version can (below). In walios, `kill -9` did not stop it within 2 s.
- Starting programs from Python: a real Linux child that shares Python's memory carries out the child part's system calls, then execs (vfork part of `wali-adapter.js`). `os.fork()` itself still answers ENOSYS, as in walios.
- WebKit, 30 programs started from Python (`t-spawn.py`): reserving 2 GB per program, the page crashed in 2 of 3 runs; reserving 512 MB (`MAXMB=512 node patch-host.mjs`) 3 of 3 runs finished; shared 4 GB memory, 1 of 1.
- The first tests and all timings here used `python.wasm`, a small build that cannot load modules anywhere; walios runs `python_cxx.wasm`, now the default.
- Dropbox, OPFS, the network relay, the desktop, dynamic package mounting: nothing was tried.
- Each program still has its own memory, so Safari's limit stays (the host halves the maximum when a memory is refused).
- The kernel is GPL-2.0 and walios is MIT: shipping both together needs a licence decision.

## Run

    node fetch-bin.mjs busybox.wasm python.wasm pylib.tar.gz
    node patch-host.mjs                       # needs vendor/low (the mirrored host package) and tools/ (esbuild)
    node run-node.mjs "$(cat t-fork.sh)" 4 60
    node -r ./pw-159.cjs run-chrome.mjs linux|walios "$(cat micro.sh)" 4

# Second spike: one shared memory, waiting programs moved out (2026-12-16)

Question: can every program share one 4 GB memory, with whole waiting programs moved out when it fills (as
early Unix did), instead of a software MMU? **Yes, it works in Chromium, Firefox and WebKit.**

- `to-block.mjs` converts a finished program, no recompiling: each address gets a limit check and its block's start added.
- `pool.js` hands out blocks, grows and moves them, and picks the program that has waited longest to move out.
- `swap-worker.js` keeps moved-out programs in ordinary buffers, or in a browser storage file (`SWAPFILE=1`).
- `patch-blocks.mjs` connects it to Penguin. A program counts as waiting during every system call; Linux's own
  reads and writes of its memory bring it back first.

| check | result |
|---|---|
| 18 shell checks, 4 GB | 18 in Chromium, Firefox, WebKit |
| 18 shell checks in 24 MB (Node) | 18, with 177 move-outs |
| five Pythons with 60 MB each in 128 MB (Node), every byte checked | all correct |
| five Pythons with 40 MB each in 128 MB | correct in Chromium (buffers and file), Firefox, WebKit |
| 30 Pythons at once, WebKit, separate memories | page crashed, 3 of 3 |
| 30 Pythons at once, WebKit, shared 4 GB / 256 MB | 30 of 30 / 30 of 30 |

Chromium 159, five alternating rounds, best of each (busy PC):

| | separate | shared |
|---|---:|---:|
| Python benchmark, 7 workloads | 678.0 ms | 961.8 ms |
| getppid | 1.83 us | 2.19 us |
| open + read + close | 12.83 us | 17.19 us |
| fork | 16 ms | 12 ms |
| fork + exec | 37 ms | 41 ms |

The limit check must not contain a call: with one on its failure path the same benchmark took 1,632.6 ms or more.

Limits: programs running at the same moment must fit together; a program with threads has no limit check, so a
bug in it could touch its neighbours; a full shared memory is never given back to the browser; WebKit here is Playwright's build on Windows, not Safari on a Mac or iPhone, and why the separate version
crashes there was not traced.

    node to-block.mjs bin/python.wasm bin/python.blk.wasm     # and busybox
    BLOCKS=128 PY=1 node run-node.mjs "$(cat t-swap.sh)" 2 80      # BLOCKS = shared memory in MB

# `.so` modules and stopping programs in the shared memory (2026-12-17)

- `to-block.js` converts side modules too; `dlopen` converts one that is not converted yet. Converting numpy's modules while
  loading took 9.55 s for the import, converted beforehand 1.87 s (Node), so do it when a package is installed. The runners keep them in `bin/blk/`.
- Every loop looks at one word before its program's block. The swap worker sets it every 10 ms; the program then makes a system
  call, where Linux delivers signals, runs timers and switches to other programs. So `kill`, Ctrl+C, timers, stop and continue
  work in loops, inside numpy calls and with threads, also with one virtual CPU (`t-stop.sh`).
- A loop without calls or inner loops looks every 1,024th time round, and the call sits in a loop wrapped around it. With the
  call inside, `inv` took 17.64 ms instead of 9.68.

| check, shared memory | result |
|---|---|
| 18 shell checks | 18 in Node (also in 32 MB), Chromium, Firefox, WebKit |
| 15 Python and numpy checks (`t-mods.py`) | 15 in Node, Chromium, Firefox, WebKit; pandas in Chromium |
| 12 stop checks (`t-stop.sh`) | 12 in Node, Chromium, Firefox, WebKit |
| four numpy programs in 320 MB, Node (`t-npswap.sh`) | all correct, 77 move-outs |

Python benchmark in Chromium, best of three rounds: separate 548.1 ms, shared without loop check 918.5 ms, with it 989.9 ms.
numpy, best times in ms without / with the check: matmul 14.71 / 12.09, inv 10.55 / 8.87, sort 42.56 / 59.25 (busy PC).

Limits: a C function that only calls itself, with no loop, cannot be stopped until it returns. A child branch of Python's
vfork cannot either. The 10 ms tick runs even when every program waits. WebKit is slow in every version: Python needs 2 to 5 s to
print an error and exit.

# Fast program start (2026-12-17)

Question: is slow program start Linux's fault or the bridge's? **The bridge's.** One `(true)` took 14.4 ms (traced):
about 1.5 ms in Linux, the rest in our JavaScript: message through the page 2.4, new memory and copy 6.2, kernel instance 0.8,
program instance 2.7. `/bin/true` also compiled the program every time (4.5 to 6 ms).

What changed (`fast.js`, `patch-fast.mjs`; `FAST=0 node patch-host.mjs` builds the old way):
- a worker is reused: after its program ends it cleans its memory and gets new instances ready, while nobody waits for it;
- programs start each other directly, worker to worker, without the page;
- compiled programs are kept for all workers, found by comparing the whole file;
- a fork leaves out the unused part of the 8 MB stack; exec stays in the same worker.

It works with separate memories and with the shared 4 GB memory. Chromium 159, `short2.sh`:

| | fork | start /bin/true |
|---|---:|---:|
| separate, before (PC fairly quiet, `short.sh`) | 14 ms | 17 to 20 ms |
| separate, now (PC fairly quiet) | 1.3 ms | 1.2 to 1.5 ms |
| separate, now (later, single run) | 3.4 ms | 2.6 ms |
| shared 4 GB, now (same moment, single run) | 2.7 ms | 3.5 ms |
| shared 4 GB, before (PC busy, single run) | 27.8 ms | 40.2 ms |

The planned alternating rounds were stopped early, so compare only rows with the same load.

Checks on the final build: 18 shell checks in Chromium, both modes. On earlier builds of the same day: 18 in Node, Firefox and
WebKit, 15 Python checks in Chromium (separate), five Pythons in 128 MB (Node), `t-start.sh` (changed files, failed execs, kills, 3,000 starts).
WebKit: only 2 idle memories are kept, more ran out of memory. The shared mode stalled at times and crashed the page once;
after a fix for copies through an outdated view the stress test passed 14 of 14.

Merged with the .so modules and loop checks above, Chromium, both modes: 18 shell checks, 15 Python checks, 16 in `t-start.sh`; 12 stop checks (shared);
WebKit 18 shell checks in both modes. Shared 4 GB, one run: fork 1.8 ms, start /bin/true 2.1 ms, fork then exec 4.2 ms, a | b 4.4 ms.

    TRACE=1 node patch-host.mjs; TRACE=t.json node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-trace.sh)" 4; node trace.mjs t.json
