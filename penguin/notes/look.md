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
