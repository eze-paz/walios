mkdir -p /etc /var/lib/dbus /tmp /root/.config
dbus-uuidgen --ensure=/etc/machine-id
dbus-daemon --session --nofork --print-address=1 --address=unix:path=/tmp/dbus-sess >/tmp/addr 2>/tmp/dbusd.log &
i=0; until [ -s /tmp/addr ] || [ $i -ge 30 ]; do sleep 1; i=$((i+1)); done
export DBUS_SESSION_BUS_ADDRESS=$(head -1 /tmp/addr)
echo __bus $DBUS_SESSION_BUS_ADDRESS
ls /usr/share/dbus-1/services/
# 1) activation: xfconf-query with no xfconfd running -> dbus-daemon must start it from the .service file
xfconf-query -c xfwm4 -p /general/theme -n -t string -s Default; echo __set_rc=$?
xfconf-query -c xfwm4 -p /general/theme; echo __get_rc=$?
xfconf-query -c xsettings -p /Net/ThemeName -n -t string -s Adwaita; echo __set2_rc=$?
xfconf-query -l; echo __list_rc=$?
xfconf-query -c xsettings -l -v; echo __listv_rc=$?
sleep 12; xfconf-query -l; pkill -TERM xfconfd 2>/dev/null || killall xfconfd; sleep 2
echo == saved; find /root/.config/xfce4 -type f | while read f; do echo "-- $f"; cat "$f"; done
dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.ListNames | grep string
echo == dbusd.log; cat /tmp/dbusd.log
