# XFCE on walios: rig scripts (phase 1)

Run with `farm/e2e/desk-rig.mjs` (real kernel, headless Chromium, coi engine):

- `t-dbus.sh`   dbus-daemon session bus + dbus-send ListNames/GetId (both engines pass)
- `t-ino2.sh`   inotify: inotifywait + `gio monitor` (dir + file) see create/modify/close/move/attrib/mkdir/delete/rmdir
- `t-xfconf.sh` xfconf-query -> bus activation of xfconfd -> set/get/list -> XML under ~/.config/xfce4/xfconf

Programs: dbus overlay of farm-2026-11-30-130; glib, inotify-tools, xfconf from farm-2026-12-03-140.
Data tars: dbus `usr/share/dbus-1 usr/share/xml/dbus-1`; xfconf `usr/lib/xfce4 usr/share/dbus-1` (mode 755).

GLib programs need threads: coi only (nocoi: "creating thread 'gmain': Resource temporarily unavailable").

Open: xfconfd ignores SIGTERM (libxfce4util's pipe signal handler; settings are still saved by its timer);
dbus-daemon activation logs "Failed to write data to pipe!" (activation still succeeds);
SO_PEERCRED reports the bus's pid for clients (dbus logs comm="dbus-daemon").
