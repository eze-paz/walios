# Working on Walios

New here? [Contributing](../CONTRIBUTING.md) says how to pick something, what to test and how to send it.

## Repository layout

```
demos/     the web pages you open: the terminal and the XFCE desktop
kernel/    everything that runs inside the browser tab
build/     how every Linux program gets compiled to wasm
tests/     tests and speed benchmarks
docs/      these pages, and the pictures of the main README
network/   the server you run to give Walios internet access (git, pip, npm, ssh)
```

At the root: `index.html` (sends you to the terminal demo), `coi-sw.js` (lets a static host
run the kernel), `settings.json` (every setting a host can change) and `package-index.json`
(every package and binary, with its links).

One level down:

| path | what |
|---|---|
| `kernel/` | the kernel workers (`wali-worker.js`: syscalls, VFS, process table, ptys, mounts; `wali-proc-worker.js`, `opfs-worker.js`, `wisp-worker.js`), the boot library a page loads (`walios-backend.js`), `bin/` (the scripts placed in the Linux image: `cc`, `pip`, `npm`...), `node/` (node on the page's own V8), `wasm/` (hand-written wasm helpers) |
| `build/compiler/` | the compiler and libc: `toolchain.sh`, Walios's changes to WALI's musl (`libc/`), the ILP32 sysroot, libffi, the Go port (`go/`), Fortran |
| `build/os/` | one folder per program built by its own script: busybox, CPython, perl, lua, openssh, the root filesystem... |
| `build/workarounds/` | every package that needs more than its name: recipe overrides (`aports/`), packaging rules (`pkg/`), per-package flag lists. The goal is for this folder to shrink |
| `build/farm/` | the GitHub Actions jobs that build Alpine's packages and publish them (`cdn/`: the mirrors) |
| `tests/c/` | C regression tests (`tests/c/run.sh`), under the Node host and in the real kernel: fs, pipes, pty, signals, fork, epoll, shm, creds... |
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

For internet access in the page, see [networking](networking.md).

## Do not use JSPI

> **Warning:** don't build anything in Walios on JSPI (JavaScript Promise Integration:
> `WebAssembly.promising` and `WebAssembly.Suspending`). Browser support is not mainstream
> enough yet, and a feature that depends on it breaks Walios for real users.

It is not needed either. Every process runs in its own worker, so a system call that has to
wait blocks that worker (`Atomics.wait` on shared memory) while the kernel and the other
processes go on. `fork()` uses Asyncify, which is a pass over the wasm file and works in every
browser. This goes for tests and tools too: what needs several processes at once is tested in
the real kernel (`tests/c/src-kernel/`).

## Tests

- `tests/c/run.sh` compiles the C tests and runs them: `src/` under the Node host, one process
  at a time; `src-kernel/` (fork, job control, live shared memory) in the real kernel, in
  headless Chromium. It needs the compiler, on Linux or WSL: source the toolchain's `env.sh` first.
- `node tests/checks/site-smoke.mjs` boots the site headless and runs the commands
  of [what runs](what-runs.md#a-session-on-the-public-page). Pass `--url https://eze-paz.github.io/walios/` to test the live page.

## Building the binaries

Nothing in the package releases is hand-written wasm. It is all upstream source compiled
with the WALI toolchain.

- **The farm** (`build/farm/`, `.github/workflows/farm.yml`) builds Alpine aports in parallel
  shards and keeps each run in the `prototypes` release with an index.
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
  Linux installs `libgtk-3.so` once and every program maps the same copy. The Walios
  equivalent: build those libraries as shared wasm modules, link programs against them,
  have the kernel load a program's needed modules before `main` (today a side module is
  only loaded by `dlopen`, as Python loads tkinter), apply fpcast-emu consistently across
  the program and its modules, and keep relinking them for each new thread. The kernel's
  compiled-module cache then compiles each library once for every process. Until then the
  XFCE desktop uses static programs.
