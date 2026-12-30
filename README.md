<div align="center">

<h1><img src="docs/media/logo.svg" alt="" height="44" align="top"> walios</h1>

**A Linux sandbox for AI agents, inside a browser tab.**<br>
WebAssembly for speed, emulation for compatibility. Nothing to install, no server running the code.

<a href="https://eze-paz.github.io/walios/demos/desktop.html"><img src="docs/media/badge-desktop.svg" alt="Desktop demo" height="26"></a>
<a href="https://eze-paz.github.io/walios/"><img src="docs/media/badge-terminal.svg" alt="Terminal demo" height="26"></a>
<a href="docs/comparison.md#benchmark"><img src="docs/media/badge-benchmarks.svg" alt="Benchmarks" height="26"></a>
<a href="LICENSE"><img src="docs/media/badge-license.svg" alt="License: MIT" height="26"></a>

[![A Linux desktop starts in a browser tab, then installs and runs cmatrix](docs/media/desktop.gif)](https://eze-paz.github.io/walios/demos/desktop.html)

</div>

**Contents:** [Why it's different](#why-its-different) · [See it run](#see-it-run) · [What's inside](#whats-inside) · [Run it yourself](#run-it-yourself) · [Docs](#docs)

## Why it's different

An agent needs a real computer: a shell, files, git, compilers. In the browser, that has meant a choice:

| | Fast | Shell, git, compilers, apps |
|---|:---:|:---:|
| **Emulated PC** (v86, container2wasm) | ❌ | ✅ |
| **Python in WebAssembly** (Pyodide) | ✅ | ❌ |
| **walios** | ✅ | ✅ |

- **Fast:** over 1,200 Linux packages, Python and clang among them, are compiled to WebAssembly. No emulator in between.
- **Compatible:** if a program has no WebAssembly build, `apk add` fetches Alpine's ordinary x86-64 version and runs it
  in an emulator. Slower, but it runs. That's how Chromium works.

A small kernel written in JavaScript gives all of them processes, files and sockets.

![The same Python benchmark: Pyodide 0.4 s, walios 0.5 s, v86 11.0 s, container2wasm 41.7 s](docs/media/speed.svg)

<sub>Same machine, same run. [Method, every engine and the full comparison](docs/comparison.md).</sub>

## See it run

**A browser inside the browser.** Chromium for Linux, on the desktop, in a tab.

[![Chromium on the walios desktop opens kernel.org](docs/media/chromium.gif)](https://eze-paz.github.io/walios/demos/desktop.html)

**Python, a C compiler and node.** All in the tab.

[![numpy, a C program compiled and run, and node in the walios terminal](docs/media/terminal.gif)](https://eze-paz.github.io/walios/)

<sub>Recorded on the public pages, with the waits sped up.</sub>

## What's inside

- **Over 1,200 Alpine packages**, one `apk add` away
- **Python 3.14** with numpy, pandas and matplotlib
- **node 22**, **clang 22**, **Rust** and **Go** programs
- **bash, git, ssh, sqlite** and the usual command line
- **An XFCE desktop** with Chromium
- **Files that stay**: the terminal's home folder is still there when you come back

[Everything that runs, and what doesn't yet](docs/what-runs.md)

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

<a href="https://gasn2.com"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/gasn2-dark.png"><img src="docs/media/gasn2-light.png" alt="GasN2" height="44"></picture></a>

MIT licensed. walios stands on [WALI](https://github.com/arjunr2/WALI) (the Linux interface for WebAssembly),
[YoWASP](https://yowasp.org/)'s LLVM, [Node.js](https://nodejs.org), [Blink](https://github.com/eze-paz/blink) and
[Alpine Linux](https://alpinelinux.org). Full credits: [docs](docs/README.md#credits), [NOTICE](NOTICE).
