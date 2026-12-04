# x11-spike.mjs --cmd: the XFCE session (farm packages dbus, xfconf, xfwm4, xfce4-panel, adwaita-icon-theme)
# on the Xvfb x11-spike started, through the panel package's startxfce4-walios
export HOME=/root
echo __T0 $(date +%s)
startxfce4-walios >/tmp/session.log 2>&1 &
i=0; until [ $i -ge 40 ]; do sleep 2; i=$((i+2)); grep -q . /tmp/xfce4-panel.log 2>/dev/null && [ $i -ge 30 ] && break; done
command -v thunar >/dev/null && { thunar /usr/share >/tmp/thunar.log 2>&1 & sleep 15; }
echo __T1 $(date +%s)
ps 2>/dev/null | grep -v grep | grep -E "xfwm4|panel|xfconfd|dbus|xfdesktop|thunar|appfinder"
for f in /tmp/session.log /tmp/xfwm4.log /tmp/xfce4-panel.log /tmp/xfdesktop.log /tmp/thunar.log /tmp/xfce-dbus.log; do echo "== $f"; head -c 2500 $f; done
