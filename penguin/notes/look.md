# Penguin's desktop look (session pg-look, 2026-12-19)

The XFCE desktop of `x11-live.mjs` now has a modern dark look: GTK theme adw-gtk3-dark, Papirus-Dark icons, Inter and JetBrains Mono fonts
with greyscale antialiasing and slight hinting, a wallpaper drawn for Penguin, an xfwm4 theme drawn for Penguin, a slim top bar and a dock.
`LOOK=0` gives walios's own look back.

## Pictures (headless Chromium on the Mac, 1280x720, `sh t-look.sh <name>`)

| | desktop with a Thunar window | Applications menu open |
|---|---|---|
| before (`LOOK=0`) | `notes/look-before-desktop.jpg` | `notes/look-before-menu.jpg` |
| after | `notes/look-after-desktop.jpg` | `notes/look-after-menu.jpg` |
| after, `COMPOSITOR=1` (shadows) | `notes/look-after-compositor-desktop.jpg` | `notes/look-after-compositor-menu.jpg` |

Older, 640x360: `notes/x11-desktop-chromium.png` (t-x11-desktop.sh).

## What is where

- `look/build.sh`: the look pack `penguin-look.tar.gz`, built on GitHub Actions (`.github/workflows/penguin-look.yml`, an Alpine 3.23 container)
  from Alpine's noarch packages: adw-gtk3 (CSS only), Papirus and Papirus-Dark with every SVG rendered to PNG at its own size (16, 24, 32, 48),
  InterVariable and JetBrainsMono variable fonts, and `look/wallpaper.svg` rendered to a 2560x1600 JPEG. Data only, no programs.
  - walios's gdk-pixbuf loads PNG and JPEG only (no librsvg), so the icons are rendered at build time, as the farm does for Adwaita.
  - Trimmed to fit the initramfs: Papirus's application icons only for programs Penguin has or may run (`APPS` in build.sh), blue folders only,
    no light-theme small action and panel icons (Papirus-Dark has its own). The first full render (54k PNGs) panicked the kernel at boot
    ("System is deadlocked on memory": each small file takes a page); the trimmed pack has 7,103 PNGs.
  - Each run attaches the pack to a pre-release `penguin-look-<n>` and commits `look/report.md`. Current: `penguin-look-4`,
    6,280,618 bytes, sha256 `7bf0bf9e...0889405`.
- Dropbox: `bash look/publish-box.sh penguin-look-4` (in `penguin/`, over `ssh sandpie`, as `kernel-build/publish-box.sh`) puts it in
  `/walios-pkgs/penguin-look/<sha8>/` and writes `look/look.json`. **Not done yet** (the session could not run it). Until `look/look.json` exists,
  `x11-live.mjs` says so and keeps walios's look; `LOOK_TAR=<file>` uses a local pack (for example the release asset).
- `look/config/`: text files put in the image as they are: xfconf channels (`xsettings`: theme, icons, fonts, Xft; `xfwm4`; `xfce4-desktop`:
  wallpaper, 48 px icons; `xfce4-panel`: top bar with menu ("Penguin", tux icon), window buttons, tray, clock; dock at the bottom with Terminal,
  Files, Settings), `~/.config/gtk-3.0/gtk.css` (rounded panel buttons and menus, shadowed desktop labels), `/etc/fonts/penguin.conf`
  (Inter for Sans, JetBrains Mono for Monospace, DejaVu after them).
- `look/xfwm4-theme.mjs`: the window frames, drawn at image build time (PNG pieces + themerc, normal and xhdpi): dark title bar with rounded top
  corners, round minimise/maximise/close buttons (close turns red under the pointer), 1 px border, shadow settings for the compositor.
- `look/guest.sh` -> `/etc/penguin-look.sh`, sourced by `t-x11-desktop-guest.sh` just before `startxfce4-walios` (the one line added there):
  sets `FONTCONFIG_FILE`, and on request the HiDPI scale and xfwm4's compositor.
- `look/look.mjs`: `fetchLook()` and `lookEntries()`; `x11-live.mjs` appends the entries to its image (four lines, plus the `?scale` option).
- `t-look.sh` + `t-look-page.js` + `look/hook.mjs`: the pictures above. `COMPOSITOR=1`, `SCALE=2`, `LOOK=0`, `LOOK_TAR=`.

## Numbers
- Image (`x11-live.mjs`, LAZY): 115 MB -> 127 MB. The look adds 7,367 files, 8.4 MB of data, 34 MB of initramfs pages.
- Desktop drawn after the page attached, t-look.sh on the Mac: 16.8 s with the look (two runs), 19.4 s with the compositor; without the look not timed.

## Options
- `?compositor=1` (x11-live) / `COMPOSITOR=1` (t-look.sh): xfwm4's XRender compositor (walios starts xfwm4 with `--compositor=off`).
  It works on Penguin: soft shadows under windows and menus (picture above). Off by default: every window change is then composited by xfwm4 in
  wasm, and dragging has not been measured.
- `?scale=2|auto`: X at twice the window's size, GTK and xfwm4 at scale 2. **Not usable yet**: at 2560x1440 the desktop took 81 s to draw and
  the page showed garbage (see below).

## Found on the way (not fixed here)
- The page's in-place screen read (`x11-fbuf.js`) shows garbage now and then: 2 of 7 picture runs today, both with pool block moves (`moves=13`,
  `moves=18`); the clean runs had moves too. x11-fbuf.js already says Xvfb's block may move and that this was never seen or tested.
  It is not the look: it showed on a 2560x1440 screen and once at 1280x720. Belongs to whoever owns x11-fbuf.js / pool.js.
- Thunar shows "you are using the root account" in red on every window: the session runs as root.

## Page windows (rootless X) instead of one canvas: estimate

unkernel's desktop (README, page): the dock, settings and windows are the page's own; Wayland apps are drawn by a compositor in the page that
reads their pixels from guest memory, each as a window of the page, on a photo wallpaper (random Lorem Picsum by default).

For Penguin the cheapest way keeps Xvfb and one shared screen, and makes the page the window manager:
1. A second X connection from the page (the same 'tcp-open' as walios-x11.js) that takes `SubstructureRedirect` on the root: MapRequest,
   ConfigureRequest, Unmap/Destroy/Property notify, `_NET_WM_NAME`, `WM_TRANSIENT_FOR`, `_NET_WM_WINDOW_TYPE`, `_MOTIF_WM_HINTS`,
   `WM_DELETE_WINDOW`, `_NET_ACTIVE_WINDOW`, `_NET_CLIENT_LIST`, SetInputFocus, stacking. xfwm4 is then not started. About 500 lines (walios-x11.js
   has 360 and only the requests for pixels and input).
2. Each toplevel as a DOM window: a frame with HTML title bar and buttons, whose body is a canvas that copies its rectangle from the hidden
   full-screen canvas walios-x11.js already paints (drawImage of a source rectangle, cheap). X positions are kept equal to DOM positions, so
   overlapping windows need no compositing: what X hides is hidden in the page too. Menus and tooltips (override-redirect) as frameless windows.
   Input: events on a window are re-sent to the hidden canvas at screen coordinates, so walios-x11.js is unchanged. About 400 lines.
3. An HTML panel: window list, clock, an app menu read from `/usr/share/applications` (through the console, `__sh`), launchers. A photo or
   Penguin's wallpaper as the page background. About 300 lines. The tray (XEMBED) left out.
4. Tests (headless pictures, clicks on page windows, move/resize/close) in all three browsers, and the cases that break: dialogs, drag and drop,
   windows larger than the page, GTK menus' grabs.

Total about 1,200 lines and 4 to 6 days, most of it in step 4. Not built in this session: too large for "small enough", and steps 1 and 2 need
walios-x11.js's connection details that its owner may want to share instead of copying. The themed X desktop above is the base either way: GTK
theme, icons and fonts carry over unchanged to page windows.

## Comparison: looks of popular distributions (owner's request, 2026-12-19)

Four looks, three views each (headless Chromium, 1280x720, `t-look.sh <variant>`): `notes/look-<variant>-desktop.jpg`, `-menu.jpg`
(Applications menu open), `-windows.jpg` (Thunar and a terminal). The default look is unchanged; none of these packs is published.

| variant | GTK / window frame | icons | font | panel |
|---|---|---|---|---|
| `current` | adw-gtk3-dark / Penguin (drawn here) | Papirus-Dark | Inter | top bar + bottom dock |
| `mint` | Mint-Y / Mint-Y (xfwm4) | Mint-Y | Ubuntu 10 | one panel at the bottom |
| `xubuntu` | Greybird / Greybird (xfwm4) | elementary-xfce-dark | Noto Sans 9 | dark panel at the top |
| `yaru` | Yaru / Yaru (it has an xfwm4 theme) | Yaru | Ubuntu Sans 11 | top bar, clock in the middle, dock on the left |

- Only the distributions' themes, icons and fonts (GPL-3.0 / CC-BY-SA, Ubuntu Font Licence; copyright files in each pack under
  `usr/share/licenses/penguin-look/`). No logos: the menu button is a neutral grid icon (the distributions' "start-here" icons are their logos).
  No distribution names on screen; one plain slate gradient (`look/neutral.svg`) for the three.
- Built by `look/build-distro.sh` on GitHub Actions (`penguin-look-distros.yml`): Greybird, elementary-xfce, Yaru and the fonts from Ubuntu
  24.04's archive, Mint-Y from Linux Mint's own pool when the archive lacks it. Icons through `look/icons.py` (PNG only, 16-48 px, trimmed as
  above). Release `penguin-look-distros-2`: mint 7,405,826 bytes (5,070 files), xubuntu 5,408,475 (3,373), yaru 3,766,323 (1,837).
- Settings per variant: `look/variants.mjs`. Use one with `LOOK_VARIANT=<variant>` and its pack in `bin/penguin-look-<variant>.tar.gz`
  (x11-live.mjs and t-look.sh); `MENU=x,y` tells t-look.sh where the menu button is (mint 40,703; xubuntu 14,14; yaru 40,15).
- Small tweaks beyond the distributions' files: xubuntu's desktop labels without their box (it is drawn opaque white without a compositor),
  yaru's panel text in white on the dark bar.
- Seen in all: Thunar's root warning bar (the session runs as root), and the terminal's GnuTLS warning (VTE built without GnuTLS).

## Second round: a polished modern look (owner's request, 2026-12-19)

Three looks with vinceliuice's themes (GPL-3.0), each with its own GTK theme, xfwm4 theme and icons, a landscape photo, a slim top bar and a
dock. Pictures at 1920x1080 (headless Chromium on the Mac, `SIZE=1920x1080 OUT=look2 LOOK_VARIANT=<theme> DRAG=1 sh t-look.sh <theme>`):
`notes/look2-<theme>-desktop.jpg`, `-menu.jpg` (Applications menu open), `-windows.jpg` (Thunar and a terminal). The default look is
unchanged and nothing is published: the packs are GitHub releases of `penguin-look-distros.yml`, used locally from `bin/`.

| theme | GTK / window frame | icons | font | pack (release `penguin-look-distros-10`) |
|---|---|---|---|---|
| `whitesur` | WhiteSur-Light (window buttons on the left) | WhiteSur | Inter 10 | 6,736,159 bytes, 5,613 files |
| `orchis` | Orchis-Dark | Tela-dark | Roboto 10 | 5,776,930 bytes, 6,977 files |
| `fluent` | Fluent-Light | Fluent | Noto Sans 10 | 5,499,478 bytes, 5,948 files |

All three: top bar 28 px (Applications menu with a neutral grid icon, clock on the right), a dock at the bottom centre (64 px, 48 px icons:
files, terminal, settings), desktop icons 48 px, DejaVu Sans Mono 10 in the terminal. No logos, no distribution or company names on screen.

- **Wallpaper**: "A turquoise lake reflecting snow-capped mountains and pine forests under a cloudy sky" by Adam Vradenburg,
  https://unsplash.com/photos/turquoise-lake-reflecting-snow-capped-mountains-GA09PKfRIQY, Unsplash License (https://unsplash.com/license).
  Cropped to 16:10, 3200x2000 JPEG; the text is in each pack at `usr/share/licenses/penguin-look/wallpaper.txt`.
- **Normal user**: `USER_SESSION=1` (look/guest.sh) makes user `penguin` (uid 1000, /home/penguin, its own session bus and xfconfd) and runs
  XFCE as that user; Thunar's root warning is gone. `/tmp` is made 1777 for it. Checked in every run (`@x diag uid=1000(penguin)`; xfwm4,
  Thunar and the terminal run as penguin).
- **GnuTLS warning**: walios's VTE is built without GnuTLS, and VTE writes "GnuTLS not enabled" into every new terminal. Worked around: the
  shell's start file (`ENV=~/.shrc`) clears the screen first. The real fix is VTE built with GnuTLS (`-Dgnutls=true`) in the farm; gnutls is
  already in the farm. Not done here (not this session's build).
- **Dock**: Plank is not in the farm (`package-index.json`), so the dock is a second xfce4-panel, centred and sized to its launchers. A
  tasklist in it showed empty buttons (window icons did not load), so it has launchers only.
- **Window buttons**: Orchis draws its buttons as SVG and walios's gdk-pixbuf reads PNG and JPEG only, so they were missing; the build now
  turns every theme SVG into PNG (`svg2png` in build-distro.sh), and the CSS asks for the PNG. Button layouts: WhiteSur `CHM|`, the others `|HMC`.
- **Compositor**: on (`COMPOSITOR=1` in the look) only up to 1280x800 screens; at 1920x1080 it stays off unless asked by name
  (`PENGUIN_LOOK_COMPOSITOR=1`, `?compositor=1`). With it on at 1920x1080 the desktop took 80 s to appear and then showed garbage (the
  framebuffer's memory moved, peak 7,368 against 6,662 without; the pool/fbuf problem noted above). Shadows: even with the shadow sizes forced
  (themerc and xfconf, 10 px, opacity 60) no shadow showed under the vinceliuice themes, while the Penguin theme gets them; not found.
  Rounded corners come from the themes' own frames.
- **Drag** (terminal title bar dragged 300x150 px in 30 steps of 33 ms; screen sampled every 4 ms; `DRAG=1`):

  | run | updates a second while dragging | first update after the first move | screen still changing after the last move |
  |---|---|---|---|
  | orchis 1280x720, compositor off | 52.2 | 46 ms | 816 ms |
  | orchis 1280x720, compositor on (3 runs) | 31.2, 21.3, 29.5 | 46-47 ms | 874-1,466 ms |
  | orchis 1920x1080, off (2 runs) | 36.1, 28.8 | 46-47 ms | 14-15 ms |
  | fluent 1920x1080, off (2 runs) | 34.7, 40.0 | 45-48 ms | 15-16 ms |
  | whitesur 1920x1080, off (2 runs) | 41.0, 43.2 | 47-63 ms | 28-40 ms |

- **Scale 2** (`SCALE=2`: X at 3840x2160, GTK at scale 2): runs, the desktop appears in 15.7 s and text is sharp, but not good enough to show:
  Fluent has no xhdpi xfwm4 theme, so title bars and buttons stay at 1x (tiny), and the icons (16-48 px in the packs) are blurred when doubled.
  Needs xhdpi frames (Orchis ships `Orchis-Dark-xhdpi`, not kept yet; WhiteSur and Fluent would need generated ones) and 96 px icons.
  So the pictures are at 1920x1080, scale 1.
- Desktop appears 15.3-15.6 s after start at 1920x1080, 17.5-19.1 s at 1280x720.
- Where: `look/build-distro.sh` (whitesur from the themes its repository has built, `release/WhiteSur-*.tar.xz`, because its install.sh
  stops on the runner; orchis and fluent through their install.sh), `look/variants.mjs` (`look2()`), `look/guest.sh` (user session,
  compositor rule, shadows), `t-look.sh` (`SIZE`, `SCALE`, `OUT`, `DRAG`, `COMPOSITOR`).
