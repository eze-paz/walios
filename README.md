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
  WebAssembly can get near native execution speed.

So we compiled over 1,200 Linux packages to WebAssembly, and wrote a small kernel in JavaScript that gives them
processes, files and sockets. If a program has no WebAssembly build, `apk add` fetches Alpine's ordinary x86-64 version
and runs it in our custom optimized emulator, based on [Blink](https://github.com/eze-paz/blink). Slower, but it runs. That's how Chromium works.

## Performance

**12x faster than the fastest browser emulator we tested.** An emulator has to
translate a program's instructions while it runs. Walios programs already are WebAssembly, so the browser runs them directly.

![python3 bench.py: Pyodide 0.7 s, Walios 0.7 s, unkernel 9.2 s, v86 17.9 s, container2wasm 77.0 s](docs/media/speed.svg)

[`bench.py`](tests/bench/python/bench.py) is seven classic Python programs, the same file on the same machine for every
engine. It measures processor speed, not startup. [Method and full results](docs/comparison.md#benchmark).

## See it run

**A browser inside the browser.** Chromium for Linux, on the desktop, in a tab.

[![Chromium on the Walios desktop opens kernel.org](docs/media/chromium.gif)](https://eze-paz.github.io/walios/demos/desktop.html)

**Python, a C compiler and node, in a lean terminal.** This is closer to how a real agent would interact with Walios.

[![numpy, a C program compiled and run, and node in the Walios terminal](docs/media/terminal.gif)](https://eze-paz.github.io/walios/)

## Nothing loads until you use it

Walios is lazy on purpose. Opening the terminal downloads about 2.5 MB. Python, node and the C compiler are already there
as commands, but their files are only fetched the first time you run them:

- The first `python3` downloads 22 MB, and the first `import numpy` another 16 MB.
- If you never run node or the C compiler, they are never downloaded.
- The browser keeps what it fetched. On the next visit Python starts in about half a second, and after that in 0.1 s.

## What's inside

- **Real Linux processes**: `fork`, pipes, signals and terminals
- **Over 1,200 Alpine packages**, one `apk add` away
- **Python 3.14** with numpy, pandas and matplotlib
- **node 22**, **clang 22**, **Rust** and **Go** programs
- **bash, git, ssh, sqlite** and the usual command line
- **[Blink](https://github.com/eze-paz/blink)**, an x86-64 emulator that runs Linux programs with no WebAssembly build
- **An XFCE desktop** with Chromium
- **Internet access** for git, pip, npm and ssh, through a small [WISP relay](docs/networking.md) you can host yourself
- **Files that stay**: the terminal's home folder is still there when you come back

[Table of what runs so far](docs/what-runs.md)

## Run it yourself

```
git clone https://github.com/eze-paz/walios
cd walios && python3 demos/coi.py 8765
```

Open <http://127.0.0.1:8765/>. It is a static site: any web host can serve it.

## Docs

- [Speed and comparison](docs/comparison.md)
- [What runs](docs/what-runs.md)
- [How it works](docs/architecture.md)
- [Networking](docs/networking.md): internet access for the page
- [Development](docs/development.md): layout, tests, builds and where help is wanted

---

With support from

<a href="https://gasn2.com"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/gasn2-dark.png"><img src="docs/media/gasn2-light.png" alt="GasN2" height="44"></picture></a>

MIT licensed. Walios stands on [WALI](https://github.com/arjunr2/WALI) (the Linux interface for WebAssembly),
[YoWASP](https://yowasp.org/)'s LLVM, [Node.js](https://nodejs.org), [Blink](https://github.com/eze-paz/blink) and
[Alpine Linux](https://alpinelinux.org). Full credits: [docs](docs/README.md#credits), [NOTICE](NOTICE).
