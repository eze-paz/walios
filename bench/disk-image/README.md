# Disk image spike (option F)

A mount (the run message's `disk`, e.g. `/data`) whose files live in the kernel's own RAM
filesystem and are saved into one OPFS file through a sync access handle the kernel worker
holds itself. There is no bridge round trip per file operation.

- `kdi-core.js`: the image code.
  - The format is a header plus records (DIR, FILE, META, SYM, DEL, MOVE), each with a CRC32.
  - A sync scans the mount and appends what changed: new, changed, renamed and removed entries.
  - A load replays the records and drops a torn tail.
  - Compaction rewrites the tree into the other file (`a.img`/`b.img`); the valid file with
    the higher generation wins.
- `mk-kdi.py <kernel dir> <out dir>`: patches a kernel with the image code and its hooks:
  - `f.dv` data versions on write and truncate;
  - a sync at the end of each run, every 2 s during a run, and on fsync, sync and syncfs;
  - the `/proc/walios-disk` numbers.
- `dsk-test.mjs <kernel dir> [c,x,t,p,l,b] [trials]`: correctness, crash, second kernel,
  compaction, load time and speed. It needs a rig whose `run` passes `extra.disk` into the
  run message.

Results (2026-12-04, local PC, headless, both engines for c/x/t):

| check | result |
|---|---|
| tree, modes, sizes, mtimes, contents, symlinks, git repo after a new kernel; 2 rounds | pass |
| kernel killed mid-write | image loads; every saved file correct, no gaps; at most the last file is empty |
| second kernel while the first holds the image | gets a RAM-only `/data` (does not corrupt the image) |
| compaction (6 × 3 MB rewrites) | 34.6 ms; the compacted image reloads correctly |
| load, 35 MB / 5760 entries | 270 ms (read 75, replay 178) |
| sync after one small write in that tree | about 12 ms (scan 8, encode 3, write 1) |

| workload (ms, median of 3) | `/data` | `/root` (OPFS bridge) | `/tmp` (RAM) |
|---|---|---|---|
| write 200 small files | 93 | 1119 | 92 |
| cat 200 files | 59 | 693 | 50 |
| grep -r 200 files | 88 | 670 | 72 |
| rm -rf 200 files | 55 | 464 | 36 |
| git init+add+commit 100 | 392 | 3261 | 300 |
| git status ×5 | 222 | 489 | 230 |
| write 1 MB ×20 | 916 | 1386 | 918 |
| **total** | **1825 (1.07× /tmp)** | **8082 (4.76×)** | **1698** |

Not done:
- Lazy loading: the whole image is read and held in RAM.
- Hard links are saved as separate copies.
- A second tab gets a RAM-only mount; a real design must refuse or route writes to the owning tab.
- Copy-out to plain OPFS files, so the app and Dropbox can see them.
- Integration with sandpie (the host sending `disk`).
