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

## Host your own

Your page and a checkout of this repo, served by the same static server, are enough. Nothing has to be built.
This is a whole page (save it as `mine/index.html` in the checkout and open `http://127.0.0.1:8765/mine/index.html`):

```html
<!DOCTYPE html>
<pre id="out"></pre>
<script>self.WALIOS_CONFIG = { strace: false };   // your settings, before walios-backend.js</script>
<script src="../kernel/walios-backend.js"></script>
<script>
  const W = self.WALIOS_BACKEND, base = '../kernel/', out = document.getElementById('out');
  const worker = new Worker(base + 'wali-worker.js?v=' + W.WORKER_V);
  const pkgs = W.pkgIndex(base);
  const chan = W.hostChannel({ worker, pkgs, onScreen: (text) => { out.textContent += text; } });
  worker.onmessage = ({ data: m }) => {
    if (m.t === 'hostcall') chan.hostcall(m);                 // apk add
    else if (m.t === 'tar-mounted') chan.mounted(m);
    else if (m.t === 'out') m.fd === 1 ? chan.feed(m.s) : (out.textContent += m.s);
    else if (m.t === 'exit') out.textContent += `[exit ${m.code}]`;
  };
  W.runMessage({ base, pkgs, argv: ['busybox', 'ash', '-c', 'uname -a; apk add tree && tree --version'] })
    .then((msg) => worker.postMessage(msg));
</script>
```

[`demos/terminal.html`](../demos/terminal.html) is the full version: an interactive shell, with files that stay after a reload.

**Settings.** `self.WALIOS_CONFIG` overrides any value of [`settings.json`](../settings.json), which explains each one:

| setting | what |
|---|---|
| `packageIndex` | the package list to use, a full URL ([your own list](#use-your-own-package-list)) |
| `mirrors` | where packages are downloaded from, in order |
| `pythonPath`, `sitecustomize` | your own Python modules, and what every `python3` runs at start |
| `imageFilesAt` | where a terminal shows the browser's own files |
| `strace` | log every system call, for debugging |

**Internet access** is not a setting. The page connects to a relay you run: see [networking](networking.md). The relay of our demos
only serves our site.

**Updating:** pull this repo. A change to a kernel worker comes with a new `WORKER_V`, so browsers load the new one.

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

## Packages

[`package-index.json`](../package-index.json) lists every package and binary: its version, its sha256 and its download links.
`node build/farm/cdn/package-index.mjs --check` counts them. Everything is upstream source compiled with the WALI toolchain;
clang is [YoWASP](https://yowasp.org/)'s LLVM 22 build, converted to use shared memory.

The programs need the Walios kernel. They are WebAssembly, but they make Linux system calls, which Wasmtime, Node.js or a
plain web page don't answer.

### Download one

In Walios, `apk add <name>`. Anywhere else, ask the list for the link:

```
node build/farm/cdn/package-index.mjs --url "$(node -p "require('./package-index.json').packages.tree.file")"
```

| file | what | `kind` |
|---|---|---|
| `<name>.wasm` | one program | `exe` |
| `<name>.mod.tar.gz` | files to unpack at `/`: Python, Perl or Lua modules, data, scripts | `mod` |
| `<name>.pkg.tar.gz` | several programs and their files, to unpack at `/` | `pkg` |

A package of kind `lib` with no `file` is a library that is already linked into the programs that use it.

### Build one on your machine

You need Ubuntu 24.04 (WSL should work too) and Node.js 22 or newer. This builds `tree` from Alpine's recipe. The toolchain is
2.2 GB and takes about 3 minutes, once:

```
git clone https://github.com/eze-paz/walios && cd walios
. build/farm/apt-tools.sh && sudo apt-get install -y $APT_TOOLS
bash build/compiler/toolchain.sh ~/walios-toolchain && bash build/compiler/libc-envpatch.sh ~/walios-toolchain
source ~/walios-toolchain/env.sh
bash build/farm/build-one.sh tree overlay out
```

The last line printed says `pass` or `fail`, and `out/` has the program (`tree.wasm`), the log (`tree.log`) and
what other packages can link against (`tree.overlay.tar.gz`). A package that needs libraries builds after them: build each
library first and unpack its overlay with `tar xzf out/<library>.overlay.tar.gz -C overlay`. Python packages also
need the setup in [`farm-wave.yml`](../.github/workflows/farm-wave.yml).

### Build on GitHub

A fork can use the farm, which works out the libraries for you: in your fork, **Actions → farm → Run workflow**, with the
package names in `pkgs`. The result is in the `prototypes` release of your fork. More in [the farm's page](../build/farm/README.md).

### Use your own package list

To run what you built, make a list with your file added and point [your page](#host-your-own) at it. Save this as
`mine/add.mjs`, put `tree.wasm` in `mine/` and run `node mine/add.mjs`:

```js
import fs from 'node:fs';
import crypto from 'node:crypto';
const b = fs.readFileSync('mine/tree.wasm'), list = JSON.parse(fs.readFileSync('package-index.json'));
list.files['mine/tree.wasm'] = { sha256: crypto.createHash('sha256').update(b).digest('hex'), size: b.length,
  mine: 'http://127.0.0.1:8765/mine/tree.wasm' };
list.packages.tree = { ver: '2.3.2', kind: 'exe', file: 'mine/tree.wasm' };
fs.writeFileSync('mine/packages.json', JSON.stringify(list));
```

```js
self.WALIOS_CONFIG = { packageIndex: 'http://127.0.0.1:8765/mine/packages.json', mirrors: ['mine', 'jsdelivr', 'dropbox', 'cloudflare'] };
```

`apk add tree` now installs yours, and everything else still comes from our mirrors.

### Add one to Walios

Send a pull request, without the binary: we build it on GitHub and publish it.

- **It is in Alpine:** add its name to `catalog` in `package-index.json`.
- **It needs a change to build:** first see whether Walios is what breaks. When a package fails here, the OS or the toolchain
  usually breaks the Linux contract, so fix the loader, the C library or the kernel, not the package. If only a workaround is
  possible, it goes in [`build/workarounds/`](../build/workarounds/README.md), with the reason.
- **It is not in Alpine:** add a recipe (`APKBUILD`) in `build/workarounds/aports/community/<name>/`.

Say in the pull request what you ran and what it printed. New builds go to the `prototypes` release; what Walios
installs is in `packages-1`, `packages-2`, ... ([how](../build/farm/cdn/README.md)).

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
