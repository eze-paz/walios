# What is still open (after merging the six branches, 2026-12-18)

Collected from the six sessions' notes and reports. Details are in each `notes/<name>.md`.

## Decisions and larger work
- **Giving memory back when nothing runs (owner's wish).** Not built: the waiting shell cannot be moved to a new memory (busybox has no Asyncify on
  `read`/`poll`/`wait4`; `t-unwind.mjs`). Idea, not built: two shared memories in every browser, a small one for busybox (init, the shell) and a
  large one for the rest that is made new when its last program ends. Needs: the page never holding the memory, kernel threads' workers not
  getting it, Firefox passing it through a worker (not a MessagePort). Other way: Asyncify on busybox's waiting calls in walios (slower `sort`). (memory)
- **Separate memories removed** from the test runners (`queue.mjs` always sets `BLOCKS`). `MULTI=sep` in `t-cost.sh` still runs an unconverted Python for speed comparisons only.
- **Kernel options:** inotify (21 programs need it), System V semaphores and messages. Needs a kernel build (on GitHub Actions, once `walios-penguin` exists). (packages, files)
- **Private GitHub repo `walios-penguin`:** the owner makes it empty; then add the remote and push `main`.

## Desktop (XFCE runs, see notes/desktop.md)
- dbus-daemon cannot start xfconfd on demand ("exited, reason unknown"); the test starts it by hand. Re-check after the fpcast signal fix.
- Why DAMAGE misses changes on Penguin (desktop-live.mjs refreshes the whole screen to hide it).
- The rootfs has no `/etc/passwd`; package programs go to `/usr/bin` while Xvfb calls `/bin/xkbcomp`.
- Output from the Mac stops at 2,162,675 bytes.
- The image is 543 MB; a page waits for all of it before Linux starts.

## Speed
- Shared memory is still slower than separate: bench.py on the Mac, ms: WebKit 284 (separate 157), Firefox 312 (248), Chromium 266 (208); walios 222 / 277 / 251.
  Not tried: telling a function its pointer parameters were already checked (277 of 1,876 million checks). A second form of the check (`trap: 'pick'`)
  helps WebKit (271.5) but slows Chromium (281.7); using it only in Safari needs programs converted per browser. (access)
- The first Python in a page is slow until compiled; a short warm-up by the page: not tried. (access)
- Each file request goes through the page's main thread; letting the worker talk to Linux directly would help every device (a change in the host package). (files)

## Faults not explained
- Four full-check runs did not finish once (Chromium `stop.sh`, `t-start.sh`; WebKit `t-fork.sh` twice), output lost; each passed 3 of 3 afterwards. (webkit)
- WebKit on the PC: Linux stood still three times (once "rcu_sched detected stalls"); `t-start.sh` 3,000 programs never ended there. Not seen on the Mac. (webkit, packages)
- pjdfstest `chown/00.t` check 903 failed once in WebKit, then passed 3 of 3. (files)
- WebKit: many deeply nested shell scripts ended in "Segmentation fault" and then a crashed page (pjdfstest, `TESTS='^chown/00' sh fs-pjd.sh webkit 1 /tmp`).
  Seen before fewer-locals; not rerun on the merged code. (files, webkit)

## Not run / not tested
- `t-deep.sh` with separate memories in WebKit did not finish in 100 s; `t-many.sh` with separate memories not run. (webkit)
- Programs with fork support that users install themselves don't get fewer-locals yet. (webkit)
- `memory.discard` path in the swap worker never ran (no engine has it). Swap file in WebKit not run. If the swap file cannot be read back, that program is lost. (memory)
- pjdfstest needs `mknod` from packages (eabd928), now merged: rerun it on browser storage in WebKit. (files)
- walios's own relay in WebKit and Firefox; DNS over HTTPS; relay going away. (net)

## Known limits (by design for now)
- JavaScript parts of system calls (ctypes, `dlopen`) use program addresses without the limit check. A C function calling only itself, or converting a big `.so`,
  ignores the loop check: a growing thread waits up to 20 s, then ENOMEM. A browser that ends the page instead of refusing memory (phones) can't be noticed. (memory)
- Chromium: 320 tasks at most (the page crashes at about 375 workers); one more gets EAGAIN. (webkit)
- Files: Safari paths up to about 840 characters in a folder; `a`/`A` stored apart under a changed name; one Linux per folder; inotify missing. (files)
- Network: IPv4 only, no DHCP, no raw packets, only A records, no inbound connections. (net)
- Packages: 7 of 60 fail (tar -z, flex, tmux, socat, uwsgi master, lighttpd, fd -x). Shared file mappings are copies synced at system calls; `madvise` does nothing;
  Go gets about 1 MB for the adapter. (packages)
