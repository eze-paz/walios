mkdir -p /etc /var/lib/dbus /tmp
dbus-uuidgen --ensure=/etc/machine-id; echo __uuid_rc=$? $(cat /etc/machine-id)
dbus-daemon --session --nofork --print-address=1 --address=unix:path=/tmp/dbus-sess >/tmp/addr 2>/tmp/dbusd.log &
i=0; until [ -s /tmp/addr ] || [ $i -ge 30 ]; do sleep 1; i=$((i+1)); done
echo __addr $(cat /tmp/addr) after ${i}s
export DBUS_SESSION_BUS_ADDRESS=$(head -1 /tmp/addr)
dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.ListNames; echo __send_rc=$?
dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.GetId; echo __getid_rc=$?
echo == dbusd.log; cat /tmp/dbusd.log
