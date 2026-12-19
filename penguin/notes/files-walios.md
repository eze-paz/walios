# walios's files in Penguin (pg-files, 2026-12-18)

## Short answer
Linux's `/root` can be walios's own: the folder served by walios's unchanged `kernel/opfs-worker.js` over its SharedArrayBuffer protocol, and
walios's disk image (`.walios-image/a.img`, `b.img`, `migrated.json`, `legacy.json`) in the same format, because it is read and written by
walios's own code. Both are Penguin file devices (virtio-fs, `fs-fuse.js`), each in its own worker. `fs-walios.js` is what pg-core's
`kernel/wali-worker.js` calls for sandpie's messages.

Proven on the Mac mini in Chromium 159, Firefox and WebKit against walios's real `kernel/opfs-worker.js` (unchanged, copied into `bin/`):

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| `fs-walios-test.sh`: first boot, second boot (page reloaded) | 14 ok, 17 ok | 14 ok, 17 ok | 14 ok, 17 ok |
| pjdfstest on the image (`/d`), 238 test files, 8,798 checks | 8,748 passed, 22 failed | 8,748 passed, 22 failed | 8,748 passed, 22 failed |
| pjdfstest on the bridge (`/m`), 238 test files, 8,798 checks | 8,585 passed, 185 failed | 8,585 passed, 185 failed | 8,529 passed, 241 failed |
| `fs-walios-tab-test.sh`: two conversations in one Linux, boot 1, boot 2 | 9 ok, 6 ok | 9 ok, 6 ok | 9 ok, 6 ok |
| `node fs-walios-test-node.mjs` (no browser) | 32 ok | | |

pjdfstest marks 28 more checks as unclear itself, in every column. Full check of `CLAUDE.md` (`BLOCKS=4095`): `t-fork.sh` 18 ok,
`mods.py` 15 ok, `stop.sh` 12 ok, `t-start.sh` 16 ok, in each of the three browsers.

Why the rest fails:
- 20 in each, image and bridge: a NULL path gives ENOENT, not EFAULT. That is the kernel's system-call layer, not the files.
- image, 2: `rename/24`, a folder's link count after a folder moves into it (2, not 3).
- bridge, 157: hard links. OPFS has none, and walios's bridge makes a link a copy that it groups with the original (`LINK`), so a
  chmod or chown through one name does not reach the other and the link count comes from the bridge's listing (`link/00` 97,
  `rename/00` 25, `rename/23` 17, `unlink/00` 14, `link/03` 2, plus `rename/24` 2 as on the image). Hard links to fifos and devices
  (which live in this kernel only) are EPERM. walios's kernel has the same limits on its OPFS mount.
- bridge, 1: `unlink/14`, reading a file after it was deleted while open: EIO (OPFS has no file without a name).
- bridge, 7 not understood: `chown/00` 6 (a ctime that should stay the same after a chown that changes nothing or is refused) and
  `utimensat/00` 1 (an atime set by utimensat reads back as the mtime). Keeping folder times and atimes when Linux forgets a node did
  not change them (and cost one `chmod/00` check), so that change is not in.
- WebKit, 56 more on the bridge: the `*/03.t` files, paths of nearly 4,096 characters; WebKit's storage loses paths over about 840
  characters (notes/files.md). The image keeps its names inside its own file, so it has no such limit.

Speed (Mac mini, `t-fs-walios.sh`, one run each; the clock is `/proc/uptime`, steps of 10 ms, so 10 ms means "at most about 10"):

| ms | Chromium image | bridge | Firefox image | bridge | WebKit image | bridge |
|---|---:|---:|---:|---:|---:|---:|
| write 16 MB + sync | 39 | 10 | 120 | 10 | 39 | 10 |
| read 16 MB, page cache dropped | 30 | 39 | 39 | 29 | 39 | 29 |
| read 16 MB after a restart | 40 | 29 | 40 | 39 | 39 | 39 |
| 200 small files (create + write + close) | 40 | 330 | 50 | 459 | 60 | 280 |

Boot to first output with both devices: 2,292 to 2,445 ms. The bridge's small files cost one walios bridge request each for OPEN,
WRITE, CLOSE (one at a time, as in walios); it was 2,290 ms in Chromium before a create stopped asking for the folder's listing again.
Not done: see the end.

## The interface for kernel/wali-worker.js (pg-core)

    import { waliosFiles } from '../fs-walios.js';
    const wf = await waliosFiles({ post: (m) => self.postMessage(m) });
    bootMachine({ plugins: [...others, ...wf.devices] });      // before boot: devices are fixed at boot. Tags 'wbridge' and 'wimage'.

| message in | call | what goes out (through `post`) |
|---|---|---|
| `host-cfg` | `wf.hostCfg(m)` | |
| `opfs-sab` | `wf.opfsSab(m)` (`{ sab, scope }`) | |
| `run` | `const sh = await wf.beforeRun(m)` before the guest's script: run `sh` as root first (it mounts the image at `m.disk`, the bridge at `m.opfs`, makes `m.binds` with `mount --bind` and `m.links` with `ln -s`, each once per kernel). It throws, as walios's run does, when the image cannot be opened (and posts `disk-gone`). After the run: `await wf.afterRun()` (the image's end-of-run pass, the bridge's RELEASE) | |
| `fsop` | `wf.fsop(m)` | `{ t: 'fsop-r', id, ok, ... }` exactly as walios |
| `disk-sync` | `wf.diskSync(m)` | `{ t: 'disk-synced', id }` |
| `vm-snapshot` | `wf.vmSnapshot(m, { exec, pkgs })`: `exec(script)` runs a shell script as root in Linux and resolves to its stdout bytes; `pkgs` is walios's list of add-pkg messages | `{ t: 'vm-snapshot', id, buf, files, skipped, bytes, pkgs }` or `{ tooBig, bytes }` or `{ error }`; transfer `buf.buffer` if you like |

Also from the devices, as walios sends them: `bridge-dead`, `disk-changed`, `disk-migrate-progress`, `disk-migrated`, `disk-gone`, and
`{ t: 'out', fd: 2, s }` for walios's own lines ("[host] disk image ...", "walios: refusing to delete ...", the EDQUOT note). Forward the first
ones to the page; the `out` lines belong on the current run's stderr (walios prints them there).

Nothing else needs doing for files: no `sync` in the guest (writes reach the devices at once, write-back cache is off for both), the image saves
itself every 2 s while something changed, on `fsync`/`sync`, and around host operations. `/files -> /root` is the run message's `links` (walios's).

Not mine to do: `opfsAlso` (extra bridge folders) is not supported (sandpie does not use it).

## One Linux per tab (pg-core's kernel/machine-worker.js)
The same two devices serve every conversation of the tab: each device's root has a folder per conversation (`fs-walios-multi.js`, kinds
`walios-bridges` and `walios-images`), each folder with a bridge or image of its own (that conversation's SAB and scope, its disk options).
Both are mounted once in the base namespace (`/run/pg/wf/b`, `/run/pg/wf/i`); for a run, the conversation's folder is bound into its
namespace. For pg-core's plugs (`kernel/plugs.js`), put `waliosPlug()` from `fs-walios.js` before the stubs:

| plug point | what it does |
|---|---|
| `setup` | starts the two devices (`waliosTab()`), returns them |
| `initLines` | mounts both devices at `/run/pg/wf/b` and `/run/pg/wf/i` (before any conversation's namespace exists) |
| `messages['host-cfg']` | kept per conversation, passed on (the core keeps it too) |
| `messages['opfs-sab']` | adds the conversation's folder to the bridge device |
| `beforeRun` | adds the conversation to the image device if the run has `disk`, mounts it (walios's `run` options), then runs the bind lines with `nsenter -t <holder> -m` (no `-r`: `$M=/run/pg/s/<sid>/m` and `/run/pg/wf` are both there) |
| `messages.fsop`, `['disk-sync']`, `['vm-snapshot']` | as walios answers them, to that conversation (`session.send`); the snapshot's tar runs with `nsenter -m -r`, its bytes through `ctl(..., { raw: true })` (base64 with a core that has no `raw`) |
| `afterRun` | the bridge closes the run's files (RELEASE), the image makes its end-of-run pass (pg-core 9707e42 has this point) |
| `end` | the conversation's folders go (Linux gets ESTALE there), its bridge's files are closed |

Without pg-core's machine: `waliosTab({ post(sid, msg) })` has the same calls with the conversation first: `hostCfg(sid, m)`,
`opfsSab(sid, m)`, `beforeRun(sid, m)` -> lines with `$M`, `afterRun(sid)`, `fsop(sid, m)`, `diskSync(sid, m)`, `vmSnapshot(sid, m, { exec })`, `end(sid)`.
`sh fs-walios-tab-test.sh <browser>`: two conversations (two SAB channels and scopes of walios's opfs-worker.js, two disk prefixes) in one
Linux, with the lines `waliosTab` gives, one conversation ended in between, two boots: 9 ok, 6 ok in Chromium, Firefox and WebKit.
pg-core confirmed the paths and order the plug relies on (`$M`, `session.ensure()`, base mounts before any namespace, busybox
`/usr/bin/nsenter`). Not run: the plug inside pg-core's machine (nobody has connected it there yet).

## How it works
- `fs-walios-bridge.js`: the guest's file operations become walios's bridge requests (READDIR, OPEN, READ, WRITE, TRUNC, CLOSE, UNLINK, MKDIR,
  RMDIR, RENAME, RENAMEDIR, SYMLINK, LINK, SETMODE, SETOWNER, SETMTIME, FSYNC, RELEASE), one at a time, waiting with `Atomics.wait` as walios's
  kernel does. Listings are kept 1.5 s (walios: the same). A file has one bridge id while Linux uses it; `close()` closes it (the bridge's writer lock goes).
  walios's kernel-side rules are here too: modes walios guesses (`.ssh` and `privateDirs` 0600, `*.sh` 0755), `appDir` delete protection with
  `.allow-<appDir>-delete` (in the mount, or beside it when the mount is the app's folder: the image device is asked), `opfsHidden`, `opfsWritable`
  (EROFS), EDQUOT and its note, 20 s without pickup = `bridge-dead`, inode numbers hashed from the path as walios's (git's index keeps `st_ino`).
  Fifos, sockets and devices made on the bridge live in this kernel only (the bridge cannot keep them).
- `fs-walios-image.js` over `fs-walios-dsk.js`: walios's disk-image code, 1,527 lines of `kernel/wali-worker.js` copied unchanged by
  `node fs-walios-gen.mjs` into a function that gives it walios's RAM filesystem (files, dirs, modes, owners, times). Linux sees that tree through
  the device. Records, Web Locks, shared handles, compaction, migration from plain OPFS, export (rollback), catch-up, every `fsop`: walios's code.
  `diskWritable` is enforced here as walios's `dskRO` does. Run the generator again after walios's kernel changes.
- `fs-walios.js`: starts both devices (with a MessageChannel between them) and turns sandpie's messages into calls.

## Tests
    node fs-walios-test-node.mjs        # no browser: the image (two kernels on one image) and the bridge against the real opfs-worker.js on a stand-in for OPFS
    sh fs-walios-test.sh <browser>      # Penguin + walios's opfs-worker.js, two boots in one profile (t-fs-walios.sh); the page checks OPFS, fsop, disk-sync, export
    sh fs-walios-pjd.sh <browser> [boots] [/m /d]   # pjdfstest on the bridge (/m) and the image (/d); PJD=<folder with pjdfstest.wasm> the first time; lists each failing test file's counts (###)
    node fs-walios-gen.mjs              # copies walios's disk-image code out of ../kernel/wali-worker.js again (after it changes)

What `t-fs-walios.sh` checks, first boot: hard link, fifo, privateDirs 0600, `*.sh` 0755, chmod, a script on the bridge runs, the app folder
cannot be deleted, `.allow-app-delete` beside the mount lets it, a rename keeps the mode, opfsHidden, symlink, 16 MB through each device,
a file the page puts in OPFS appears in Linux, a file the page writes by fsop appears in Linux. The page: the bridge's file in OPFS, the image's
files (`a.img`, `b.img`, `migrated.json`), fsop state/read/write. Second boot (the page reloaded, a new Linux): all of it again (modes,
symlinks, hard link with the same inode and nlink 2, 200 files in each, 16 MB), rm -rf; the page: fsop list, disk-sync, then walios's
rollback (fsop export): plain OPFS holds what the image held, the image is marked legacy.

walios's own tests: `opfs-bridge-protocol`, `opfs-bridge-writable`, `opfs-readahead`, `opfs-handle-semantics` drive `opfs-worker.js` with no
kernel; that file is unchanged, so they say nothing about Penguin and were not run here. `e2e-vfs-opfs-conformance` runs walios's VFS
adapter, not a kernel: same. The disk-image tests (`e2e-image-*`) need walios's kernel and assets; what they check is covered above
in Penguin where it can be (links after a restart, lazy reads, rollback), not crashes or torn images (not run).

## Not done
- `opfsAlso` (more bridge folders outside the scope): not supported. Bridge `LOCK`/`UNLOCK` (walios's cross-tab file locks): not
  done, Penguin's FUSE has no lock operations yet. `O_APPEND` writes go by offset, not by the bridge's `APPEND`. RENAME_EXCHANGE on the
  bridge: EINVAL. Extended attributes: not supported on either device.
- The image refuses writes outside `diskWritable` only when it saves (walios's "not saved" report), as walios does for files already open.
- `vm-snapshot` needs pg-core's `exec` (runs busybox tar in Linux): written, not run anywhere yet.
- Not run: walios's own disk-image tests (`e2e-image-crash`, `-torn`, `-lazy`, `-rollback`, `-links`) against Penguin; a walios kernel and
  a Penguin tab on the same image at the same time (the format is the same because the code is walios's, but no browser run checked a
  mix); the EDQUOT note and `bridge-dead` (written as walios's, not run); sandpie itself (pg-core's worker does not use this yet).
- The FUSE cache keeps entries, attributes and "not there" answers 1 s: a file the host writes by fsop can take up to 1 s to appear
  in a Linux that just looked for it.
