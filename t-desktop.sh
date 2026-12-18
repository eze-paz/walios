ln -sf /usr/bin/xkbcomp /bin/xkbcomp
mkdir -p /etc /run/user/0; [ -s /etc/passwd ] || printf 'root:x:0:0:root:/root:/bin/sh\nmessagebus:x:100:101::/:/bin/false\n' > /etc/passwd; [ -s /etc/group ] || printf 'root:x:0:\nmessagebus:x:101:\n' > /etc/group
echo "@t $(cut -d' ' -f1 /proc/uptime) X"
Xvfb :0 -screen 0 768x480x24 -listen tcp -ac -nolock -fbdir /tmp >/tmp/xvfb.log 2>&1 &
export DISPLAY=:0 HOME=/root
i=0; until xsetroot -solid "#2b3a44" 2>/dev/null || [ $i -ge 60 ]; do sleep 0.5; i=$((i+1)); done
echo "@t $(cut -d' ' -f1 /proc/uptime) X ready ($i)"
cd /root
export XDG_RUNTIME_DIR=/run/user/0
dbus-daemon --session --nofork --print-address=1 --address=unix:path=/run/user/0/bus >/run/user/0/dbus-addr 2>/tmp/xfce-dbus.log &
i=0; until [ -s /run/user/0/dbus-addr ] || [ $i -ge 30 ]; do sleep 0.5; i=$((i+1)); done
export DBUS_SESSION_BUS_ADDRESS=$(head -1 /run/user/0/dbus-addr)
/usr/lib/xfce4/xfconf/xfconfd >/tmp/xfconfd.log 2>&1 &
sleep 2
startxfce4-walios >/tmp/session.log 2>&1 &
sleep 45
echo "@t $(cut -d' ' -f1 /proc/uptime) dump"
ps | grep -v -E ' (ps|grep|sh|sleep)' | tail -25
for f in /tmp/session.log /tmp/xfce-dbus.log /tmp/xfsettingsd.log /tmp/xfwm4.log /tmp/thunar-daemon.log /tmp/xfdesktop.log /tmp/xfce4-panel.log /tmp/xvfb.log; do echo "== $f"; tail -c 700 $f 2>&1; done
free -m | head -2
ls -la /tmp/Xvfb_screen0; command -v base64 gzip
echo "@@FB"; base64 /tmp/Xvfb_screen0 2>/tmp/gz.err | tr -d '\n'; echo; echo "@@END"; cat /tmp/gz.err
