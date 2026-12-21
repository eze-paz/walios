# Idle memory in the browser (2026-12-21)

Question: what does a resting Penguin tab cost, and how much of it can go?

Measured with `t-tabmem.mjs` (sums the memory of the browser's processes a run
started; on the Mac the footprint the system counts, plus what is in RAM), 2.5 s
after the label appears, headless Chromium on the Mac mini, one run each —
single runs, so small differences are not certain.

## Where idle memory sits (Penguin as of penguin@cb8ae9f)

- ~50 workers running Linux's own kernel threads (each a JS worker with a
  kernel instance). Not touched here: fewer needs a different kernel or a
  redesign of how kernel threads map to workers.
- the kernel memory: 128 MB reserved, size fixed by the packaged kernel's
  devicetree (`memory.minimum`), not settable at boot.
- the shared pool: grown to 300 MB in 64 MB steps, of which only the touched
  pages (584 = 37 MB at rest) cost real memory; reserved pages cost nothing.
- kept idle fast-start workers: the page booted 8 spare workers and the fleet
  kept up to 12 idle ones, for ever. `POOL=1` measured 634→604 MB own
  (934→901 RAM), so the kept workers cost about 30 MB.

## Changed on this branch

- Engine default warm stock 8→2 workers (fleet stock and platform pool;
  `WORKER_POOL`/`POOL` still override).
- A fast-start worker idle beyond the stock for 10 s (`FLEET_REAP`, 0 = off)
  ends itself the way retire() does: spare block dropped, fleet told, worker
  closed. The first version only marked the worker gone in the fleet's table
  and closed nothing — `reap_self` fixes that; workers added during a burst arm
  the reaper when they become idle in retire(), not only at boot.

## Numbers

| | baseline penguin | idle-mem |
|---|---:|---:|
| boot-idle, own / RAM, MB | 634 / 934 | 612 / 905 |
| workers constructed at boot-idle | 66 | 61 |
| after a Python bench + 30 shells, own / RAM, MB | — | 723 / 658 |
| 12 s later, reaper done, own / RAM, MB | — | 720 / 544 |

Boot to first output stayed ~0.25-0.4 s. After the burst the footprint stays
up while RAM drops: the Mac was busy with two other runs, so pages likely went
to compression; read the reaped numbers as rough.

## Checked

- `t-fork.sh` on the branch, headless Chromium on the Mac: 18 of 18 ok.
- Not run: the full check (mods, stop, t-start), Firefox and WebKit.
