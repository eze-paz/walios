# Speed and comparison

## Where Walios comes from

We were building AI agents that work in a sandbox inside the user's browser tab, with
nothing running on a server.

- **Pyodide was the obvious start.** It is fast because Python runs as wasm, with no
  emulated CPU underneath. Full VMs in the browser (x86 emulators, binary translators)
  can run anything, but at a fraction of that speed.
- **Pyodide stops at Python.** An agent needs a shell, processes, git, a compiler, node
  and whatever command-line tool the task calls for. Pyodide offers Python and a
  curated set of packages.

Walios is the combination: **Linux compiled to wasm, at Pyodide-class speed.** Each
program is compiled to wasm the way Pyodide compiles CPython, so it runs without an
emulator. A small kernel gives those programs real Linux processes, files and sockets,
and a build farm compiles Alpine's package catalog for it.

## Benchmark

On the same GitHub runner, the same pure-Python benchmark
([`tests/bench/python`](../tests/bench/python/bench.py)) totals:

| | total (ms, lower is better) | startup (s) | what it is |
|---|---:|---:|---|
| native CPython | 352.0 | — | the runner's own CPython, for reference |
| Pyodide 314.0.8 | 707.3 | 2.7 | CPython compiled to wasm, Python packages only |
| **Walios** | **747.0** | 1.7 | a Linux userland compiled to wasm: shell, processes, node, clang, ~1,300 Alpine packages |
| [unkernel](https://github.com/pithings/unkernel) 0.3.0 | 9,241.9 | 4.2 | the Linux kernel compiled to wasm, running Alpine aarch64 programs on an ARM64 emulator with a wasm JIT |
| v86 0.5.494 | 17,886.8 | 82.9 | x86 emulator with a wasm JIT, booting Alpine i386 (its Python is 3.12; the others run 3.14) |
| [TabLinux](https://github.com/eze-paz/TabLinux) | 45,469.0 | 15.4 | our RISC-V emulator with a wasm JIT, booting Alpine riscv64 |
| container2wasm 0.8.5 | 76,990.0 | 66.9 | QEMU x86_64 with its wasm JIT, running `python:3.14-alpine` |

Median of 5 runs after a warm-up, timed inside Python, all from one run in headless Chromium 159
([52786959893](https://github.com/eze-paz/walios/actions/runs/52786959893)). The runner's
speed changes between runs, so compare engines within a run only. The README's 12x is
the lowest of four runs with unkernel (12.4 to 13.1); against v86 the same runs gave 23.8 to 24.7. The workloads
are nbody, float, spectral_norm, fannkuch, json, regex and dispatch.

"Startup" is from opening the page to the first line Python runs, in an empty browser, one measurement
per run. The files come from the same machine, so the internet is not in it (except for TabLinux, which loads from its site). unkernel also
installs its Python package in that time. v86 and container2wasm boot a whole system; v86 can skip
that by loading a saved state, which is not measured here.
On a real first visit the downloads come on top: Walios fetches about 25 MB before Python runs, and in
a [run that included them](https://github.com/eze-paz/walios/actions/runs/52786047567) it took 6.7 s, Pyodide 2.2 s.
They are kept in the browser, and once Python has run in a page, starting it again takes about 0.1 s.

Per-workload numbers are in the
[benchmark workflow](../.github/workflows/bench-python.yml)'s job summary. Rerun it from the
Actions tab. It is one kind of work, pure Python on one core: it says nothing about disk, network
or starting programs, and x86-64 programs that Walios runs in its own emulator do not get this speed. WebVM (CheerpX) is left out until Leaning Technologies confirms its licence
allows publishing the results.

## Next to other projects

| | how it runs Linux programs | what runs | processes | open source |
|---|---|---|---|---|
| **Walios** | each program compiled to wasm; a JS kernel implements the Linux syscalls | upstream C/C++/Go/Python/node programs, ~1,300 Alpine packages | `exec`, pipes, ptys, signals; `fork` [with limits](what-runs.md#known-limits) | yes, MIT |
| [v86](https://github.com/copy/v86) | x86 CPU emulator with a JIT to wasm; boots a real kernel | any x86 OS image | yes, inside the guest OS | yes, BSD-2 |
| [WebVM / CheerpX](https://webvm.io) | x86 binary translation to wasm, Linux syscalls emulated | unmodified Debian i386 binaries | yes | the WebVM page is; the CheerpX engine is proprietary |
| [container2wasm](https://github.com/container2wasm/container2wasm) | a container image plus a CPU emulator (QEMU with a wasm JIT, or Bochs/TinyEMU), all compiled to wasm | any container image | yes, inside the guest | yes, Apache-2.0 |
| [unkernel](https://github.com/pithings/unkernel) | the Linux kernel compiled to wasm, plus an ARM64 emulator with a JIT to wasm | Alpine aarch64 packages, unmodified | yes, by the Linux kernel | yes, GPL-2.0 |
| [WebContainers](https://webcontainers.io) | a Node.js-compatible runtime in the browser | node and npm projects | node's child processes | no, commercial licence |
| [Pyodide](https://pyodide.org) | CPython and packages compiled with Emscripten | Python and its scientific stack | no | yes, MPL-2.0 |
| [Linux on wasm](https://lore.kernel.org/lkml/618f3602-03aa-46a8-b2d4-3c9798c4cd2b@icemanor.se/) (2025) | the Linux kernel itself ported as a wasm architecture | BusyBox; experimental | yes | yes, GPL |

The trade-off: emulators run any binary without recompiling it, but every instruction pays
for emulation. Walios needs a recompile (the farm does that at scale), and then each program
runs at wasm speed with no guest OS underneath. Walios started as a RISC-V emulator in the
tab ([TabLinux](https://github.com/eze-paz/TabLinux)). Compiling the programs to wasm
instead is what made it fast enough for agents.
