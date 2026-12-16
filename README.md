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
| Python (`t-py.py`) | files, mmap, TCP, threads work; timer signal, `_sqlite3` (a .so) and subprocess do not |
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

Starting a process is slow because the whole memory is copied for a fork and the program is instantiated
again every time. walios avoids both (it copies only pages in use and reuses workers).

WebKit: 18 of 18 shell checks, and Python starts; slow.

## Not done

- `.so` modules (dlopen), so no sqlite3 / numpy. walios's loader would have to be moved over.
- `python.wasm` has no Asyncify: its fork is walios's vfork protocol. Newer builds have `SYS_posix_spawn`, which is easier to serve.
- The timer signal (setitimer) into Python was not looked into.
- Dropbox, OPFS, the network relay, the desktop, dynamic package mounting: nothing was tried.
- Each program still has its own memory, so Safari's limit stays (the host halves the maximum when a memory is refused).
- The kernel is GPL-2.0 and walios is MIT: shipping both together needs a licence decision.

## Run

    node fetch-bin.mjs busybox.wasm python.wasm pylib.tar.gz
    node patch-host.mjs                       # needs vendor/low (the mirrored host package) and tools/ (esbuild)
    node run-node.mjs "$(cat t-fork.sh)" 4 60
    node -r ./pw-159.cjs run-chrome.mjs linux|walios "$(cat micro.sh)" 4
