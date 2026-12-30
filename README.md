# walios

**A full Linux computer in a browser tab: no install, no server, and fast enough for AI
agents to actually use.**

Linux in your browser used to take 11 seconds to run a Python test. Ours takes half a
second. PC emulators run every instruction through an emulated CPU. walios compiles the
programs to WebAssembly instead. That's why it's 20 times faster than v86
([benchmark](#why-walios-exists): v86 10,956.7 ms, walios 486.4 ms).

[![The desktop starts in a browser tab, then installs and runs cmatrix](demos/gifs/desktop.gif)](https://eze-paz.github.io/walios/demos/desktop.html)

*The [live desktop](https://eze-paz.github.io/walios/demos/desktop.html), starting in a browser tab. Waits are sped up in all three recordings.*

**A Linux userland that runs as native WebAssembly in your browser tab.** busybox, bash,
CPython 3.14 with numpy/pandas/matplotlib, node 22, clang 22, git, OpenSSH 10, Go programs,
X11 apps and ~1,300 Alpine packages are ordinary Linux programs compiled for the
[WALI](https://github.com/arjunr2/WALI) ABI (`wasm32-unknown-linux-muslwali`). A
JavaScript kernel in a Web Worker answers their Linux syscalls. No server does the work, and
these programs need no CPU emulator: each command is a wasm module, each syscall a JS function.
Programs that exist only as x86-64 binaries, such as the desktop's Chromium, run too, more
slowly, in an emulator ([Blink](https://github.com/eze-paz/blink)).

> **Try it live:** <https://eze-paz.github.io/walios/>. You get a shell with a persistent
> home directory (OPFS), Python with C extensions, node with npm, an in-tab C compiler and
> `apk add` for the package index. The page is static. Outbound networking (`git clone`,
> `pip`, `npm`, `ssh`) needs a WISP relay of your own, see [Networking](#networking-wisp).
>
> **Try the desktop:** <https://eze-paz.github.io/walios/demos/desktop.html>. A full XFCE
> desktop in the tab: terminal, text editor, PDF viewer and task manager,
> all Linux programs compiled to wasm, and Chromium (Alpine's x86-64 build, run by
> Blink). The first start downloads about 60 MB; other apps follow when needed; Chromium is 240 MB
> more, the first time it is opened. The desktop reaches the web through a small
> relay of its own, with a daily allowance per visitor (`?wisp=` points it at yours).

[![Chromium, running inside the desktop in a browser tab, opens kernel.org](demos/gifs/chromium.gif)](https://eze-paz.github.io/walios/demos/desktop.html)

*A browser in the browser: Chromium for x86-64 Linux opens kernel.org.*

[![numpy, a C compiler and node in the terminal page](demos/gifs/terminal.gif)](https://eze-paz.github.io/walios/)

*The terminal: numpy, a C program compiled and run, and node.*

```
walios:/root$ uname -sm
Linux wasm32
walios:/root$ python3 -c "import numpy as np; print(np.__version__, np.arange(10).sum())"
2.5.5 45
walios:/root$ node -e "console.log(process.version, require('crypto').createHash('sha256').update('x').digest('hex').slice(0,8))"
v22.23.2 2d711642
walios:/root$ apk add bash && bash -c 'echo $BASH_VERSION'
5.3.9(1)-release
walios:/root$ printf '#include <stdio.h>\nint main(){puts("hello from wasm clang");}' > h.c && cc h.c -o h && ./h
hello from wasm clang
```

One cold run on the public page in headless Chromium on a busy laptop, so treat these as
rough (`tests/checks/site-smoke.mjs --url`):
prompt in **5.1 s** including the one-time isolation reload, python3 + numpy import 11.4 s,
node 5.5 s, `apk add bash` 4.0 s, first `cc` compile and run 15.3 s. Most of that is the
first download. After it, each command starts in tens of milliseconds.

---

## Why walios exists

We were building AI agents that work in a sandbox inside the user's browser tab, with
nothing running on a server.

- **Pyodide was the obvious start.** It is fast because Python runs as wasm, with no
  emulated CPU underneath. Full VMs in the browser (x86 emulators, binary translators)
  can run anything, but at a fraction of that speed.
- **Pyodide stops at Python.** An agent needs a shell, processes, git, a compiler, node
  and whatever command-line tool the task calls for. Pyodide offers Python and a
  curated set of packages.

walios is the combination: **Linux compiled to wasm, at Pyodide-class speed.** Each
program is compiled to wasm the way Pyodide compiles CPython, so it runs without an
emulator. A small kernel gives those programs real Linux processes, files and sockets,
and a build farm compiles Alpine's package catalog for it.

On the same GitHub runner, the same pure-Python benchmark
([`tests/bench/python`](tests/bench/python/bench.py)) totals:

| | total (ms, lower is better) | Python | first result (s) | what it is |
|---|---:|---|---:|---|
| native CPython | 218.7 | 3.14.10 | — | the runner's own CPython, for reference |
| Pyodide 314.0.8 | 437.4 | 3.14.2 | 2.1 | CPython compiled to wasm, Python packages only |
| **walios** | **486.4** | 3.14.7 | 9.6 | a Linux userland compiled to wasm: shell, processes, node, clang, ~1,300 Alpine packages |
| v86 0.5.494 | 10,956.7 | 3.12.16 | — | x86 emulator with a wasm JIT, booting Alpine i386 |
| container2wasm 0.8.5 | 41,700.0 | 3.14.10 | 69.5 | QEMU x86_64 with its wasm JIT, running `python:3.14-alpine` |
| [TabLinux](https://github.com/eze-paz/TabLinux) | 45,615.0 | 3.14.10 | 27.1 | our RISC-V emulator with a wasm JIT, booting Alpine riscv64 |

Median of 5 runs after a warm-up, timed inside Python, all from one run in headless Chromium 159
([47186129661](https://github.com/eze-paz/walios/actions/runs/47186129661)). The runner's
speed changes between runs, so compare engines within a run only. The workloads are nbody,
float, spectral_norm, fannkuch, json, regex and dispatch. "First result" is from page load to
the first workload's line, so it includes downloads and boot; for v86 the harness does not
measure it. Per-workload numbers are in the
[benchmark workflow](.github/workflows/bench-python.yml)'s job summary. Rerun it from the
Actions tab. WebVM (CheerpX) is left out until Leaning Technologies confirms its licence
allows publishing the results.

## What runs

| | status |
|---|---|
| **Alpine packages** | A build farm on GitHub Actions cross-compiles Alpine's aports catalog. The package index has 1,454 packages, and **1,287 of them have a file to install**; the other 167 built with nothing to run on their own (mostly libraries). Highlights: bash, coreutils, util-linux, sqlite, Lua 5.4, Tcl/Tk, lighttpd, git, OpenSSH, tesseract, poppler, qpdf, mupdf, glib/pango/harfbuzz. `apk add <name>` installs one, and the **＋ packages** panel lists them. |
| **Python** | CPython 3.14 with numpy, pandas, matplotlib, lxml, Pillow and python-docx. C extensions load as wasm side modules through `dlopen`. `pip install` works for pure-Python wheels. |
| **node** | node v22: node's own `lib/*.js` runs on the browser's V8 over walios syscalls, with crypto, zlib and TLS compiled to wasm. **2,324 of node v22's 3,856 `test/parallel` tests pass.** `npm-lite` installs packages from the npm registry. |
| **C/C++** | clang 22 and wasm-ld in the tab (one 75 MB module). `./configure && make` works for autotools packages, and `build-pkg <aport>` builds an Alpine APKBUILD in the tab. |
| **Go** | A `GOOS=linux GOARCH=wasm` port that targets WALI (`build/compiler/go/`): goroutines, files, DNS/TCP and Go's own TLS. rclone and other Go programs are in the package index. |
| **X11** | Xvfb, jwm/twm, xterm, xeyes, Tk and a GTK 3 demo are in the index. The [desktop demo](https://eze-paz.github.io/walios/demos/desktop.html) runs XFCE in the tab; on the shell page, `xshot` writes the display to a PNG. |
| **Rust** | `rustc hello.rs && ./hello` works in the tab, with the Rust standard library (`rustc` is a 126 MB module). There is no cargo yet, and `rustc --test` fails because the test crate is not included. |

## How it compares

| | how it runs Linux programs | what runs | processes | open source |
|---|---|---|---|---|
| **walios** | each program compiled to wasm; a JS kernel implements the Linux syscalls | upstream C/C++/Go/Python/node programs, ~1,300 Alpine packages | real `fork`/`exec`, pipes, ptys, signals | yes, MIT |
| [v86](https://github.com/copy/v86) | x86 CPU emulator with a JIT to wasm; boots a real kernel | any x86 OS image | yes, inside the guest OS | yes, BSD-2 |
| [WebVM / CheerpX](https://webvm.io) | x86 binary translation to wasm, Linux syscalls emulated | unmodified Debian i386 binaries | yes | the WebVM page is; the CheerpX engine is proprietary |
| [container2wasm](https://github.com/container2wasm/container2wasm) | a container image plus a CPU emulator (QEMU with a wasm JIT, or Bochs/TinyEMU), all compiled to wasm | any container image | yes, inside the guest | yes, Apache-2.0 |
| [WebContainers](https://webcontainers.io) | a Node.js-compatible runtime in the browser | node and npm projects | node's child processes | no, commercial licence |
| [Pyodide](https://pyodide.org) | CPython and packages compiled with Emscripten | Python and its scientific stack | no | yes, MPL-2.0 |
| [Linux on wasm](https://lore.kernel.org/lkml/618f3602-03aa-46a8-b2d4-3c9798c4cd2b@icemanor.se/) (2025) | the Linux kernel itself ported as a wasm architecture | BusyBox; experimental | yes | yes, GPL |

The trade-off: emulators run any binary without recompiling it, but every instruction pays
for emulation. walios needs a recompile (the farm does that at scale), and then each program
runs at wasm speed with no guest OS underneath. walios started as a RISC-V emulator in the
tab ([TabLinux](https://github.com/eze-paz/TabLinux)). Compiling the programs to wasm
instead is what made it fast enough for agents.

## Architecture

```
 page (terminal.html)           xterm.js pty <-> postMessage
        |
        v
 wali-worker.js  -- KERNEL --  VFS, process table, ptys, signals, sockets,
        |                      dlopen loader, lazy tar mounts, OPFS bridge
        |   SharedArrayBuffer control block per process
        +-- wali-proc-worker.js   process 1 (e.g. ash)      \ one Web Worker
        +-- wali-proc-worker.js   process 2 (e.g. python3)  | per Linux process;
        +-- node-proc-worker.js   process 3 (node)          / blocking syscalls
                                                              park in Atomics.wait
 opfs-worker.js   /root on the Origin Private File System (persistent)
 wisp-worker.js   TCP/UDP/ICMP/DNS over one WebSocket to a WISP relay
```

- **ABI.** Guests import `wali.SYS_<name>` with x86-64 syscall numbers and struct layouts.
  The farm's packages are ILP32 (`long` and pointers 32-bit), and the kernel marshals both
  layouts, so unmodified musl programs work.
- **Processes.** Every process has its own worker and instance. The kernel never blocks.
  A blocking syscall sets a flag in the shared control block, and the process worker waits
  on it while the kernel serves everyone else. `fork()` is an Asyncify unwind of the caller,
  a copy of its linear memory into a fresh instance, and a rewind of both
  (`build/compiler/libc/asyncify-fork.md`). `vfork`+`execve` is the cheap path, and it is what
  busybox uses.
- **node** is not a wasm guest. `node-stub.wasm` declares the syscall imports, and the
  kernel starts `node-proc-worker.js` in its place, where node's real JavaScript library
  runs over the same syscalls as every other process.
- **SharedArrayBuffer is required** (a cross-origin isolated page): the worker engine is the
  only one. The public page installs a tiny service worker (`coi-sw.js`) that adds COOP/COEP,
  so it runs on GitHub Pages; a page that cannot be isolated cannot run walios.
- **Python C extensions.** `python_cxx.wasm` exports a complete libc + libc++ and loads
  numpy, pandas, lxml, Pillow, matplotlib and friends as PIC wasm side modules through
  `dlopen`. Package bundles are tarballs mounted lazily on the first import miss.
- **Toolchain in the tab.** `cc` is a driver script around one `clang.wasm` (LLVM 22,
  dispatching on `argv[0]` for clang, wasm-ld, llvm-ar, ...), with the WALI musl sysroot
  and OpenSSL mounted at `/sysroot`.
- **Networking (WISP).** Sockets go to a sibling worker that multiplexes streams over one
  WebSocket to a relay. Three TLS tiers: the relay terminates TLS for busybox `wget`, while
  curl, git, ssh, Python and node run TLS in the guest. Loopback TCP (`nc -l`, a local
  sshd, a node HTTP server) never touches the relay.
- **Persistence.** `/root` is the origin's OPFS. Everything else is an in-memory VFS seeded
  from `rootfs.tar.gz` and the lazy bundles.

## Hosting

The page itself is a few hundred kB of HTML and JS on GitHub Pages. Everything heavy comes from
two mirrors that hold the same files: Dropbox first, then Cloudflare (GitHub Releases behind a
Worker). Two files at the repo root say everything about it:

- **`settings.json`**: every setting a host can change (the mirrors and their order, Python
  paths, debugging), each with what it does. A host overrides one with `self.WALIOS_CONFIG`.
- **`package-index.json`**: every package and binary, with its sha256, size and its link on each
  mirror. Written by `build/farm/cdn/` scripts, never by hand.

A file is stored under its content hash and never overwritten, so every link is cached as
immutable. CI downloads every file from both mirrors and checks they match. See
[build/farm/cdn/README.md](build/farm/cdn/README.md).

## Repository layout

```
demos/     the web pages you open: the terminal, the XFCE desktop, the self-test
kernel/    everything that runs inside the browser tab
build/     how every Linux program gets compiled to wasm
tests/     tests and speed benchmarks
network/   the server you run to give walios internet access (git, pip, npm, ssh)
```

At the root: `index.html` (sends you to the terminal demo), `coi-sw.js` (lets a static host
run the kernel), `settings.json` (every setting a host can change) and `package-index.json`
(every package and binary, with its links).

One level down:

| path | what |
|---|---|
| `kernel/` | the kernel workers (`wali-worker.js`: syscalls, VFS, process table, ptys, mounts; `wali-proc-worker.js`, `opfs-worker.js`, `wisp-worker.js`), the boot library a page loads (`walios-backend.js`), `bin/` (the scripts placed in the Linux image: `cc`, `pip`, `npm`...), `node/` (node on the page's own V8), `wasm/` (hand-written wasm helpers) |
| `build/compiler/` | the compiler and libc: `toolchain.sh`, walios's changes to WALI's musl (`libc/`), the ILP32 sysroot, libffi, the Go port (`go/`), Fortran |
| `build/os/` | one folder per program built by its own script: busybox, CPython, perl, lua, openssh, the root filesystem... |
| `build/workarounds/` | every package that needs more than its name: recipe overrides (`aports/`), packaging rules (`pkg/`), per-package flag lists. The goal is for this folder to shrink |
| `build/farm/` | the GitHub Actions jobs that build Alpine's packages and publish them (`cdn/`: the mirrors) |
| `tests/c/` | C regression tests run under the Node host (`tests/c/run.sh`): fs, pipes, pty, signals, epoll, shm, creds... |
| `tests/e2e/`, `tests/vfs/` | browser end-to-end tests of the kernel and the OPFS bridge; the VFS provider protocol and its conformance suite |
| `tests/farm/` | every package a farm release built, run in the real kernel (headless Chromium); pjdfstest; the XFCE rig |
| `tests/bench/` | benchmarks: `python/` (the CPU benchmark against Pyodide, v86, container2wasm, TabLinux, WebVM) and one-off measurements |
| `tests/checks/` | repo checks run on every push: `check-layout.mjs`, `check-pkg-server.mjs`; and `site-smoke.mjs` (boots the site headless) |
| `tests/host/`, `tests/lib/` | what tests run on: a Node.js host for the same binaries, and the rigs that boot a kernel in headless Chromium |
| `tests/fuse/`, `tests/x86/` | the FUSE examples and pjdfstest build; Alpine x86-64 programs under Blink |

## Run it locally

```
git clone https://github.com/eze-paz/walios
cd walios && python3 demos/coi.py 8765        # static server with COOP/COEP headers
# open http://127.0.0.1:8765/
```

Any static server works if it sends `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`. Without them, the page registers `coi-sw.js`
and reloads once. The OS images still come from the package CDN.

### Networking (WISP)

The page has no network until you point it at a relay. Run one:

```
cd network && WISP_ENABLED=1 WISP_ALLOW_HOSTS='github.com,*.githubusercontent.com,pypi.org,files.pythonhosted.org,registry.npmjs.org' node wisp-standalone.mjs 6970
```

Then open `demos/terminal.html?wisp=ws://127.0.0.1:6970/wisp` once. The URL is remembered in
localStorage, and an empty `?wisp=` clears it.

- **Allow-list.** The relay only reaches the hosts and ports you allow, and it can require
  a token (`WISP_TOKEN`). Do not expose an open relay.
- **Limits.** For a relay strangers can reach: `WISP_ALLOW_ORIGINS` (which sites may use it; only
  browsers are bound by that), `WISP_MAX_CONNS`, `WISP_MAX_CONNS_PER_IP`, `WISP_MAX_MB_PER_DAY`,
  `WISP_MAX_MB_PER_DAY_PER_IP`, `WISP_MAX_REQUESTS_PER_MIN_PER_IP`, `WISP_DENY_HOSTS`, and
  `WISP_TRUST_PROXY=1` behind a proxy that sets `X-Real-IP`.
- **No third-party relays.** Public WISP relays will not work: the TLS-terminating
  connection type and the DNS/ICMP frames walios uses are extensions of this relay.

### Tests

- `node tests/checks/site-smoke.mjs` boots the site headless and runs the commands at the top
  of this file. Pass `--url https://eze-paz.github.io/walios/` to test the live page.
- `demos/selftest.html` runs scripted assertions against a fresh kernel (VFS, OPFS
  persistence, permissions as uid 1000, signals, pipes). It reports `pass=N fail=M` in the
  page title.

## Building the binaries

Nothing in the package releases is hand-written wasm. It is all upstream source compiled
with the WALI toolchain.

- **The farm** (`build/farm/`, `.github/workflows/farm.yml`) builds Alpine aports in parallel
  shards and publishes each run as a `farm-*` release with an `index.json`.
- **Runtimes** (`build/os/`) are busybox, CPython, perl, lua and libffi.
- **clang.wasm** is [YoWASP](https://yowasp.org/)'s LLVM 22 build, converted to import a shared
  memory (threads need it). It is served from the package mirrors like the other OS images.

Rule for package work, learned the hard way: when a package fails here, the OS or the
toolchain is breaking the Linux contract. Fix the loader, the sysroot or the kernel, never
the package source.

## Help wanted

The fastest way in is a package that fails. The farm's `failed` list in each
`farm-*/index.json` has a reason per package.

- **Rust:** cargo in the tab, the test crate (`rustc --test`), and Rust crates in the farm.
- **Go:** carry the Go port forward and get more Go programs passing.
- **node:** 1,532 of node's `test/parallel` tests still fail. The worst modules are fs,
  worker, vm, cluster and http.
- **Browsers:** Chromium in the desktop is slower to start in Safari than in Chrome.
- **Shared libraries (pending):** the farm links every program statically, so each GTK
  program carries its own copy of GTK, GLib, cairo and pango (`gtk3-hello` is 14.6 MB).
  Linux installs `libgtk-3.so` once and every program maps the same copy. The walios
  equivalent: build those libraries as shared wasm modules, link programs against them,
  have the kernel load a program's needed modules before `main` (today a side module is
  only loaded by `dlopen`, as Python loads tkinter), apply fpcast-emu consistently across
  the program and its modules, and keep relinking them for each new thread. The kernel's
  compiled-module cache then compiles each library once for every process. Until then the
  XFCE desktop uses static programs.

## Known limits

- **Autotools.** Builds need release tarballs with a pre-generated `configure`.
- **Browsers.** Chrome and Edge, on desktop and Android, are what this is developed
  against. CI also runs the terminal in Firefox and in WebKit, Safari's engine
  (`.github/workflows/browsers.yml`): the shell, Python with numpy, node, `apk`, ssh and `cc`
  pass in Firefox and as an iPhone. On a Mac's own WebKit (macOS 27.2) `cc`, the XFCE desktop and
  its Chromium work too (tried by hand, 2026-12-25). Not tested on a real iPhone.

## Credits

The ABI and the musl port are the [WALI project](https://github.com/arjunr2/WALI) (Arjun
Ramesh et al., CMU, MIT license). `clang.wasm` starts from the [YoWASP](https://yowasp.org/)
LLVM build, and node's JavaScript library is [Node.js](https://nodejs.org)'s own (MIT).
Everything on top is this repository, MIT licensed: the browser kernel and process model,
the OPFS and WISP bridges, the dlopen loader and Python bundles, the node host, the in-tab
toolchain, the farm, the Go port and the tests. Bundled programs keep their own licenses,
listed in [NOTICE](NOTICE).
