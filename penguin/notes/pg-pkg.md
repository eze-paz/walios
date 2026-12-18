# pg-pkg: packages and host calls, the walios way (2026-12-18)

Branch `pg-pkg`. The interface for the kernel worker: `notes/pkg-host.md`. All runs on the Mac mini through the queue, headless.

## What works
walios's own `kernel/walios-backend.js` builds the run message (manifest, package index, lazy tars, blobs, env) and answers `apk add` with its
`hostChannel`; Penguin plays the kernel's part with one virtio-fs device at `/.walios` (programs fetched and converted on first exec), `/bin`
stubs `#!wali-manifest`, a guest helper that unpacks tars, and `/dev/hostcall`. Linux execs the stubs through the adapter.

Feature checks, `node t-pkg-walios.mjs` (two runs per browser), 14 of 15 in Chromium, Firefox and WebKit:
stubs in /bin; `git --version` (2.56.1, its tar of 81 MB unpacked in 64 ms); python3; `apk add` of programs (tree, jq), a Python module (py3-six),
a Perl module (perl-json), a package of programs (poppler-utils: `pdfinfo`); Python's import miss (`import numpy` mounts the numpy bundle through
the `mount` host call); lua; `apk add xorg-server` leaves `/bin/xkbcomp` and `/bin/Xvfb`; a plain host call on `/dev/hostcall`; a static x86-64 ELF
through blink; `cc` (clang.wasm, 75 MB) compiles and the program runs. Not working: `node` (below).
Packages ready (stubs, blobs, env) 330 to 500 ms after the page starts.

## Breadth: walios's farm e2e in Penguin
`node t-pkg-farm.mjs` (EVERY=5): every 5th package of the ones walios's last farm e2e ran (release `e2e-futex-ship-98`, 2026-12-14, Chromium:
1,283 of 1,364 there, libraries included). Libraries are not run (no libtest builds here). Same cases and judge as `tests/farm/run.mjs`, but each
package is installed with `apk add`, and 14 packages share one boot. walios's apk installs Alpine's x86-64 build for 8 of the sample (its
`X86_FIRST`, whose wasm builds fail walios's own e2e); that needs the internet, which these test pages do not have: left out of both numbers.

| on the same 232 packages | pass |
|---|---|
| Penguin, Chromium (code 6df15cc) | 229 |
| Penguin, Firefox (code be9f9da) | 229 |
| Penguin, WebKit (code be9f9da) | 229 |
| walios, its farm e2e (Chromium) | 224 |

Penguin's three not passing: `lua-resty-lrucache` and `perl-convert-tnef` (fail in walios too: LuaJIT's ffi, a missing Perl module), `libnl3`
("differs": Penguin prints the version; the reference line is the node host's "Unable to connect netlink socket", which walios matched).
Six walios "differs"/"fail" pass here (libidn, mini_httpd, mt-st, musl-locales, yash, postfix-policyd-spf-perl).
Firefox and WebKit ran before the last fix (6df15cc); in Chromium that fix turned `e2fsprogs` from "differs" to pass (two reruns, then the whole sample).

## Fixed on the way
- The helper's answers were written over the commands queued behind the one it ran (one fd, one offset): `apk add` of a module with many
  dependencies hung. Answers now go to `/.walios/ack`. Before the fix the Chromium sample was 210 of 232.
- `#!/usr/bin/perl` scripts (autoconf) with perl only as `/bin/perl`'s stub: the interpreter is now looked for by its name, as walios does.
- A host call's reply waits for the `add-pkg` messages before it (walios's hostChannel answers right after posting them).
- `[other]` fewer-locals.js: no argument spread of every function body (clang.wasm overflowed a browser worker's stack).
- `[other]` walios `kernel/bin/cc`: on Linux clang finds itself on PATH and names its path in the plan line (`"/bin/clang-22" "clang-22" "-cc1"`).
- The test hook loads walios's files from this checkout (`bin/t/walios`); the Mac's shared walios copy is older.

## Full check (CLAUDE.md), BLOCKS=4095, on the final code
Chromium, Firefox, WebKit: t-fork 18 ok, mods 15 ok, stop 12 ok, t-start 16 ok each.

## Not done
- `node`: walios runs node's JavaScript on the page's V8 (`node-proc-worker.js` over walios's syscalls); Penguin has no such process. Needs a host
  change (a JS process type in host/dist/worker.js), not packages.
- Not wired into pg-core's kernel worker (pg-core will plug `pkg-host.js` in; `sidRoot`, `addPkg/mountTar(m, root)` are ready for its conversations).
- Exec-time conversion of a wasm program that never passes through `/.walios` (built in the guest): it runs, without the block information.
- Speed against walios not measured. First use of a program fetches and converts it (clang.wasm: 26 s of toBlock on this PC; Cache Storage keeps the
  result for the next page of the same browser profile).
- The x86 fallback of `apk add` (Alpine's builds) needs network in the page (the net session's part); not tried.
- The full farm (1,201 non-library packages) not run, a sample of 232. Libraries not run.
- Kernel build needs (unchanged, notes/packages.md): inotify, System V semaphores and messages. No farm case in the sample failed on them
  (the farm's `--version`/import checks rarely reach them); XFCE and dbus do.
