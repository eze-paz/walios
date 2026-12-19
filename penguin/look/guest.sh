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
export FONTCONFIG_FILE=/etc/fonts/penguin.conf
x=/root/.config/xfce4/xfconf/xfce-perchannel-xml
if [ "${SCALE:-1}" -gt 1 ]; then
  sed -i "s/\"WindowScalingFactor\" type=\"int\" value=\"1\"/\"WindowScalingFactor\" type=\"int\" value=\"$SCALE\"/" $x/xsettings.xml
  t=$(sed -n 's/.*"theme" type="string" value="\([^"]*\)".*/\1/p' $x/xfwm4.xml)
  [ -d "/usr/share/themes/$t-xhdpi/xfwm4" ] && sed -i "s/\"theme\" type=\"string\" value=\"$t\"/\"theme\" type=\"string\" value=\"$t-xhdpi\"/" $x/xfwm4.xml
fi
if [ "$COMPOSITOR" = 1 ]; then
  sed -i 's/xfwm4 --compositor=off/xfwm4 --compositor=on/' /usr/bin/startxfce4-walios
  grep -q use_compositing $x/xfwm4.xml || sed -i 's|<property name="general" type="empty">|<property name="general" type="empty"><property name="use_compositing" type="bool" value="true"/>|' $x/xfwm4.xml
fi
penguin_run() { sh -c "$*"; }
if [ "$USER_SESSION" = 1 ]; then
  h=/home/penguin
  grep -q '^penguin:' /etc/passwd || echo "penguin:x:1000:1000:Penguin:$h:/bin/sh" >>/etc/passwd
  grep -q '^penguin:' /etc/group || echo 'penguin:x:1000:' >>/etc/group
  dbus-uuidgen --ensure=/etc/machine-id; mkdir -p $h /run/user/1000 /tmp/fontconfig /var/lib/dbus; cp -a /root/.config $h/; [ -d /root/Desktop ] && cp -a /root/Desktop $h/
  # the shell in a terminal: a clear screen first (VTE built without GnuTLS prints a warning into every new terminal), and a short prompt
  printf '%s\n' "printf '\\033[H\\033[2J\\033[3J'" "PS1='\\[\\033[1;32m\\]\\u@penguin\\[\\033[0m\\]:\\[\\033[1;34m\\]\\w\\[\\033[0m\\]\\$ '" >$h/.shrc
  chown -R 1000:1000 $h /run/user/1000; chmod 700 /run/user/1000; chmod 1777 /tmp/fontconfig
  PENV="export HOME=$h USER=penguin LOGNAME=penguin SHELL=/bin/sh ENV=$h/.shrc DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 FONTCONFIG_FILE=$FONTCONFIG_FILE PATH=$PATH; cd $h"
  # the user's own session bus and xfconfd (the guest script's belong to root), then walios's session script
  startxfce4-walios() { su penguin -s /bin/sh -c "$PENV; unset DBUS_SESSION_BUS_ADDRESS
    dbus-daemon --session --nofork --print-address=1 --address=unix:path=/run/user/1000/bus >/run/user/1000/dbus-addr 2>$h/.dbus.log &
    i=0; until [ -s /run/user/1000/dbus-addr ] || [ \$i -ge 30 ]; do sleep 0.5; i=\$((i+1)); done
    export DBUS_SESSION_BUS_ADDRESS=\$(head -1 /run/user/1000/dbus-addr); /usr/lib/xfce4/xfconf/xfconfd >$h/.xfconfd.log 2>&1 & sleep 1
    exec startxfce4-walios"; }
  penguin_run() { su penguin -s /bin/sh -c "$PENV; export DBUS_SESSION_BUS_ADDRESS=\$(head -1 /run/user/1000/dbus-addr); $*"; }
fi
