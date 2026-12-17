# Files outside Linux's memory

## Short answer
@@SHORT@@

## What there is
Four kinds of storage. Each is a virtio device in its own worker, so the page never waits for a file.

| kind | file | in Linux | for |
|---|---|---|---|
| `opfs` | `fs-opfs.js` | `mount -t virtiofs home /root` | a folder of the browser's storage; the page and Linux see the same files under the same names |
| `disk` | `fs-disk.js` | `mount -t ext4 /dev/vda /disk` | an ext4 disk inside one browser file; fast, everything Linux has, but the page sees no single files |
| `packages` | `fs-packages.js` | `mount -t virtiofs packages /packages` | walios packages (tar.gz), downloaded when first looked into, read-only; a writable layer comes from overlay |
| `remote` | `fs-remote.js` | `mount -t virtiofs far /far` | anything behind a small interface: Dropbox, the PC folder bridge |

    import { storage } from './fs-page.js';
    const home = await storage({ kind: 'opfs', tag: 'home', folder: 'home' });
    bootMachine({ plugins: [..., home.device] });      // then in Linux: mount -t virtiofs home /root

`fs-fuse.js` is the file server for virtiofs (FUSE 7.x). The one in the host package answers one request at a time and has no links,
special files, extended attributes, rename flags or write-back. `fs-worker.js` and `fs-page.js` start a device in its worker.

### Browser storage (`opfs`)
- Files keep their real names and places. What browser storage cannot hold (mode, owner, times, inode numbers, symbolic and hard links, fifos,
  extended attributes) is in a journal next to them, `<folder>/.penguin/`. Linux does not show that folder.
- Names change in memory and in the journal at once; the browser follows in the background. A move or delete is written down before it starts, and the
  next start finishes what was cut off.
- A small file (up to 256 KB) goes first into one log file, and gets its own browser file in the background, because opening a file for writing
  takes Chromium about 25 ms. `fsync` and `sync` make log and journal durable.
- Linux's own cache does the rest: write-back, attributes and names with each listing, no request for open and close.
- Changes by the page are noticed: Chromium reports them, Firefox and WebKit are looked at again after 2 s. A changed file becomes a new file for Linux, so old contents are never shown.

### The interface for other storage (`remote`)
The module given as `module` exports `default async (options) => store`. The store has, with paths like `docs/a.txt` and `''` for the top:

    list(dir)  stat(path)  read(path, from, length)  write(path, blob)  mkdir(path)  remove(path)  rename(from, to)  watch(changed)  space()

Only `list`, `stat` and `read` are needed; without `write` it is read-only. The exact contract is at the top of `fs-remote.js`, and `t-fs-store.js` is an example over HTTP.
A file is stored whole, when it is closed or synced, and `close()` reports a failure. There is a time limit per answer and a number of new tries.

## Tests
    sh fs-test.sh <browser> [boots]     # opfs: 23 checks, 27 after a reload (t-fs.py)
    sh fs-test-pkg.sh <browser>         # packages with a writable layer on the ext4 disk, two boots
    sh fs-test-remote.sh <browser>      # the interface, with a fake store that is slow, hangs, refuses, breaks: 20 checks
    sh fs-pjd.sh <browser> [boots] [folders]   # pjdfstest
    node t-fs-model.mjs [rounds] [seed] # opfs without a browser: random operations, the tab "dies", what was synced must be there. MOVES=1: a browser that moves folders itself
    sh fs-bench.sh <browser>; sh fs-bench-walios.sh; sh fs-start.sh <browser> <memory|packages>

@@RESULTS@@

## Limits
Browser storage
- Many small files are slow in the browser itself: about 30 ms each in Chromium until a file is on its own (Linux does not wait for that). Use the ext4 disk for source trees and packages.
- One Linux per folder: a second tab gets an error when it mounts the same one.
- The page cannot write a file while Linux has it open or did 0.2 s ago (Chromium refuses; try again).
- Links, fifos and modes are not visible to the page. A hard-linked file is in browser storage under one of its names only.
- Reading does not update the access time.
- Chromium cannot move a folder: every file in it is moved one by one, in the background.
- A name that is not valid UTF-8 is not possible. `\` is stored as another character (U+F05C), as walios does.
- When the tab dies without `sync`, up to 50 ms of changes of names and up to about 30 s of written data that Linux still held are lost, as on a computer that loses power.
ext4 disk
- The file in browser storage grows with use and never shrinks; freed space is used again. The size (16 GB by default, thin) is fixed when it is made.
Remote
- No links, and modes and owners last only for the session. Files are collected in memory while written.
- A failed read is always EIO for the program, whatever the reason: Linux reads through its page cache. Listing, opening by name, writing and closing give the real error.
- A deleted file that is still open cannot be read further.
All
- Devices are fixed at boot. One `packages` device takes new packages later (`call('add', name, url)`), one `opfs` device can be all of browser storage.
- This kernel is built without inotify, so programs that watch files cannot.
- Each request passes through the page's main thread on its way to the worker and back. A page that is busy delays files.
