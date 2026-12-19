#!/bin/sh
# The XFCE session of x11-live.mjs, for a fast launch: the farm's startxfce4-walios (xfce4-panel package) with its fixed sleeps
# (2 s after xfwm4, 3 s after thunar's daemon) and the page script's 2 s for xfconfd replaced by waits for what they waited for: a
# bus name that is owned. Everything that does not need a name starts at once. Installed as /usr/bin/startxfce4-penguin.
export G_RESOURCE_OVERLAYS="${G_RESOURCE_OVERLAYS:+$G_RESOURCE_OVERLAYS:}/org/xfce/libxfce4ui=/usr/share/walios-res/libxfce4ui"
export XDG_CURRENT_DESKTOP="${XDG_CURRENT_DESKTOP:-XFCE}" XDG_SESSION_DESKTOP="${XDG_SESSION_DESKTOP:-xfce}" XDG_MENU_PREFIX="${XDG_MENU_PREFIX:-xfce-}"
export FONTCONFIG_FILE="${FONTCONFIG_FILE:-/etc/fonts/fonts.conf}" DISPLAY="${DISPLAY:-:0}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" XDG_DATA_DIRS="${XDG_DATA_DIRS:-/usr/share}" XDG_CONFIG_DIRS="${XDG_CONFIG_DIRS:-/etc/xdg}"
s=$(ls -d /usr/share/walios-schemas/*/ 2>/dev/null | tr '\n' :)
[ -n "$s" ] && export GSETTINGS_SCHEMA_DIR="${GSETTINGS_SCHEMA_DIR:+$GSETTINGS_SCHEMA_DIR:}${s%:}"
mkdir -p /var/lib/dbus "$XDG_RUNTIME_DIR" "${HOME:-/root}/.config"; chmod 700 "$XDG_RUNTIME_DIR"
[ -s /etc/machine-id ] || dbus-uuidgen --ensure=/etc/machine-id
c="${HOME:-/root}/.config/xfce4/xfconf/xfce-perchannel-xml"
[ -f "$c/xfce4-panel.xml" ] || { mkdir -p "$c" && grep -v '<value type="int" value="15"/>' /etc/xdg/xfce4/panel/default.xml >"$c/xfce4-panel.xml"; }
now() { cut -d' ' -f1 /proc/uptime; }
say() { echo "@x $(now) s: $*" >/dev/console; }
owned() { dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.NameHasOwner "string:$1" 2>/dev/null | grep -q true; }
until_owned() { i=0; until owned "$1" || [ $i -ge 100 ]; do sleep 0.1; i=$((i+1)); done; say "$1 owned"; }
until_owned org.xfce.Xfconf
xfsettingsd >/tmp/xfsettingsd.log 2>&1 &
xfwm4 --compositor=off >/tmp/xfwm4.log 2>&1 &
thunar --daemon >/tmp/thunar-daemon.log 2>&1 &
xfce4-panel --disable-wm-check >/tmp/xfce4-panel.log 2>&1 &
# thunar's daemon owns org.xfce.FileManager before xfdesktop asks for it (startxfce4-walios says why)
until_owned org.xfce.FileManager
xfdesktop >/tmp/xfdesktop.log 2>&1 &
wait
