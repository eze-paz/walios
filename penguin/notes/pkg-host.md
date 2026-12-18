# Packages and host calls: the interface for the kernel worker (pg-pkg, 2026-12-18)

Owner: pg-pkg. Files: `pkg-fs.js` (the device), `pkg-worker.js` (its worker), `pkg-host.js` (what the kernel worker calls),
`wali-adapter.js` (exec of stubs, scripts and x86 programs; `node patch-host.mjs` copies it into `host/dist`).
Tests: `t-pkg-hook.mjs` (a run-chrome.mjs HOOK that boots with walios's own `walios-backend.js`), `t-pkg-walios.mjs` (feature checks),
`t-pkg-farm.mjs` (walios's farm e2e on a sample). Results: `notes/pg-pkg.md`.

## How it works
Linux reads a program's bytes from its own file system at exec, so a package has to be a file there. One virtio-fs device
(tag `walios`, FUSE, its own worker) is mounted at `/.walios`:

| path | what |
|---|---|
| `/.walios/run/<name>` | the program the manifest names `<name>`. The first lookup fetches it (`pkg:` names through `packages.index` and `mirrors`, other urls as they are; `?v=` urls kept in Cache Storage), converts it for the shared memory (fewerLocals, toPassive, toBlock; kept in Cache Storage `penguin-pkg-v1`), and unpacks its `lazyTars` before it answers. Looked up again at every exec (entry valid 0). |
| `/.walios/hostcall/<sid>` | a host call channel; `<sid>` is posted with each call (`-` = none). `/dev/hostcall` links to `hostcall/-`; a conversation's own `/dev/hostcall` should link to `hostcall/<its sid>`. Every open is a channel of its own: write request lines, read reply lines. |
| `/.walios/ctl`, `/.walios/ack`, `/.walios/tar/<n>` | the helper's commands (it reads), its answers (it writes) and the tars it unpacks (internal). Two files: with one fd for both, its answer was written over the commands queued behind. |

- `/bin/<name>` is the 16-byte stub `#!wali-manifest\n`, as on walios (programs that `stat` `/bin/xkbcomp` find it; `apk` and walios's
  "real file = more than 16 bytes" rule still hold). Stubs are made only where `/bin/<name>` does not exist; an `apk add`ed package
  replaces a busybox applet link of its name.
- The adapter's `execve` (also `posix_spawn` and the vfork child) looks at the file first: a stub becomes `/.walios/run/<basename>` with argv
  unchanged; `#!<stub>` scripts the same with the interpreter's argv (a missing interpreter, `#!/usr/bin/perl`, is looked for as `/bin/perl`, by its name, as walios does); `/proc/self/exe` with an `argv[0]` whose `/bin/<argv0>` is a stub too; an
  x86-64 ELF runs `blink -0 <path> <argv0> ...` with `BLINK_OVERLAYS=/opt/x86_64:/`, as walios's `x86ExecRewrite`.
- Files go into Linux through a guest helper (a busybox shell the init lines start, in the base mount namespace): the device hands it a tar
  (uncompressed, wasm in it already converted), it runs `tar x` and says when it is done. `mount-tar`, `lazyTars`, `apk add` of a module, the
  run message's blobs and the stubs all end up as ordinary files.
- Channels are cached regular files that only grow: FUSE direct I/O cannot reach a wasm program's memory (EFAULT). A reply is appended when the
  reader asks the file's size; that ask waits at most 2 s, so a read with no reply yet returns 0 bytes after 2 s (walios's clients, apk's
  `hostcall` and sitecustomize, read again). virtio-fs has no FUSE INTERRUPT, so nothing here blocks longer.

## What the kernel worker does (pg-core)

```js
import { startPkg } from '../pkg-host.js';            // path relative to penguin/kernel/
const pkg = await startPkg({
  post: (m) => self.postMessage(m),                    // {t:'hostcall', id, frame, sid} and {t:'tar-mounted', url, ok, err} go there
  base: self.location.href,                            // what relative urls (./node/..., packages.index) are relative to
  remote: await import('../host/dist/virtio/remote.js'), // the SAME module copy bootMachine uses
  sidRoot: '/run/pg/s/{sid}/m',                        // a conversation's root as the base namespace sees it ('' = everything at /)
  debug: '',                                           // '1': device log; 'trace': every FUSE request
});
bootMachine({ plugins: [..., pkg.device] })
pkg.initLines                                          // shell lines for /init, after /proc /sys /dev and before anything runs
await pkg.run(m)                                       // every run message: m.packages, m.manifest, m.lazyTars; makes the /bin stubs
'add-pkg'        -> await pkg.addPkg(m, root?)         // {name, url, tars, lazyTars}: manifest entry + /bin/<name> stub (under root)
'mount-tar'      -> pkg.mountTar(m, root?)             // {url, prefix}; posts {t:'tar-mounted', url, ok, err} itself
'hostcall-reply' -> pkg.hostcallReply(m)               // {id, reply}
await pkg.loadTar(url, prefix, root?)                  // a .tar.gz / .tar url or pkg: name, unpacked at root+prefix
await pkg.writeFiles({ '/etc/x': Uint8Array|ArrayBuffer|string }, mode?, root?)
pkg.helperPid                                          // the helper's pid: killall / stopall must leave it alone
pkg.pkgs()                                             // [{name, url, tars, lazyTars}] added so far (vm-snapshot's `pkgs`)
```

- walios's run message blobs carry `#!busybox applet\n` markers; in Penguin `/bin` has busybox's links, so leave those out (pg-core does).
- Guest requests `{"t":"call","id","op",...}`: `mount` is served by the device (into `sidRoot` of the channel's sid); every other op is posted
  as `{t:'hostcall', id, frame, sid}` and answered by `hostcall-reply` `{id, reply}`; the reply goes back in the request's encoding (plain JSON or
  `\x02base64\x03`). `pkg` (from `apk add`) is the page's: walios-backend.js's `hostChannel` answers it with `add-pkg` and `mount-tar`.
- A program's companion tars (python's stdlib, perl's library, clang's sysroot) go to `/` of the base namespace, once: under a conversation's
  overlay they are seen through the lower layer. A name the conversation looked up before they arrived may stay missing (overlay caches it).

## Not here
- `node`: walios runs it as JavaScript on the page's V8 (`node-proc-worker.js`), not as a wasm program; Penguin has no such process yet.
- A wasm program that never passes through this device (built with cc in the guest) runs, but without the converter's block information.
