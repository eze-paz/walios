# Chromium in Penguin's XFCE desktop (pg-chromium-xfce, 2026-12-20)

**Alpine's x86-64 Chromium 159, unchanged, starts from Penguin's XFCE desktop and shows pages, in a browser tab.** It runs under Blink,
walios's x86-64 emulator in wasm, with Blink's translation tier on. `CHROMIUM=1 node x11-live.mjs [port]` serves the desktop with Chromium in
the Applications menu (Internet → Chromium) and as a launcher in the top panel, next to the Applications button. A click opens Chromium on a
local page (`/usr/share/walios/chromium/simple.html`); the address bar takes other `file://` pages and `about:blank`.

Screenshot: `notes/chromium-xfce-live.png` (Chromium in XFCE, in a headless Chromium on the Mac mini, 18.5 s after a click on the panel launcher; the
tooltip is the launcher's). `notes/chromium-xfce.png` is pg-chromium's, from Node.

## How it is put together
| part | where |
|---|---|
| Blink with Penguin's patches 0001-0028 (from pg-chromium; 0029/0030 stay out) | built by `.github/workflows/penguin-browser.yml` (job `blink`), release `penguin-blink-39`; on Dropbox `/walios-pkgs/penguin-blink/5e728034/blink.wasm.gz` |
| Chromium's x86-64 root: Alpine edge `chromium 159.0.8154.58-r1` and the libraries it loads at start, its data, DejaVu fonts, ICU data (`browser/root.env`) | built by the same workflow (job `root`, `browser/apk-x86.mjs`), release `penguin-chromium-39`, 239,714,870 bytes; on Dropbox `/walios-pkgs/penguin-chromium/8276edd9/chromium.tar.gz` |
| publishing | `bash browser/publish-box.sh <release tag>...` (in `penguin/`): on the walios server, in a folder on its disk, downloads the release file, uploads it with walios's Dropbox client and the credential that stays there, deletes the folder; the file is read in pieces (the server has 442 MB of memory). `browser/browser.json` records both. 34 s for the root. |
| fetching | `node browser/fetch.mjs` → `bin/browser/blink.wasm`, `bin/x86/chromium.tar.gz`, checked by sha256, a copy kept in `~/.cache/penguin` |
| in the demo | `x11-live.mjs` with `CHROMIUM=1`: Blink is one more program fetched on its first run (`/usr/bin/blink`). The page loads Chromium's root once X is up, as read-only files of the packages device at `/opt/x86_64` (`pkg-lazy.js`: out of Linux's RAM); `/usr/bin/chromium` (`browser/chromium.sh`) waits for it. `chromium.desktop` in the menu, a launcher in the top panel. |
| flags | those that worked on pg-chromium: `--ozone-platform=x11 --no-sandbox --no-zygote --single-process --disable-gpu --disable-software-rasterizer --js-flags="--jitless --no-freeze-flags-after-init" --disable-dev-shm-usage --no-first-run --disable-crash-reporter --disable-breakpad --disable-crashpad-for-testing --disable-audio-output --mute-audio --disable-features=Vulkan`, plus `--no-default-browser-check --test-type` (no bars about the default browser and `--no-sandbox`). `CHROMIUM_FLAGS` adds more. |

Brought over from `pg-chromium` (0bec96a): the adapter's fixes (`[other]` commits: a read-only shared map of a read-only file is a copy; 248
shared maps with entries 56-247 in a page of their own, i.e. 76c0eb9 with its fix 11ba463 in one; Blink's translator hooks `walijit`; an x86-64
program without the blink package goes to the kernel), `to-block.js`'s `attn` option, `xwd2png.py`'s 24-bit fix, Blink's patches and scripts
(`build-blink.sh`, `apk-x86.mjs`, `t-chromium*.sh`, `t-x86.sh`). Not taken: the jsc/WebKit build, `blink-patches-off/`, the bisect reports,
`CONFIG_BINFMT_MISC` (the launcher names Blink, so the kernel needs no binfmt_misc; Penguin's kernel stays `penguin-kernel-19`).
On merging pg-integrate's `to-block.js`: a side module without a table gets one imported (`addTab`); Blink's translated modules must not
(`attn >= 0`), else their instances fail to link.

## Times: click (or command) to the first page (Mac mini, headless, x11-live.mjs CHROMIUM=1, 4 Linux CPUs, `TIMING=1`, two rounds)
`node -r ./pw-159.cjs t-chromium-live.mjs click|blank|simple|heavy` (`BROWSER=`, `AT=118,13` for the click). The time runs from the page's
click on the panel launcher (or, for blank/simple/heavy, from the page sending the same `chromium <url>` the launcher runs) to the first
screen that shows the page: simple and heavy draw a band of rgb(222, 0, 111) when their script has finished; about:blank is a white page
area under Chromium's tab strip (the window alone is white before Chromium draws, so the strip's colour is required too). Pages are local
files in the image (`file:///usr/share/walios/chromium/`). Chromium's files were loaded before the click (below).

| host browser | click (opens simple) | about:blank | simple | heavy |
|---|---|---|---|---|
| Chromium | 16.9 s, 15.5 s | 14.6 s, 14.2 s | crash, 15.9 s | 24.9 s, 24.4 s |
| Firefox | 26.0 s, 24.0 s | 19.6 s, 17.1 s | 23.7 s, crash | 39.0 s, 40.8 s |
| WebKit | 26.0 s, 26.3 s | 18.8 s, 22.1 s | 32.0 s, 26.0 s | 41.0 s, 39.2 s |

Earlier single runs (Chromium host): simple 14.9 to 20.4 s over 25 runs. pg-chromium's Node numbers for comparison (headless, start to exit
of `--dump-dom`): about:blank 13.9 s, simple 14.4 s, heavy 28.2 s.

Before the click: the desktop is drawn at 4.6 to 4.8 s (Chromium), 5.7 to 6.1 s (Firefox), 10.5 to 11.3 s (WebKit) after the page opens,
and Chromium's root (240 MB download, 526 MB of files) is ready by then: loading takes 1.6 to 2.1 s (Chromium), 3.4 to 3.9 s (Firefox),
1.6 to 1.8 s (WebKit) from the local server. Through the owner's SSH tunnel the first visit downloads the 240 MB once; later visits take it
from the browser's Cache Storage. A click before the root is ready waits for it (`/usr/bin/chromium` waits for `/run/chromium-ready`).

## Where the time goes, and what was tried (step 4)
- **The translation tier is on and pays.** The adapter now prints a line as Blink's translated modules add up: by the simple page each of
  Chromium's busy threads has 256 to 512 modules (0.4 s making them in Chromium; 0.8 s in Firefox, 0.5 s in WebKit for 256). The heavy page:
  512 modules in 0.9 s (Chromium), 1.7 s (Firefox), 1.2 s (WebKit). Simple page with the translator off (`BLINK_NOWASMJIT=1`): 24.4 s, 24.6 s;
  on: 17.1 s, 16.0 s (same rounds, Chromium host).
- **Breakdown** (Chromium's own log timestamps, one run of 17.0 s): Blink start, loading and linking Chromium's 130 libraries to its first
  log line 1.5 to 2 s; browser start-up (profile, network service) about 3 s more; GTK settings at about 6 s; then about 10 s to load,
  lay out and paint the page, the renderer's first frame in Chromium's software compositor.
- Tried, no gain, not kept: Blink's translation threshold (`BLINK_WASMJIT_HOT`; 1000 is the default): 300 gave 16.6 / 15.9 s, 1000 gave
  15.7 / 17.4 s, 3000 16.2 s. Flags that turn off background start-up work (`--disable-extensions --disable-component-update
  --disable-background-networking --disable-sync --disable-default-apps --no-pings --disable-domain-reliability` and Translate,
  OptimizationHints, MediaRouter): 15.4 / 19.0 s against 14.9 / 15.6 s without. 8 Linux CPUs instead of 4: 18.1 / 20.7 s against 16.9 s.
- One fix that showed up on the way: **WebKit never loaded Chromium's root** ("The I/O read operation failed."): the packages worker gunzipped
  through `new Blob([bytes]).stream()`, which WebKit cannot read for a 240 MB blob. It now streams through `new Response(bytes).body`
  (`[other]` commit in `pkg-worker.js`); WebKit then loads it in 1.6 to 1.8 s.
- Also: `launch-serve.mjs` sent the .tar.gz gzipped a second time (`[other]`, now sent as it is).

## Open
- **Chromium crashes in about 1 start of 12** (6 of about 75 starts here: 5 with Chromium as host, 1 with Firefox, whose log was not kept). Blink stops on a memory fault in
  Chromium's code, `testl $0x1000000, 11(%r8)` with `r8 = 0x33dbfff4f0e8` and `r14 = 0x33db00000000`: V8 (whose pointer cage starts at r14)
  read an object through a bad compressed pointer near the top of its 4 GB cage, during start-up (10 to 20 s in); no page is shown.
  Starting it again after a crash was not tried. Not looked into further (no simple fix): it is in the same family as pg-chromium's open
  translator-correctness abort; pg-chromium saw 0 crashes in more than 30 Node runs with Blink 35, so the browser (its wasm engine, timing)
  makes it more likely. Next step: the same starts with `BLINK_NOWASMJIT=1`, to tell the translator from the rest.
- No network: the demo's network relay is off (`ws://127.0.0.1:1/wisp`), so Chromium shows local `file://` pages and about:blank only.
- Still `--single-process` (fork in x86 programs is open in Blink), no GPU, no sandbox, V8 without JIT, no audio.
- Not tried: a second Chromium window, starting it again after closing it, a page from the network.

## Full check (Mac mini, `BLOCKS=4095`, on this branch's final code)
| | t-fork | mods | stop | t-start | t-idlemem | desktop launch (t-launch.mjs pg-desktop, drawn cold / warm) |
|---|---|---|---|---|---|---|
| Chromium | 18 ok | 15 ok | 13 ok | 16 ok | 11 ok, 0 fail (all its checks) | 3.7 s / 3.6 s |
| Firefox | 18 ok | 15 ok | 13 ok | 16 ok | 11 ok, 0 fail | 4.6 s / 4.6 s |
| WebKit | 18 ok | 15 ok | 13 ok | 16 ok | 11 ok, 0 fail | 9.9 s / 8.9 s |

## Use
```
node browser/fetch.mjs                      # once, in penguin/: Blink and Chromium's root from walios's Dropbox
CHROMIUM=1 node x11-live.mjs 8798           # then open http://127.0.0.1:8798/ (through the SSH tunnel)
```
Click the Chromium icon next to "Applications" in the top panel, or Applications → Internet → Chromium.
The owner's one demo (2026-12-21): `PY=1 CHROMIUM=1 node x11-live.mjs 8795` on the Mac mini from `~/penguin/demo-chromium`, in place of
`~/penguin/demo-after`'s. This branch has pg-integrate merged again (pg-keylat's interrupt bell, pg-two-bugs' clang and /tmp fixes) and what that
demo had on top: `PY=1` installs python as `/usr/bin/python3.real` with `/usr/bin/python3` and `/usr/bin/python` wrappers
(`PYTHONHOME=/py PYTHONPATH=/py/Lib`), and the X connection's `pingTimeout` is 600000. Checked on this code (Mac, not alone in the queue):
a click shows the simple page 17.0 s later (Chromium host), 35.0 s (Firefox), 39.4 s (WebKit), and `python3` (3.14.7) and `python` run.
