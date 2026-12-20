# Penguin's look, the guest's part (/etc/penguin-look.sh): the desktop's guest script sources it before XFCE starts.
# Settings: /etc/penguin-look.conf (from the look variant), then the environment, then the kernel command line:
#   SCALE=2 / penguin.scale=2         HiDPI: GTK at twice the size, xfwm4's <theme>-xhdpi when the theme has one
#   COMPOSITOR=1 / penguin.compositor=1   xfwm4's XRender compositor (shadows, see-through panels; walios starts xfwm4 with --compositor=off)
#   USER_SESSION=1                    the session runs as user "penguin" (uid 1000, /home/penguin), not root
# penguin_run <cmd...> runs a program in the session (as that user when USER_SESSION=1).
[ -f /etc/penguin-look.conf ] && . /etc/penguin-look.conf
SCALE=${PENGUIN_LOOK_SCALE:-${SCALE:-$(sed -n 's/.*penguin\.scale=\([0-9]\).*/\1/p' /proc/cmdline)}}
[ "$PENGUIN_LOOK_COMPOSITOR" = 1 ] || grep -q 'penguin\.compositor=1' /proc/cmdline && COMPOSITOR=1
[ "$PENGUIN_LOOK_COMPOSITOR" = 0 ] && COMPOSITOR=0
# on screens over 1280x800 the compositor is left off unless asked by name (PENGUIN_LOOK_COMPOSITOR=1): at 1920x1080 the screen came out as
# garbage with it (the framebuffer's memory moved, notes/look.md), and dragging a window drew 21-31 times a second against 52 without it
fb=$(wc -c </tmp/Xvfb_screen0 2>/dev/null || echo 0)
[ "$COMPOSITOR" = 1 ] && [ "$PENGUIN_LOOK_COMPOSITOR" != 1 ] && [ "$fb" -gt $((1280 * 800 * 4 + 1048576)) ] && COMPOSITOR=0
export FONTCONFIG_FILE=/etc/fonts/penguin.conf
x=/root/.config/xfce4/xfconf/xfce-perchannel-xml
if [ "${SCALE:-1}" -gt 1 ]; then
  sed -i "s/\"WindowScalingFactor\" type=\"int\" value=\"1\"/\"WindowScalingFactor\" type=\"int\" value=\"$SCALE\"/" $x/xsettings.xml
  t=$(sed -n 's/.*"theme" type="string" value="\([^"]*\)".*/\1/p' $x/xfwm4.xml)
  [ -d "/usr/share/themes/$t-xhdpi/xfwm4" ] && sed -i "s/\"theme\" type=\"string\" value=\"$t\"/\"theme\" type=\"string\" value=\"$t-xhdpi\"/" $x/xfwm4.xml
fi
if [ "$COMPOSITOR" = 1 ]; then
  sed -i 's/xfwm4 --compositor=off/xfwm4 --compositor=on/' /usr/bin/startxfce4-walios
  grep -q use_compositing $x/xfwm4.xml || sed -i 's|<property name="general" type="empty">|<property name="general" type="empty"><property name="use_compositing" type="bool" value="true"/><property name="show_frame_shadow" type="bool" value="true"/><property name="show_popup_shadow" type="bool" value="true"/><property name="shadow_opacity" type="int" value="60"/><property name="shadow_delta_height" type="int" value="'$((10 * ${SCALE:-1}))'"/><property name="shadow_delta_width" type="int" value="'$((10 * ${SCALE:-1}))'"/><property name="shadow_delta_x" type="int" value="-'$((5 * ${SCALE:-1}))'"/><property name="shadow_delta_y" type="int" value="-'$((1 * ${SCALE:-1}))'"/>|' $x/xfwm4.xml
  # soft shadows whatever the theme says (themes often have none or 1 px; xfwm4 takes the last value in themerc)
  t=$(sed -n 's/.*"theme" type="string" value="\([^"]*\)".*/\1/p' $x/xfwm4.xml); f=/usr/share/themes/$t/xfwm4/themerc
  [ -f "$f" ] && ! grep -q penguin-shadow "$f" && printf '# penguin-shadow\nshadow_delta_height=%s\nshadow_delta_width=%s\nshadow_delta_x=-%s\nshadow_delta_y=-%s\nshadow_opacity=60\n' $((10 * ${SCALE:-1})) $((10 * ${SCALE:-1})) $((5 * ${SCALE:-1})) $((1 * ${SCALE:-1})) >>"$f"
fi
penguin_run() { sh -c "$*"; }
if [ "$USER_SESSION" = 1 ]; then
  h=/home/penguin
  grep -q '^penguin:' /etc/passwd || echo "penguin:x:1000:1000:Penguin:$h:/bin/sh" >>/etc/passwd
  grep -q '^penguin:' /etc/group || echo 'penguin:x:1000:' >>/etc/group
  dbus-uuidgen --ensure=/etc/machine-id; mkdir -p $h /run/user/1000 /tmp/fontconfig /var/lib/dbus; cp -a /root/.config $h/; [ -d /root/Desktop ] && cp -a /root/Desktop $h/
  # the shell in a terminal (busybox sh: no \u or \w in PS1): a clear screen first (VTE built without GnuTLS prints a warning into every new terminal), and a short prompt
  cat >$h/.shrc <<'EOF'
e=$(printf '\033'); printf '%s' "${e}[H${e}[2J${e}[3J"
PS1="${e}[1;32m\${USER}${e}[0m:${e}[1;34m\${PWD}${e}[0m\$ "
EOF
  chown -R 1000:1000 $h /run/user/1000; chmod 700 /run/user/1000; chmod 1777 /tmp /tmp/fontconfig
  PENV="export HOME=$h USER=penguin LOGNAME=penguin SHELL=/bin/sh ENV=$h/.shrc DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 FONTCONFIG_FILE=$FONTCONFIG_FILE PATH=$PATH; cd $h"
  # walios's session script runs as the user, with its own session bus and xfconfd (the guest script's belong to root)
  [ -f /usr/bin/startxfce4-walios.root ] || mv /usr/bin/startxfce4-walios /usr/bin/startxfce4-walios.root
  cat >/usr/bin/startxfce4-walios <<EOF
#!/bin/sh
exec su penguin -s /bin/sh -c '$PENV; unset DBUS_SESSION_BUS_ADDRESS
dbus-daemon --session --nofork --print-address=1 --address=unix:path=/run/user/1000/bus >/run/user/1000/dbus-addr 2>$h/.dbus.log &
i=0; until [ -s /run/user/1000/dbus-addr ] || [ \$i -ge 30 ]; do sleep 0.5; i=\$((i+1)); done
export DBUS_SESSION_BUS_ADDRESS=\$(head -1 /run/user/1000/dbus-addr); /usr/lib/xfce4/xfconf/xfconfd >$h/.xfconfd.log 2>&1 & sleep 1
exec /usr/bin/startxfce4-walios.root'
EOF
  chmod 755 /usr/bin/startxfce4-walios
  penguin_run() { su penguin -s /bin/sh -c "$PENV; export DBUS_SESSION_BUS_ADDRESS=\$(head -1 /run/user/1000/dbus-addr); $*"; }
fi
