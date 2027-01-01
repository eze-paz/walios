<div align="center">

<h1><img src="docs/media/logo.svg" alt="" height="44" align="top"> Walios</h1>

**A Linux sandbox for AI agents, inside a browser tab.**

An operating system built for the browser, that runs Linux programs compiled to WebAssembly. 12x faster than the best emulator.

<a href="https://eze-paz.github.io/walios/demos/desktop.html"><img src="docs/media/badge-desktop.svg" alt="Desktop demo" height="26"></a>
<a href="https://eze-paz.github.io/walios/"><img src="docs/media/badge-terminal.svg" alt="Terminal demo" height="26"></a>
<a href="docs/comparison.md#benchmark"><img src="docs/media/badge-benchmarks.svg" alt="Benchmarks" height="26"></a>
<a href="LICENSE"><img src="docs/media/badge-license.svg" alt="License: MIT" height="26"></a>

[![A Linux desktop starts in a browser tab, then installs and runs cmatrix](docs/media/desktop.gif)](https://eze-paz.github.io/walios/demos/desktop.html)

</div>

## Why Walios exists

An AI agent needs a real computer: a shell, files, git, compilers. Usually that means renting it a machine in the cloud.
We wanted that computer inside the user's own browser tab, with no server at all. Nothing did the whole job:

- **Pyodide** runs code in the browser very fast, but only Python. It also has quirks that often trip up AI agents: no
  subprocesses, for example, and its own way of installing packages.
- **v86 and similar virtual machines** emulate a whole computer in WebAssembly and start Linux on it. That runs almost any
  Linux program, but at the cost of speed. The truth is that
  porting Linux will always be suboptimal due to the nature of how WebAssembly works: only an OS built specifically for
  WebAssembly can run programs at WebAssembly's full speed.

So we compiled over 1,200 Linux packages to WebAssembly, and wrote a small kernel in JavaScript that gives them
processes, files and sockets. If a program has no WebAssembly build, `apk add` fetches Alpine's ordinary x86-64 version
and runs it in our custom optimized emulator, based on [Blink](https://github.com/eze-paz/blink). Slower, but it runs. That's how Chromium works.

**See an agent use it:** [sandpie](https://sandpie.app), the AI agent by GasN2, runs its Linux commands in Walios, inside your browser.

## Performance

**12x faster than the fastest browser emulator we tested.** An emulator has to
translate a program's instructions while it runs. Walios programs already are WebAssembly, so the browser runs them directly.

![python3 bench.py: Pyodide 0.7 s, Walios 0.7 s, unkernel 9.2 s, v86 17.9 s, container2wasm 77.0 s](docs/media/speed.svg)

[`bench.py`](tests/bench/python/bench.py) is seven classic Python programs, the same file on the same machine for every
engine. It measures processor speed, not startup. [Method and full results](docs/comparison.md#benchmark).

## See it run

**A browser inside the browser.** Chromium for Linux, on the desktop, in a tab.

[![Chromium on the Walios desktop opens kernel.org](docs/media/chromium.gif)](https://eze-paz.github.io/walios/demos/desktop.html)

**Python, a C compiler, node and git, in a lean terminal.** This is closer to how a real agent would interact with Walios.

[![numpy, a C program compiled and run, node and a git clone in the Walios terminal](docs/media/terminal.gif)](https://eze-paz.github.io/walios/)

## What's inside

- **Linux processes**: many at once, with pipes, signals, job control and terminals ([`fork` has limits](docs/what-runs.md#known-limits))
- **Over 1,200 Alpine packages**, one `apk add` away
- **Python 3.14** with numpy, pandas and matplotlib
- **node 22**, **clang 22**, **Rust** and **Go** programs
- **bash, git, ssh, sqlite** and the usual command line
- **[Blink](https://github.com/eze-paz/blink)**, an x86-64 emulator that runs Linux programs with no WebAssembly build
- **An XFCE desktop** with Chromium
- **Internet access** for git, pip, npm and ssh, through a small [WISP relay](docs/networking.md) you can host yourself
- **Loads only what you use**: the terminal opens with a 2.5 MB download, and Python, node or the C compiler are
  [fetched the first time you run them](docs/architecture.md#nothing-loads-until-you-use-it)
- **Files that stay**: the terminal's home folder is still there when you come back

[Table of what runs so far](docs/what-runs.md)

## Run it yourself

```
git clone https://github.com/eze-paz/walios
cd walios && python3 demos/coi.py 8765
```

Open <http://127.0.0.1:8765/>. It is a static site: any web host can serve it.

## We need your help

This is a whole operating system, built by a very small team. There is far more to do than we can do alone, and you don't
need to know how a kernel works to make a difference. Pick what suits you:

- **Ten minutes:** open the [terminal](https://eze-paz.github.io/walios/), run something you use every day, and
  [tell us what broke](https://github.com/eze-paz/walios/issues/new?template=broke.yml).
- **An evening:** take a package that installs but was never properly tested, and find out whether it really works.
- **Node people:** 1,532 of node's own 3,856 tests still fail. Every one you fix makes more programs run.
- **Rust people:** `rustc` works in the tab, `cargo` doesn't yet.
- **Kernel people:** shared libraries, so that programs stop carrying their own copy of GTK.

[Contributing](CONTRIBUTING.md) says how to join in, and [where to start](docs/development.md#help-wanted) has more ideas. Not sure what to pick? Open an issue and say what you're good at.

## Docs

- [Speed and comparison](docs/comparison.md)
- [What runs](docs/what-runs.md)
- [How it works](docs/architecture.md)
- [Networking](docs/networking.md): internet access for the page
- [Host your own](docs/development.md#host-your-own): a page of yours that runs Walios
- [Packages](docs/development.md#packages): download them, build them, add yours
- [Development](docs/development.md): layout, tests and where help is wanted

---

With support from

<a href="https://gasn2.com"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/gasn2-dark.png"><img src="docs/media/gasn2-light.png" alt="GasN2" height="44"></picture></a>

MIT licensed. Walios stands on [WALI](https://github.com/arjunr2/WALI) (the Linux interface for WebAssembly),
[YoWASP](https://yowasp.org/)'s LLVM, [Node.js](https://nodejs.org), [Blink](https://github.com/eze-paz/blink) and
[Alpine Linux](https://alpinelinux.org). Full credits: [docs](docs/README.md#credits), [NOTICE](NOTICE).
