# Launch speed: Penguin and unkernel (pg-launch, 2026-12-20)

Time from opening the page to a shell prompt, and to a desktop drawn, on the Mac mini (M6), headless Chromium, Firefox and WebKit through
`queue.mjs`, each run alone (`TIMING=1`). Times are from the page's navigation start (`performance.now()`), probes poll every 50 ms.
**Cold**: a new browser profile. **Warm**: the same profile, browser restarted. Penguin's pages are served from the Mac's 127.0.0.1, so their
download takes 0.1-0.3 s; the amount is given in MB, and one run limits the server to 100 Mbit/s (`RATE=100`).
`node -r ./pw-159.cjs t-launch.mjs <pg-shell|pg-desktop|uk-shell|uk-xfce>`, `BROWSER=`, `SEQ=cold,warm,...`.

## Shell prompt

| | Chromium cold / warm | Firefox cold / warm | WebKit cold / warm | Download cold / warm |
|---|---|---|---|---|
| Penguin before | 290 / 289 ms | 487 / 478 ms | 377 / 327 ms | 15.2 / 15.2 MB |
| **Penguin now** | **300 / 292 ms** | **475 / 477 ms** | **370 / 373 ms** | **3.0 / 0 MB** (WebKit warm 3.0) |
| Penguin now, 100 Mbit/s | 549 / 293 ms | not run | not run | 3.0 / 0 MB |
| unkernel, their files from GitHub (first visit) | 2338 ms | 2087 ms | 1897 ms | 8.5 MB from GitHub + 1.0 MB page |
| unkernel, their files local (cold) / warm | 967 / 977 ms | 1188 / 1097 ms | 1302 / 1213 ms | |

- Penguin's shell (`launch-shell.mjs`): busybox's `sh` on Penguin's kernel, prompt `# `. unkernel's: Debian (their default), prompt `~ ⇒ ` in
  `KW.screenText()` and `#app[data-state=running]` (their own test's signals).
- unkernel's files come from mirror.unkernel.dev (Cloudflare), which does not answer from this network (PC and Mac). t-launch.mjs routes those
  requests to the same files on GitHub's release page (Range passed on) and keeps the answers for the next visits, as their immutable HTTP
  caching would. Their first visit is therefore at GitHub's speed from here; "local" is with the files already in the harness, comparable with
  Penguin's 127.0.0.1. Their page itself (1 MB of JS) comes from unkernel.dev every time.
- Their numbers: kernel 4.0 MB gz (11 MB) with the base initramfs inside, Debian image 74 MB EROFS read lazily by 256 KB-4 MB ranges (8.5 MB
  read by the prompt). Ours: kernel 2.2 MB gz (6.4 MB), image 0.7 MB gz (2.0 MB).
- Penguin's shell was already fast: gzip costs it ~10 ms on 127.0.0.1 and saves 12 MB per visit on a network.

## Desktop

| | Chromium cold / warm | Firefox cold / warm | WebKit cold / warm | Download cold / warm |
|---|---|---|---|---|
| Penguin before (XFCE drawn) | 14.23 / 12.46 s | 17.55 / 14.71 s | not drawn in 52 s | 122.4 / 122.4 MB + programs |
| **Penguin now (XFCE drawn)** | **3.57 / 3.41 s** | **4.63 / 4.52 s** | **10.47 / 10.27 s** | **59.5 / 0 MB** |
| Penguin now, 100 Mbit/s | 6.12 / 3.49 s | not run | not run | 59.5 / 0 MB |
| Penguin now, X screen shown (Xvfb root) | 1.27 / 1.18 s | 1.48 / 1.42 s | 1.56 / 1.34 s | |
| unkernel, page desktop with its Console window | 0.54-0.62 s | 0.59-0.68 s | 0.62-0.68 s | |
| unkernel, Xfce | not measurable here | | | |

- Penguin "drawn": the canvas has the wallpaper and the panel (t-x11-desktop-page.js's rule); checked by eye on screenshots, and the
  Applications menu opens on a click afterwards (`CLICK=1`). Chromium: 18 visits in a row right (3.48-3.68 s cold, 3.32-3.51 s warm).
- unkernel's desktop is the page's own DOM (React windows, a Console window with its terminal), drawn before Linux starts; their Xfce is an
  app that installs ~64 MiB of Debian packages over the network on first use (`web/src/apps/desktop/xfce.ts`, `needs: net`), through their
  network service, which does not answer from here; `?showcase=xfce` did nothing in 98 s. So there is no Xfce number for unkernel.
- WebKit is slow at XFCE's own start (panel at 7 s): not looked into.

## What took the time, and what was done (biggest first)

Chromium, warm, desktop drawn: 12.5 s before (the old x11-live.mjs and adapter, run the same way).
1. **Xvfb's screen sync: 9.4 -> 3.6 s.** Xvfb draws into a shared mapping of `/tmp/Xvfb_screen0` (`-fbdir`) that the page reads in place.
   The adapter keeps such maps in step with their file at system calls; at 4.1 MB the screen was just under the 4 MiB of "large" maps, so it was
   compared (4 MB), statted and read back at every read, write and poll of Xvfb: 7 s of Xvfb's CPU (`ps`), while every XFCE program used ~0
   (`t-launch-prof.mjs`: the threads wait in the kernel). Without `-fbdir` the desktop is drawn at 3.0 s. The page's picture needs those syncs
   (without them it stays wrong), so `wali-adapter.js` now syncs the screen map at most every 33 ms and cuts Xvfb's next epoll_wait/poll short
   while a sync is due, so the last change reaches the page ([other] commit). Two old faults found on the way, both a stale picture: any
   other shared map in Xvfb (a client's MIT-SHM segment) took the total over 4 MiB and stopped all screen syncs; a sync that found the lock
   taken by another thread was dropped. And Xvfb's block can move in the shared memory after the page attached (seen at 1.9 s, ~1 visit in
   20): x11-live.mjs now attaches again when the screen's place changes (`__reattach()`).
2. **Fixed sleeps: 7 s -> 0.** startxfce4-walios sleeps 2 s after xfwm4 and 3 s after thunar's daemon, and the page script 2 s for xfconfd.
   `launch-session.sh` (installed as /usr/bin/startxfce4-penguin; FAST=0 for the old way) waits for the bus names instead (`dbus-send
   NameHasOwner`), starts xfsettingsd, xfwm4, thunar --daemon and the panel together, and xfdesktop when org.xfce.FileManager is owned.
3. **Programs converted in the browser: 1.5-3 s per program cold.** The packages worker converted each 15-22 MB program on its first run,
   one at a time. They are now served converted (PRECONV, kept in bin/blk on the server), as a package server would keep them.
4. **Download.** The image was 115 MB, `no-store`, sent again on every visit. Now (LEAN): every program is lazy wherever it lies (the panel's
   plugin wrapper and helpers in usr/lib were 50 MB in the image), translations, manuals and headers stay out: 45 MB, 20 MB gzipped
   (`launch-serve.mjs`: gzip, immutable versioned URLs, ETags for the rest). Warm visits download nothing; WebKit's HTTP cache drops the
   20 MB image, so the page keeps it in Cache Storage. Image and kernel are fetched at once when the page opens, and the programs XFCE starts
   are fetched during the boot into the packages worker's Cache Storage (PRELOAD): at 100 Mbit/s the desktop is drawn at 6.1 s instead of 8.2 s.

Checked and not done:
- fontconfig without a cache scans 334 bitmap fonts in each GTK program: giving it DejaVu only changed nothing measurable.
- More kernel CPUs (8): no faster; 2: slower.
- A memory snapshot of a booted kernel or a started desktop: not possible here. Penguin's state is the kernel's memory plus the native
  stacks of many workers (each kernel thread and program runs in its own worker), and a page cannot save or restore a worker's stack;
  unkernel does not ship one either (their Suspend/Resume is the user's own, ~30 MB in IndexedDB). The kernel's boot is ~0.3 s anyway; the
  desktop's 3.4 s is XFCE's programs starting.
- Compiled wasm kept between visits (the nearest thing to a snapshot): Chromium trace of the desktop's first 5 s (v8.wasm events, 2026-12-20):
  on the programs' own threads, baseline compile 424 ms and lazy compile 547 ms (41,000 functions), validation 348 ms, summed over ~20
  programs running in parallel; optimizing compile 1,820 ms runs on background threads. So a code cache could save at most ~1 s of CPU spread
  over the programs, less in wall time. Programs are compiled in the kernel's workers from bytes (`new WebAssembly.Module`, vendor host
  code), which browsers do not cache; compileStreaming from Cache Storage would be needed. Not done.

## Full check of CLAUDE.md with the adapter change (pg-launch, 2026-12-20, `sh full.sh`, BLOCKS=4095, on the Mac)

| | t-fork.sh | mods.py | stop.sh | t-start.sh |
|---|---|---|---|---|
| Chromium 159 | 18 ok | 15 ok | 13 ok | 16 ok |
| Firefox | 18 ok | 15 ok | 13 ok | 16 ok |
| WebKit | 18 ok | 15 ok | 13 ok | 16 ok |

## Files (pg-launch)
- `x11-live.mjs`: launch path only (FAST, PRECONV, LEAN, PRELOAD, serving, Cache Storage, re-attach); the theme and the guest scripts untouched.
- `launch-session.sh`, `launch-serve.mjs`, `launch-shell.mjs` (new); `wali-adapter.js` ([other] commit).
- `t-launch.mjs`: the measurement (also `CLICK=1`, `REATTACH=1`, `DUMP=`, `RATE=` through the server); `t-launch-prof.mjs`: a CPU profile
  of all threads of the desktop's start (Chromium).
