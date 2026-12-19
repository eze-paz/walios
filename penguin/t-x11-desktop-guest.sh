# Linux's part of t-x11-desktop.sh: demos/desktop.html's SCRIPT, with what Penguin needs (the spike's t-desktop.sh)
ln -sf /usr/bin/xkbcomp /bin/xkbcomp
mkdir -p /etc /run/user/0; [ -s /etc/passwd ] || printf 'root:x:0:0:root:/root:/bin/sh\nmessagebus:x:100:101::/:/bin/false\n' > /etc/passwd; [ -s /etc/group ] || printf 'root:x:0:\nmessagebus:x:101:\n' > /etc/group
now() { cut -d' ' -f1 /proc/uptime; }
echo "@x $(now) s: starting the X server"
Xvfb :0 -screen 0 1280x720x24 -listen tcp -ac -nolock -fbdir /tmp >/tmp/xvfb.log 2>&1 &
export DISPLAY=:0 HOME=/root
i=0; until xsetroot -solid "#2b3a44" 2>/dev/null || [ $i -ge 240 ]; do sleep 0.5; i=$((i+1)); done
echo "@x $(now) s: X ready"
( echo X | nc -l -p 6097 >/dev/null ) &      # the page attaches now, as desktop.html does on __XREADY
cd /root
export XDG_RUNTIME_DIR=/run/user/0
dbus-daemon --session --nofork --print-address=1 --address=unix:path=/run/user/0/bus >/run/user/0/dbus-addr 2>/tmp/xfce-dbus.log &
i=0; until [ -s /run/user/0/dbus-addr ] || [ $i -ge 30 ]; do sleep 0.5; i=$((i+1)); done
export DBUS_SESSION_BUS_ADDRESS=$(head -1 /run/user/0/dbus-addr)
/usr/lib/xfce4/xfconf/xfconfd >/tmp/xfconfd.log 2>&1 &     # dbus-activated, it exits at once on Penguin (spike notes/desktop.md)
sleep 2
echo "@x $(now) s: starting XFCE"
[ -f /etc/penguin-look.sh ] && . /etc/penguin-look.sh   # Penguin's look (look/), when the image has it
startxfce4-walios >/tmp/session.log 2>&1 &
nc -l -p 8099 </dev/null >/dev/null; echo "@x $(now) s: page is done"
ps | grep -v -E ' (ps|grep|sh|sleep|nc|sed)( |$)' | sed 's/^/@x ps /' | tail -20
free -m | sed -n 2p | sed 's/^/@x /'
for f in /tmp/session.log /tmp/xfce4-panel.log /tmp/xfconfd.log; do [ -s $f ] && tail -c 900 $f | sed "s|^|@x $f: |"; done
