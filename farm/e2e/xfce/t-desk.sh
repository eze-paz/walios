# x11-spike.mjs --cmd: session bus + xfconfd, then xfwm4 + xfce4-panel on the Xvfb x11-spike started
mkdir -p /etc /var/lib/dbus /root/.config /run/user/0; chmod 700 /run/user/0
export G_RESOURCE_OVERLAYS=/org/xfce/libxfce4ui=/usr/share/walios-res/libxfce4ui FONTCONFIG_FILE=/etc/fonts/fonts.conf
export XDG_RUNTIME_DIR=/run/user/0 XDG_DATA_DIRS=/usr/share XDG_CONFIG_DIRS=/etc/xdg
dbus-uuidgen --ensure=/etc/machine-id
dbus-daemon --session --nofork --print-address=1 --address=unix:path=/tmp/dbus-sess >/tmp/addr 2>/tmp/dbusd.log &
i=0; until [ -s /tmp/addr ] || [ $i -ge 30 ]; do sleep 1; i=$((i+1)); done
export DBUS_SESSION_BUS_ADDRESS=$(head -1 /tmp/addr); echo __bus $DBUS_SESSION_BUS_ADDRESS
xfconf-query -c xfwm4 -p /general/theme -n -t string -s Default; echo __xfconf_rc=$?
echo __T0 $(date +%s)
xfwm4 --compositor=off >/tmp/xfwm4.log 2>&1 &
sleep 3; echo __T1 $(date +%s)
xfce4-panel --disable-wm-check >/tmp/panel.log 2>&1 &
i=0; until [ $i -ge 40 ]; do sleep 2; i=$((i+2)); grep -q . /tmp/panel.log 2>/dev/null; done
echo __T2 $(date +%s)
ps 2>/dev/null | grep -v grep | grep -E 'xfwm4|panel|xfconfd|dbus'
for f in /tmp/xfwm4.log /tmp/panel.log /tmp/dbusd.log; do echo "== $f"; head -c 3000 $f; done
