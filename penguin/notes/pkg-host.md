# Packages and host calls: the interface for the kernel worker (pg-pkg, 2026-12-18)

Owner: pg-pkg. Files: `pkg-fs.js` (the device), `pkg-worker.js` (its worker), `pkg-host.js` (what the kernel worker calls),
`wali-adapter.js` (exec of stubs, scripts and x86 programs).

## How it works
Linux reads a program's bytes from its own file system at exec, so a package has to be a file there. One virtio-fs device
(tag `walios`, FUSE, its own worker) is mounted at `/.walios`:

| path | what |
|---|---|
| `/.walios/run/<name>` | the program the manifest names `<name>`. The first lookup fetches it (`pkg:` names through `packages.index` and `mirrors`, other urls as they are; `?v=` urls kept in Cache Storage), converts it for the shared memory, and mounts its `lazyTars` before it answers. |
| `/.walios/hostcall` | `/dev/hostcall` is a link to it. Every open is its own channel: write one request line, read the reply line. |
| `/.walios/ctl`, `/.walios/tar/<n>` | the helper's channel and the tars it unpacks (internal). |

- `/bin/<name>` is the 16-byte stub `#!wali-manifest\n`, as on walios (programs that `stat` `/bin/xkbcomp` find it; `apk` and walios's
  `pkgPresent` rule "real file = more than 16 bytes" still hold).
- The adapter's `execve` (also in `posix_spawn` and the vfork child) looks at the file first: a stub becomes `/.walios/run/<basename>` with argv
  unchanged; `#!<stub>` scripts the same with the interpreter's argv; `/proc/self/exe` with an `argv[0]` whose `/bin/<argv0>` is a stub (an `apk add`ed
  package named like a busybox applet) too; an x86-64 ELF runs `blink -0 <path> <argv0> ...` with `BLINK_OVERLAYS=/opt/x86_64:/`, as walios's `x86ExecRewrite`.
- Files go into Linux through a guest helper (a busybox shell started by the init lines below): the device hands it a tar (uncompressed, wasm files
  in it already converted), it runs `tar x` and says when it is done. So `mount-tar`, `lazyTars`, `apk add` of a module, and stubs all end up as
  ordinary files of the root file system.

## What the kernel worker does (pg-core)

```js
import { startPkg } from '../pkg-host.js';            // path relative to penguin/kernel/
const pkg = await startPkg({ post: (m) => self.postMessage(m) });   // post: where {t:'hostcall'} and {t:'tar-mounted'} go
bootMachine({ plugins: [..., pkg.device] })
// in /init, after /proc, /sys, /dev are mounted and before anything runs:
pkg.initLines                                          // a string of shell lines: mounts /.walios, links /dev/hostcall, starts the helper
// every `run` message, before its process starts (the first one with the whole manifest):
await pkg.run(m)                                       // m.packages, m.manifest, m.lazyTars; makes the /bin stubs; resolves when they exist
// messages from the page:
'add-pkg'       -> await pkg.addPkg(m)                 // {name, url, tars, lazyTars}: manifest entry + /bin/<name> stub
'mount-tar'     -> pkg.mountTar(m)                     // {url, prefix}; posts {t:'tar-mounted', url, ok, err} itself
'hostcall-reply'-> pkg.hostcallReply(m)                // {id, reply}
// for the run message's own files, if you want them (the same helper):
await pkg.loadTar(url, prefix)                         // a .tar.gz (or .tar) url or pkg: name, unpacked at prefix
await pkg.writeFiles({ '/etc/x': Uint8Array|ArrayBuffer|string, ... }, mode?)
pkg.helperPid                                          // the helper's pid: killall / stopall must leave it alone
pkg.pkgs()                                             // [{name, url, tars, lazyTars}] added so far: vm-snapshot's `pkgs`
```

Guest requests `{"t":"call","id","op",...}` on `/dev/hostcall`: `mount` is served by the device itself (walios: the kernel); every other op
is posted as `{t:'hostcall', id, frame}` and answered by `hostcall-reply` `{id, reply}`; the reply line goes back in the request's encoding (plain
JSON, or `\x02base64\x03`). `pkg` (from `apk add`) is the page's: walios-backend.js's `hostChannel` answers it with `add-pkg` and `mount-tar`
messages, which come back here.

## Also wanted from pg-core
- The host's exec: a wasm program that is not converted (`walios.block` section missing) should be converted there (`toBlock`) rather than
  refused or given its own memory: programs a user builds with clang or downloads never pass through this device.
