# The XFCE desktop with every program asyncified (pg-asyncify-xfce, 2026-12-20)

Question: how much slower does Penguin's XFCE demo (x11-live.mjs) feel when every program it starts is built with Asyncify, as pausing idle
programs would need? Penguin's runtime is unchanged, so this shows only the cost, not any memory gained.

## Answer

The desktop works the same: menu, terminal, typing, `ls`, Python. It takes longer to appear, and CPU-heavy work is slower; small things
(the menu, `ls`) are too short to show any difference.

Mac mini, headless, a new browser profile for every visit (everything cold), normal and asyncified taking turns, 3 visits each. The best of 3, in ms:

| | Chromium normal | Chromium async | Firefox normal | Firefox async | WebKit normal | WebKit async |
|---|---:|---:|---:|---:|---:|---:|
| first desktop frame (from opening the page) | 3631 | 4012 | 4979 | 6191 | 10932 | 12948 |
| menu (click on Applications to the menu on screen) | 99 | 110 | 174 | 109 | 104 | 85 |
| xfce4-terminal started to its shell's prompt | 580 | 580 | 1000 | 940 | 520 | 530 |
| `ls -l /usr/bin` typed in the terminal | 10 | 10 | 10 | 10 | 10 | 10 |
| `python3 bench.py 3` typed in the terminal, whole run | 1590 | 2240 | 1810 | 2650 | 1450 | 2070 |
| bench.py's own sum of its 7 workloads | 354.6 | 490.3 | 396.5 | 570.8 | 300.5 | 451.5 |

All 18 visits: `asyncify-xfce.txt` (one line each). The spread between visits of one way is up to 670 ms for the first frame, 95 ms for the menu, 160 ms for the
terminal. The menu's differences are inside that spread.

- The terminal row compares nothing: xfce4-terminal and busybox (its shell) are the same files in both sets (see below).
- `ls` is 10 or 20 ms in every visit: /proc/uptime moves in steps of 10 ms, and the command is shorter than that.
- bench.py ran once per visit, in a new page: Python's first, cold run. The known 190 ms (normal) and 356 ms (everything instrumented) are warm
  bests from earlier work, so they are lower than these.

Pictures (Chromium, after `ls` and bench.py): `asyncify-xfce-chromium-normal.png`, `asyncify-xfce-chromium-async.png`; with the menu open:
`asyncify-xfce-chromium-normal-menu.png`, `asyncify-xfce-chromium-async-menu.png`. They look the same apart from bench.py's numbers.

## Sizes

42 wasm files are in the demo's image (programs; there are no separate shared libraries: every program is linked statically).

| | normal | asyncified |
|---|---:|---:|
| the 42 files, as wasm | 436.8 MB (436,822,419 bytes) | 746.5 MB (746,459,091 bytes) |
| as served to the browser (after Penguin's conversion for the shared memory) | 550 MB | 1050 MB |

Each GTK program grows from about 15 MB to about 27 MB (xfce4-panel 22.4 to 38.2 MB, its plugin wrapper 17.7 to 30.9 MB). Converting took about
21 s per GTK program on the Mac (binaryen 132, two at a time), about 8 minutes for all.

## What was converted, and what was not

`wasm-opt --asyncify -O2`, no `asyncify-imports` list: every import may unwind, the worst case. Binaryen 132, the version the farm uses.

- **Kept as they are, 2 files:** xfce4-terminal (vte is linked into it) and busybox (the shell, and every small command). Both are already
  asyncified for fork (only the paths to `SYS_fork`). The farm does not keep the originals, and Asyncify cannot be run twice over one module.
  So the terminal and the shell are only partly instrumented in both sets.
- **Xvfb under Asyncify: fixed (pg-xvfb-asyncify, 2026-12-21).** The cause was not Penguin's real fork. Xvfb, like every program outside
  `build/workarounds/asyncify-fork.txt`, is built with fork() as walios's macro: the child's branch runs inside the parent until it execs.
  `wali-adapter.js` took the Asyncify exports alone to mean the real fork, so after `Popen` the parent Xvfb (as well as the child) ran the
  child's branch (setgid, setuid, dup2, exec of sh): nobody wrote the keymap, and xkbcomp read 0 bytes (the normal Xvfb writes 314).
  Now a program asyncified after its build carries a `wali.fork` section saying `macro` (`asyncify-xfce.mjs` appends it to every file it
  converts; `to-block.js` keeps the section, one line), and the adapter keeps the macro's fork for it. The rename of Xvfb's export is gone.
  Checked in Chromium: Xvfb with fork-only Asyncify and with full Asyncify, both marked: `xsetroot=0`; the same file unmarked: `xsetroot=2`
  and xkbcomp's syntax error. Full check with the change: 18 / 15 / 13 / 16 ok, 0 FAIL in Chromium and in Firefox. Not run: WebKit, the
  XFCE demo with a newly converted set (the set on the Mac still has the renamed Xvfb).
- Every other program was converted: the XFCE programs (xfwm4, xfce4-panel and its wrapper, xfdesktop, thunar, xfsettingsd, xfconfd, the settings
  dialogs, exo), the dbus programs, xkbcomp, xsetroot, xdo, and python3.

## How to run it

On the Mac (which has binaryen 132 in `~/penguin/asyncify-xfce/binaryen`; nothing else was installed there), in a synced penguin folder:

```
WALIOS=~/penguin/walios-layout node asyncify-xfce.mjs build ~/penguin/asyncify-xfce/out ~/penguin/asyncify-xfce/binaryen/bin/wasm-opt
```

The set stays in `~/penguin/asyncify-xfce/out` (713 MB, hard links for one content). It is not on Dropbox, not on the box and not in git. Then, from the PC:

- `sh t-asyncify-xfce.sh [rounds] [browsers]`: the table's runs (18 queue runs, about 10 minutes); lines into `notes/asyncify-xfce.txt`.
- `BROWSER=chromium SHOT=1 node -r ./pw-159.cjs t-asyncify-xfce.mjs normal|async`: one visit.
- The demo itself: `PY=1 ASYNC=<dir> node x11-live.mjs` serves the asyncified set (and Python); without `ASYNC` it serves the normal one.
  `x11-live.mjs` got these two options in an `[other]` commit (4 lines).

`t-asyncify-xfce.mjs` puts Python into the image (`PY=1`) and starts the terminal with `ENV=/root/ax.rc`: the shell stamps the time when it reads it,
just before its first prompt, and gets `t` (times a command into `/tmp/ax.<name>`) and `pyb` (bench.py, its output kept). The menu's time is
measured by the page: from the click until more than 3,000 samples of the picture under the panel changed. The other times come from Linux's own clock.
GZ=0 for both ways: gzipping 1 GB of programs at every server start would use up the run's time, and on 127.0.0.1 it gains nothing.

## Not done

- Memory: nothing measured, nothing gained. The runtime does not pause programs yet.
- Warm visits (programs from the browser's cache) were not measured; every visit here compiles every program.
