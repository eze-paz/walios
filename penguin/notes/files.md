# Files outside Linux's memory

## Short answer
Files outside memory work, with Linux's own caching, and behave like files on real Linux: pjdfstest passes 8,750 of 8,798 checks on browser storage.
20 fail, all calls with a NULL name (address 0 is ordinary memory in wasm); real ext4 fails 20 as well, files in memory 21. 28 are marked unclear by the test itself.

- **For Linux's own files use the ext4 disk** (`disk`): one browser file that holds a disk. It writes 5,000 small files in 52 ms (memory: 43 ms, walios's browser storage: 3,856 ms).
- **For files the page must see use the folder** (`opfs`): 1,359 ms for the same, the rest of the browser's work follows in the background.
- **Packages need not be in memory**: Linux starts with 73 MB in use instead of 354 MB, and numpy imports equally fast.
- **WebKit works too, with real browser storage.** Two faults showed up there and are fixed: it takes `a` and `A` for one file, and paths over about 840 characters were lost. Open: long shell scripts crash the page now and then, also with files only in memory.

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
    sh fs-test.sh <browser> [boots]     # opfs: 25 checks, 29 after a reload (t-fs.py)
    sh fs-test-pkg.sh <browser>         # packages with a writable layer on the ext4 disk, two boots
    sh fs-test-remote.sh <browser>      # the interface, with a fake store that is slow, hangs, refuses, breaks: 20 checks
    sh fs-pjd.sh <browser> [boots] [folders]   # pjdfstest
    node t-fs-model.mjs [rounds] [seed] # opfs without a browser: random operations, the tab "dies", what was synced must be there. MOVES=1: a browser that moves folders itself, FOLD=1: one that ignores case
    BROWSER=<browser> node -r ./pw-159.cjs t-fs-caps.mjs   # what the browser's storage can do: names, case, length of paths
    sh fs-bench.sh <browser>; sh fs-bench-walios.sh; sh fs-start.sh <browser> <memory|packages>

## Results (17 December 2026)
Mac mini (M6), Chromium 159, Firefox and WebKit 27.2, shared 4 GB memory, a browser profile on disk (a private window keeps its storage in memory and is faster). `TIMING=1`, one run each, the best of 2 or 3 where a line repeats.

Speed in Chromium (`fs-bench.sh`, `fs-bench-walios.sh`), ms unless noted:

| | memory | ext4 disk | folder (`opfs`) | walios memory | walios `/root` |
|---|---|---|---|---|---|
| open + read + close, again and again | 3.4 us | 2.7 us | 3.1 us | 3.4 us | 11.1 us |
| write 100 MB and fsync | 4 | 34 | 368 | 13 | 19 |
| read 100 MB | 3 | 3 | 9 | 4 | 14 |
| read 100 MB, nothing cached | 3 | 7 | 37 | 2 | 14 |
| write 5,000 small files | 43 | 52 | 1,359 | 25 | 3,856 |
| `sync` after that | 0 | 58 | 9 | 0 | 0 |
| list 5,000 names | 4 | 5 | 94 | 2 | 92 |
| the same with attributes | 17 | 17 | 18 | 11 | 16 |
| read 5,000 small files | 18 | 16 | 18 | 16 | 1,277 |
| read them, nothing cached | 18 | 221 | 1,249 | 14 | 1,406 |
| rename their folder, twice | 0 | 0 | 2 | 2 | 2,571 |
| after a page reload: list 5,000 names | - | 8 | 87 | not run | not run |
| after a page reload: read 5,000 small files | - | 222 | 780 | not run | not run |
| after a page reload: read 100 MB | - | 18 | 20 | not run | not run |

walios has no way to empty its cache, so its two "nothing cached" lines are ordinary second reads. Its `fsync` may promise less.
Firefox, folder: write 100 MB 328, read it 10, write 5,000 small files 2,433, read them 45, nothing cached 5,793 (probably because the browser was still writing them), after a reload 694.
Firefox, disk: 79, 3, 101, 25, 413, after a reload 402.

The same in WebKit, ms unless noted, one run:

| | memory | ext4 disk | folder (`opfs`) |
|---|---|---|---|
| open + read + close, again and again | 2.6 us | 2.0 us | 2.5 us |
| write 100 MB and fsync | 3 | 36 | 306 |
| read 100 MB | 2 | 2 | 9 |
| read 100 MB, nothing cached | 2 | 8 | 46 |
| write 5,000 small files | 35 | 51 | 1,657 |
| `sync` after that | 1 | 64 | 2 |
| list 5,000 names | 3 | 3 | 47 |
| the same with attributes | 11 | 11 | 824 |
| read 5,000 small files | 12 | 12 | 17 |
| read them, nothing cached | 12 | 296 | 2,291 |
| rename their folder, twice | 0 | 0 | 5 |
| after a page reload: list 5,000 names | - | 23 | 76 |
| after a page reload: read 5,000 small files | - | 318 | 1,922 |
| the same again | - | 14 | 1,591 |
| after a page reload: read 100 MB | - | 9 | 36 |

WebKit does not tell when the page changes a file, so a file not looked at for 2 s is looked at again, one by one: hence the 824 and 1,591 ms. A folder that only Linux writes does not need that (`recheck: Infinity`; not measured).

Python and numpy, in the initramfs as until now or as packages on demand (`fs-start.sh`, Chromium):

| | all in memory | packages on demand |
|---|---|---|
| memory Linux uses when it is up | 354 MB | 73 MB |
| after `import numpy` | 354 MB | 107 MB, of which Linux can drop 30 |
| `import numpy`, first time after a start | 245 ms | 105 ms |
| again | 235 ms | 71 ms |
| again, both without Python's compiled files | 416 ms | 418 ms |
| page open to numpy imported, later starts | 621 ms | 464 ms |

The in-memory image leaves out the compiled `.pyc` files to be smaller; that is the only reason why packages are faster above. In Chromium the very first start, with
download (from the same machine) and unpacking of three packages, took 2.7 s from opening the page to numpy imported. walios: `import numpy` 38 ms.
WebKit, in memory / packages: 351 / 70 MB when up, 353 / 105 MB after numpy, first import 330 / 160 ms, again 210 / 68 ms, without compiled files 348 / 352 ms, page open to numpy 721 / 589 ms; the very first start of packages 2.0 s.

Checks:

| | Chromium 159 | Firefox | WebKit 27.2 |
|---|---|---|---|
| browser storage, first start / after each of two reloads | 25 of 25 / 29 of 29 | 25 of 25 / 29 of 29 | 25 of 25 / 29 of 29 |
| packages with a writable ext4 layer, two starts | all | all | all |
| other storage, slow and failing | 20 of 20 | 20 of 20 | 20 of 20 |
| pjdfstest on browser storage | 8,750 of 8,798 | 8,750 of 8,798 | 8,691 of 8,798 (below) |
| pjdfstest on memory / ext4 disk | 8,749 of 8,798 / 8,779 of 8,827 | not run | never to the end: the page crashed / not run |
| full check of `CLAUDE.md` | passes | passes | passes, except `recursion` in `t-fork.sh` (17 of 18), known on `main` |

pjdfstest in WebKit: 79 fail. 20 are the NULL names, as everywhere. 58 are paths of nearly 4,096 characters, which are refused now. Before that only 8 failed, but Linux said
"written" and the file was gone after a reload. One (`chown/00.t` 903) failed in one run and not in three others; the reason is not known, a program that died as below would look like that.
The page crashed in 3 of the last 4 runs of it on browser storage and in 3 of 3 with files only in memory, so the storage is not the reason.

Without shared memory (no `BLOCKS`): browser storage in all three, packages in Chromium and WebKit, other storage in Chromium: all pass. The rest is not run.
`t-fs-model.mjs` (random operations, the tab dies, the folder is opened again): more than 30 runs with 2,000 to 6,000 operations each since the last fix of a fault, 0 failures.
For pjdfstest, `mknod` in my local `host/` had a fix that is not in this branch: it is on penguin-packages' branch (eabd928). Without it about 2,800 checks fail for that reason alone.
In this test the shell's `expect` is replaced by a version with fewer processes.

## Found on the way, not mine
- With shared memory, Python with 8 threads that start and end repeatedly hangs, with files only in memory (3 of 3 runs; without shared memory 0 of 2). Reported to penguin-memory; `hang-python-threads.md` in the shared notes.
- WebKit gives a program little stack: shell scripts with functions, loops and `$( )` inside each other end with "Segmentation fault" (in the console "Maximum call stack size exceeded"),
  most in a fresh page, before the programs are optimised, and after many of them the page crashes. `recursion` in `t-fork.sh` fails with the same small stack. Repeat: `TESTS='^chown/00' sh fs-pjd.sh webkit 1 /tmp`
  stops after 1 of 1,280 checks. It is not the number of programs: 6,000 started one after the other without a failure (`t-fs-starts.sh`). penguin-webkit works on the stack.
- On the busy PC busybox said once "can't fork: Not supported" with four shells at work.

## What could be better
- A request goes from Linux through the page's main thread to the worker and back. Letting the worker talk to Linux directly would save time on every small uncached file, for all devices. That is a change in the host package.
- In browser storage each new small file costs the browser an own file. There is no way round that while the page is to see it.

## Limits
Browser storage
- Many small files are slow in the browser itself: about 30 ms each in Chromium until a file is on its own (Linux does not wait for that). Use the ext4 disk for source trees and packages.
- One Linux per folder: a second tab gets an error when it mounts the same one.
- The page cannot write a file while Linux has it open or did 0.2 s ago (the browser refuses; try again).
- Links, fifos and modes are not visible to the page. A hard-linked file is in browser storage under one of its names only.
- Safari on a Mac: a path in the folder may have about 840 characters (measured at each mount); longer ones get "File name too long". The ext4 disk has no such limit.
- Safari takes `a` and `A`, and the two ways to write `ü`, for one name. Linux keeps them apart; the second one is stored, and seen by the page, under a name like `README~1k3f9a.md`.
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
