# Typing in xfce4-terminal: Penguin against walios's demo (pg-keylat, 2026-12-20)

## Answer

- **With idle CPUs, Penguin is not slower.** A key shows in Xvfb's framebuffer in 4 to 6 ms in Penguin and 5 to 14 ms in walios. On the canvas it takes about 16 ms in both, because both pages repaint every 16 ms.
- **When every CPU of Linux is busy, Penguin was slow: 61 to 72 ms per key (walios: 6 ms).** A CPU that runs a program noticed an interrupt only at the swap worker's next 10 ms tick, so every wake-up on the key's path (X server, terminal, shell) could wait up to 10 ms. Penguin has 4 CPUs; walios gives each program its own worker, so it never has to wait for a CPU.
- **Fix: the interrupt bell (`irq-bell.js`).** While programs run, a worker reads each CPU's pending-interrupt word once a millisecond. When one is set, it pokes the running programs, and they enter Linux at once. With 4 CPUs busy a key now takes 15 to 21 ms (Chromium 15.3, Firefox 20.9, WebKit 16.5 ms). With idle CPUs nothing changed.
- The owner's two demo servers on the Mac (8795 with the asyncified programs, 8796 without; both with Python) were not touched. Which one the lag was felt in, and what else was running in that Linux at the time, is not known here. The busy-CPU case is the only one where these measurements found Penguin slower.

## How it was measured

`t-keylat.mjs` with `keylat-probe.js`, on the Mac mini through the queue, headless, screen 1280x800. ENGINE=penguin is `x11-live.mjs`'s page. ENGINE=walios is walios's own `demos/desktop.html` with its JS kernel (`wali-worker.js`), served from `$WALIOS` with the packages from `bin/`.
Both start the same terminal: `xfce4-terminal --disable-server --geometry=80x24+200+150 -x sh`, no cursor blink, a fixed background colour (so the test knows when the window is up).

- **Keys** go in as the page sends them: walios-x11.js's XTEST `session.fake` (what its keydown handler calls), key down and up.
- **The framebuffer** is read by a worker in place (`fbuf-open`), as fast as it can loop. It notes the first and the last change in the terminal's area.
- **The canvas:** the page's own paints (walios-x11.js `fbPaint`) are timed by wrapping `createImageData` and `putImageData`. "On the canvas" is the end of the first paint that began after the framebuffer changed.
- **Page ↔ Xvfb:** a second X connection of the page's own (`tcp-open`, as walios-x11.js's), timing GetInputFocus round trips.
- **Load:** `LOAD=n` starts n busy loops in Linux (`while :; do :; done` in busybox sh: no system calls), as any CPU-heavy program would.
- **Single keys:** N=30 (300 ms of quiet and 100 ms between keys); `GAP=`, `IDLE=` space them out. **Paste:** 200 keys sent at once, timed to the last change. **seq:** `seq 1 2000`, timed from Enter to the last change.

Run it: `ENGINE=penguin|walios BROWSER=chromium|firefox|webkit [LOAD=4] [NOBELL=1] node -r ./pw-159.cjs t-keylat.mjs`. `NOBELL=1` turns the bell off in the page.
`MACNAME=<name>` (new in `remote.mjs`) sends the run to another copy on the Mac. This worktree's usual copy (`wt/walios-pg-integrate-penguin`) is the one the owner's demo servers run from.

## Numbers

Median over 30 keys, with min and max, in ms. "fb" = Xvfb's framebuffer changed; "canvas" = the page painted it.

### Idle CPUs (no load)

| | fb | canvas | paste 200, last change | seq 1 2000, last change | page ↔ Xvfb round trip |
|---|---|---|---|---|---|
| Penguin, Chromium | 4.9 (4.0 to 14.8) | 15.9 (8.3 to 27.7) | 37.1 to 65.8 | 41.0 | 0.5 |
| walios, Chromium | 4.8 (4.4 to 17.3) | 15.7 (7.3 to 30.8) | 206.2 to 209 | 41.6 | (see below) |
| Penguin, Firefox | 6.4 (4.1 to 16.7) | 15.8 (8.8 to 26.4) | 75.0 | 47.0 | |
| walios, Firefox | 13.7 (7.2 to 31.4) | 25.9 (14.2 to 42.9) | 896.4 | 53.1 | |
| Penguin, WebKit | 4.1 (3.0 to 17.6) | 18.7 (5.1 to 27.7) | 116.3 | 59.0 | |
| walios, WebKit | not measured: its terminal was not up within the probe's 60 s | | | | |

Keys spaced out (Chromium; after 20 s of rest):
| | fb | canvas |
|---|---|---|
| Penguin, 2 s between keys (20 keys) | 10.5 (7.0 to 19.9) | 16.4 (9.5 to 32.9) |
| walios, 2 s between keys (20 keys) | 7.5 (5.8 to 36.8) | 13.3 (10.8 to 46.7) |
| Penguin, 5 s between keys (10 keys) | 10.5 (6.8 to 27.1) | 16.1 (12.8 to 43.3) |
| walios, 5 s between keys (10 keys) | 11.2 (6.3 to 140.4) | 20.7 (12.6 to 155.5) |
| Penguin, asyncified programs (8795's set, `ASYNC=`, PY=1), 2 s between keys | 10.4 (8.4 to 16.2) | 14.6 (11.8 to 29.5) |

The page round trip with 2 s between requests: Penguin 0.9 ms (0.6 to 3.6); asyncified set 2.5 ms (0.7 to 2.9).
CPU time of the browser while the desktop rests for 20 s (Chromium): Penguin 10.59 s, walios 10.39 s. Most of it in both is the page's whole-screen repaint every 16 ms.

### Busy CPUs: the slow case, and the fix

| LOAD (busy loops in Linux), browser | Penguin before (NOBELL=1): fb / canvas / round trip | Penguin with the bell: fb / canvas / round trip | walios: fb / canvas |
|---|---|---|---|
| 1, Chromium | 4.5 / 16.5 / 0.8 (no bell yet) | | 4.7 / 15.7 |
| 4, Chromium | 60.8 (17.9 to 241.7) / 75.9 / 28.7 | **15.3** (4.8 to 34.7) / 27.9 / 3.0 | 6.1 (4.8 to 21.7) / 15.4 |
| 4, Chromium, earlier run | 70.6 (26.9 to 95.2) / 77.8 / 29.6 | | |
| 4, Firefox | 54.2 (33.8 to 75.8) / 66.4 / 28.9 | **20.9** (7.3 to 86.3) / 27.6 / 3.0 | not run |
| 4, WebKit | 71.9 (28.4 to 91.4) / 79.5 / 29.9 | **16.5** (6.8 to 579.1) / 25.6 / 3.0 | not run |
| 0, Chromium (no regression) | 4.4 / 15.6 / 0.5 | 4.5 / 16.0 / 0.5 | |

LOAD=4, paste 200 (last change): Chromium 163.6 before, 109.5 with the bell. `seq 1 2000`: Chromium 245.8 before, 120.0 with the bell; Firefox 166.4 before, 119.0 with it; WebKit 146.1 before, 90.5 with it.
The WebKit maximum of 579.1 ms with the bell was one key; the next was 31.4 ms (p90).

### A slower or busier computer, and the network (Chromium, idle Linux, with the bell)

The owner typed on a Windows PC, through an SSH tunnel to the Mac's server. So two more conditions were run: a slower page (`THROTTLE=4`: CDP `Emulation.setCPUThrottlingRate` 4, which slows the page's main thread), and fewer free cores (`HOSTLOAD=n`: n workers in the page that only spin; the Mac has 12 cores).

| | Penguin: fb / canvas / round trip | walios: fb / canvas |
|---|---|---|
| THROTTLE=4 | 3.3 / 15.9 / 0.7 | 4.8 / 16.3 |
| HOSTLOAD=8 | 8.0 / 16.6 / 1.2 | 12.8 / 21.3 |
| HOSTLOAD=10, THROTTLE=4 | 24.6 (7.5 to 60.0) / 42.8 / 7.2 | 82.5 (4.9 to 98.3) / 96.1 |

Paste 200 (last change): Penguin 71.6 / 74.9 / 151.7 ms; walios 140.3 / 653.2 / 498.3 ms. `seq 1 2000`: Penguin 40.7 / 124 / 167 ms; walios 39 / 68.4 / 46 ms.
In the last row the page's repaint takes 7.7 ms (median) instead of 0.9 in both engines.

**Typing fetches nothing.** The test lists every request the page makes once the terminal is up. Keys alone fetch nothing in either engine.
When a command starts new processes, both fetch a worker script: Penguin `/host/dist/worker-user.bundle.js` once (and local blob: workers), walios `/kernel/wali-proc-worker.js` five times.
Over a slow tunnel the cost is a program's first run: Penguin fetches each program the first time it runs (pkg-host.js lazy; xfce4-terminal itself when the terminal is first opened).
busybox, the shell and its applets, is in the image. That is a start-up wait, not a per-key one.

## Where Penguin's time goes, hop by hop

| hop | idle CPUs | 4 CPUs busy, before | how it was found |
|---|---|---|---|
| page → Xvfb (XTEST through `tcp-open`, virtio-net, Linux TCP) | about 0.25 (half of a 0.5 round trip) | about 14 (half of 29) | GetInputFocus round trips from the page |
| Xvfb → xfce4-terminal → pty → sh → terminal → Xvfb drawing (all inside Linux) | about 4 | about 45 | key to framebuffer, minus the page → Xvfb half |
| Xvfb → page (the page reads the framebuffer in place) | 11 on average (the repaint every 16 ms) | the same | canvas minus framebuffer; the same in walios |

The suspects in the brief:
- **The 10 ms clock.** Linux's timers here are precise, one-shot hrtimers (only `/proc/uptime` moves in 10 ms steps). The 10 ms that matters is the swap worker's tick (`swap-worker.js` TICK). It was the only way a running program entered Linux, so it is the cause. The 10 ms round trips under load are three such waits: Xvfb's wake-up, and its reply going out through the network device's interrupt.
- **Cross-CPU wake-ups (IPIs) to idle CPUs** are immediate: an idle CPU waits on its pending word with `memory.atomic.wait64`, and `trigger_irq_for_cpu` notifies it. Only a CPU running a program had to wait.
- **The swap worker's tick:** see above. It is what the bell now cuts short.
- **How the page notices framebuffer changes:** a whole-screen repaint every 16 ms (walios-x11.js `fbuf`), 8 ms on average. walios's page does exactly the same; it is walios's file, not changed here.
- **X through Linux's TCP instead of a unix socket:** 0.5 ms per round trip with idle CPUs. Not a cost worth removing.
- **Nagle or delayed ACK:** not seen. A 40 ms delayed ACK would show in the round trips, and those are 0.5 ms; the pasted 200 keys arrive in 4 ms or less.

Not split further: the hops inside Linux (X socket, pty, shell) were not timed one by one. Penguin's kernel has no tracing (`/sys/kernel/tracing` does not exist), so it was not needed for the fix.

## The fix: `irq-bell.js`

- The kernel (`arch/wasm/kernel/irq.c`) marks an interrupt for a CPU in that CPU's `irq_pending.summary` word, and wakes the CPU if it is idle.
  A CPU that runs a program's code sees the mark only when the program enters Linux: at a system call, or when `pool.js poke()` sets its loop-check word.
  Until now only the swap worker poked, every 10 ms. Linux's own preemption on a wake-up (the reschedule IPI) therefore waited for that tick.
- The bell is a worker started by `bootMachine({ pool })` (`patch-bell.mjs`, run by `patch-host.mjs`). While any program runs, it reads the CPUs' words once a millisecond.
  If one is set, it pokes the running programs (`Pool.tickAll`); each then makes one system call, and Linux takes the interrupt.
  When no program runs it sleeps with the swap worker (pool `QUIET`/`BELL`), so an idle desktop costs nothing extra.
  It never waits on the kernel's words, so an idle CPU is always woken directly by the kernel's notify, never through the bell.
- The words' addresses come from vmlinux.wasm's own code: the start of `trigger_irq_for_cpu` (the `irq_pending` symbol and `__per_cpu_offset`), and `__percpu_section_remap`'s table.
  For this kernel they are 478088, 1441840, and a table of 5 entries at 1219392. If a kernel's code does not have this shape, `irqAddrs` returns null and the bell stays off. Nothing else changes in that case.
- Cost: one wake-up per millisecond while programs run. A poke that was not needed costs each running program one system call.
- Why 1 ms and not a wait on the words: waiting on them would put the bell in the same queue as an idle CPU's wait. `trigger_irq_for_cpu` wakes only one waiter, so the bell would then have to pass every wake-up on, adding a hop to every interrupt of an idle machine.
  The 1 ms is the bell's own delay, not a limit tuned to the test. A wake-up into a busy CPU now waits at most about 1 ms, where it waited up to 10.
- What is left under load (15 ms against walios's 6): each hop still waits up to 1 ms for the bell. With 4 busy loops, Linux shares each CPU between the loop and the woken task, while walios's programs each have a core of their own.
  The kernel could deliver the interrupt itself, for example by setting a word that a program's loop check reads. That is a change in tombl/linux's arch code, not in walios's kernel files, and was not made here.

Files: `irq-bell.js`, `patch-bell.mjs` (new); `patch-host.mjs` (one line). Test: `t-keylat.mjs`, `keylat-probe.js` (new); `remote.mjs` (`MACNAME`, an `[other]` commit).
`x11-live.mjs` has `PY`/`ASYNC` from pg-asyncify-xfce (61145c6, cherry-picked), only to measure the asyncified set.

## Limits of these numbers

- The walios page↔Xvfb round trip printed 0.0 to 0.2 ms in every run, which is too short for a message through a worker. That measurement is not trusted.
- walios in WebKit: its desktop did not have the terminal up within 60 s, so it was not measured.
- Headless browsers on the Mac; the owner's own windows were not measured.

## Full check (BLOCKS=4095, Mac queue)

On the final code (the bell on), Chromium, Firefox and WebKit, each on the Mac:

| | t-fork | mods | stop | t-start | t-idlemem | desktop launch (t-launch.mjs pg-desktop), cold / warm, drawn |
|---|---:|---:|---:|---:|---:|---|
| Chromium | 18 ok | 15 ok | 13 ok | 16 ok | 11 ok, 0 FAIL | 3507 / 3421 ms |
| Firefox | 18 ok | 15 ok | 13 ok | 16 ok | 11 ok, 0 FAIL | 4776 / 4729 ms |
| WebKit | 18 ok | 15 ok | 13 ok | 16 ok | 11 ok, 0 FAIL | 10608 / 10537 ms |

No FAIL anywhere. t-idlemem has the same 11 checks as the committed `chk-chromium-idlemem.log`. Memory, Chromium: idle 963 MB, after busy 1234, idle again 1087 (the committed log: 981, 1264, 1146).
