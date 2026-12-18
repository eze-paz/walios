# Penguin: rules for every session working here

Penguin runs walios's unmodified wasm programs on the real Linux kernel compiled to wasm. Goal: replace walios's JavaScript
kernel with it. `README.md` has what is known; read it first.

## Setup in a worktree
`node setup-worktree.mjs` once. After changing any file that goes into `host/`: `node patch-host.mjs`.
The shared 4 GB memory is the only design (decided 2026-12-17): `queue.mjs` sets `BLOCKS=4095` for every run. Separate memories per program are gone; do not bring them back.

## Tests
- `run-node.mjs` and `run-chrome.mjs` run on the **Mac mini** (M6, 12 cores), not on this PC: they copy what changed and print the output here
  (`remote.mjs`). Start other test scripts with `import './queue.mjs'` as their first import and they do the same. Servers a test needs must be
  started inside that script, since 127.0.0.1 is the Mac's. `PULL=file` brings a written file back. `-r ./pw-159.cjs` works for all three browsers.
  WebKit runs on this PC by itself while nobody is logged in on the Mac's screen. `HERE=1` forces this PC; use it only for that PC's own numbers.
  Do not log in to the Mac yourself or change anything on it: other things run there. Its files for us are in `~/penguin`.
- They wait in a queue shared by all sessions (`queue.mjs`). Never go around it. The wait can be
  minutes: run them in the background or with a long tool timeout, and do not wrap them in `timeout`. Their own limit (`TMO`, or the third
  argument of run-node) is for the run itself: at most 110 s.
- Measurements: `TIMING=1` (runs alone). Compare versions taking turns, in one page if possible, and keep each one's best.
- Full check before you finish, with `BLOCKS=4095`, Chromium (`-r ./pw-159.cjs`), then Firefox and WebKit (`BROWSER=`):
  `t-fork.sh` 18 ok; `python3 mods.py` 15 ok with `PKGS=walios-extras,walios-numpy ONLY='site-packages/(numpy|_shims|[^/]*$)'`;
  `sh stop.sh` 12 ok; `"$(cat t-start.sh)"` 16 ok.
- A run that hangs for 60 s, or takes longer than 240 s, is ended by `queue.mjs`. Do not weaken that: one stuck run blocks everybody.
- Temporary files: in your own scratchpad or worktree, never with short names in `%TEMP%`, which all sessions share.
- Report what you ran. A check you did not run is "not run", never "passes".

## Rules
- Browsers headless only. Never open a window, take focus or touch the owner's running apps. No heavy builds on this PC, no WSL.
  This PC has 15 GB of memory: stop what you start, and only that.
- Local only: add no remote, push nothing, publish nothing.
- walios (`../walios-layout`) is read-only here, and nothing from Penguin goes into walios or sandpie (the kernel is GPL-2.0).
- Several sessions run at once, each in its own worktree, and each owns files. Edit only the files your brief gives you. If you need a change
  in somebody else's file, keep it to a few lines, in a commit of its own whose message starts with `[other]` and says why.
- Put your results in `notes/<your name>.md`, not in `README.md` (that would conflict).
- Commit to your own branch; do not merge into `main` and do not switch the main folder's branch. Never use `git stash` (worktrees share it).
- Report in plain words, answer first, absolute numbers only (no percentages or ratios).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
