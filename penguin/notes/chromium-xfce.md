# Chromium in Penguin's XFCE desktop (pg-chromium-xfce, 2026-12-20)

**Alpine's x86-64 Chromium 159, unchanged, starts from Penguin's XFCE desktop and shows pages, in a browser tab.** It runs under Blink,
walios's x86-64 emulator in wasm, with Blink's translation tier on. `CHROMIUM=1 node x11-live.mjs [port]` serves the desktop with Chromium in
the Applications menu (Internet → Chromium) and as a launcher in the top panel, next to the Applications button. A click opens Chromium on a
local page (`/usr/share/walios/chromium/simple.html`); the address bar takes other `file://` pages and `about:blank`.

Screenshot: `notes/chromium-xfce-live.png` (Chromium in XFCE in a headless Chromium on the Mac mini, after a click on the panel launcher).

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
