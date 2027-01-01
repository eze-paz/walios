# How Walios works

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
  busybox uses. A program only gets the real `fork()` if it was built for it: [which ones, and what happens in the others](what-runs.md#known-limits).
- **node** is not a wasm guest. `node-stub.wasm` declares the syscall imports, and the
  kernel starts `node-proc-worker.js` in its place, where node's real JavaScript library
  runs over the same syscalls as every other process.
- **SharedArrayBuffer is required** (a cross-origin isolated page): the worker engine is the
  only one. The public page installs a tiny service worker (`coi-sw.js`) that adds COOP/COEP,
  so it runs on GitHub Pages; a page that cannot be isolated cannot run Walios.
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

## Nothing loads until you use it

Walios is lazy on purpose. Opening the terminal downloads about 2.5 MB. Python, node and the C compiler are already there
as commands, but their files are only fetched the first time you run them:

- The first `python3` downloads 22 MB, and the first `import numpy` another 16 MB.
- If you never run node or the C compiler, they are never downloaded.
- The browser keeps what it fetched. On the next visit Python starts in about half a second, and after that in 0.1 s.

Measured on the public terminal page, one run on a laptop, 30 December 2026. Times depend on the computer and the connection.

## Hosting

The page itself is a few hundred kB of HTML and JS on GitHub Pages. Everything heavy comes from
three mirrors: [jsDelivr](https://www.jsdelivr.com/) first (the npm package
[`@walios/packages`](https://www.npmjs.com/package/@walios/packages)), then Dropbox, then Cloudflare (GitHub Releases behind a
Worker). They hold the same files, except a few too big for jsDelivr, such as Chromium. Two files at the repo root say everything about it:

- **`settings.json`**: every setting a host can change (the mirrors and their order, Python
  paths, debugging), each with what it does. A host overrides one with `self.WALIOS_CONFIG`.
- **`package-index.json`**: every package and binary, with its sha256, size and its link on each
  mirror. Written by `build/farm/cdn/` scripts, never by hand.

A file is stored under its content hash and never overwritten, so every link is cached as
immutable. CI downloads every file from every mirror and checks they match. See
[build/farm/cdn/README.md](../build/farm/cdn/README.md).
