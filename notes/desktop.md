# walios's XFCE desktop demo on Penguin (2026-12-18)

The desktop of walios's `demos/desktop.html` runs on Penguin, unchanged programs from walios's farm, in Chromium, Firefox and WebKit on the Mac,
in the shared memory. `sh desktop.sh <browser> [out.png]` runs it; `t-desktop.sh` is what runs inside Linux.

![XFCE on Penguin, Chromium](desktop-chromium.png)

Running 45 s after the session started, in all three browsers: Xvfb, dbus-daemon, xfconfd, xfsettingsd, xfwm4, xfce4-panel, xfdesktop, thunar.
The picture is the same in all three (only the clock differs). X is up 5.8 s after boot; when the desktop was first complete was not measured.

## Live, usable (desktop-live.mjs)
`node desktop-live.mjs` serves http://127.0.0.1:8790/: the page boots Linux with the desktop at 1280x720, connects to Xvfb on port 6000 through
Penguin's `net.connect` and shows it with walios's walios-x11.js (DAMAGE + GetImage, input through XTEST). Checked 2026-12-18 in the Claude app's
browser pane: the Applications menu opens on a click, and File Manager opens thunar in a window. Linux is up 2 s after the image is loaded. The pane reads
the 543 MB image at about 0.8 MB/s (200 s); curl gets it in 7 s.

Fixed 2026-12-18 after the owner tried it:
- Parts of the screen stayed stale (panel, icons, wallpaper drawn at old places): X does not report every change through DAMAGE here, cause not
  found. desktop-live.mjs's connection adds a whole-screen DamageNotify 0.5 s and 2 s after X's last one and every 5 s; `__check()` in the page compares
  the canvas with a fresh read of the screen (0 pixels differ after the menu and thunar). walios's demo reads Xvfb's memory instead (-fbdir).
- The screen is the window's size, chosen as walios's demo does (800x600 to 1920x1200), passed to Linux as `penguin.screen=WxH`.
- xfce4-panel died (exit 139) when it started a program: GObject programs are built with binaryen's --fpcast-emu, so their signal handlers take
  16 or 32 i64, and the adapter called them with a Number ("Cannot convert 17 to a BigInt" at SIGCHLD). wali-adapter.js handler() now passes BigInts.
  xfconfd's failed dbus activation may be the same bug: not re-checked.
- `__sh('cmd')` in the page runs a command in Linux through the console.

## What it took
- The packages of the demo's list (package-index.json `desktop`), without atril, ristretto, taskmanager, netsurf, mousepad and xfce4-terminal: about
  450 MB in the initramfs; Linux still has 3.1 GB free.
- `/etc/passwd` and `/etc/group` with root (dbus-daemon refuses to start without them). Penguin's rootfs has none.
- `/bin/xkbcomp`: Xvfb runs that path; Penguin puts package programs in `/usr/bin`.
- xfconfd started by the script before the session. Started by dbus-daemon on demand it exits at once ("Process org.xfce.Xfconf exited, reason
  unknown"); started by hand it works. Not looked into: a fault in Penguin, most likely in how dbus-daemon's child starts the program.
- No `gzip` in walios's busybox; the screen is printed in base64 and converted by `xwd2png.py`.

## Open
- dbus activation of xfconfd (above). The same path starts thunar and other services on demand.
- inotify: dbus-daemon says "Cannot initialize inotify: Function not implemented" and goes on. Thunar and xfdesktop don't see file changes.
- Output from the Mac stops at 2,162,675 bytes (two runs, the same size), so a larger screen cannot be printed. Not looked into (`remote.mjs`).
- The apps left out, and the 768x480 screen (walios's demo uses the window's size).
