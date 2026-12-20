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
# --- measured (shlibs/README.md): settled = all four programs running and the screen unchanged for 5 one-second samples
up() { cut -d' ' -f1 /proc/uptime; }
echo "@t $(up) session started"
prev=; same=0; i=0; n=0
while [ $i -lt 80 ]; do sleep 1; i=$((i+1)); n=0; for p in xfwm4 xfce4-panel xfdesktop thunar; do pidof $p >/dev/null && n=$((n+1)); done
  c=$(md5sum /tmp/Xvfb_screen0 2>/dev/null | cut -c1-16); if [ $n = 4 ] && [ "$c" = "$prev" ]; then same=$((same+1)); else same=0; fi; prev=$c; [ $same -ge 5 ] && break; done
echo "@t $(up) settled after $i samples ($n of 4 programs; the screen last changed 5 s before)"
ps | grep -v -E ' (ps|grep|sh|sleep)' | tail -25
free -k | head -2 | sed 's/^/@f /'
echo "@tasks $(ls -d /proc/[0-9]*/task/[0-9]* 2>/dev/null | wc -l) tasks in $(ls -d /proc/[0-9]* | wc -l) processes"
for p in xfwm4 xfce4-panel xfdesktop thunar xfsettingsd xfconfd; do for q in $(pidof $p); do echo "@th $p $(ls /proc/$q/task 2>/dev/null | wc -l) threads"; done; done
for f in /tmp/session.log /tmp/xfwm4.log /tmp/xfdesktop.log /tmp/xfce4-panel.log; do echo "== $f"; tail -c 500 $f 2>&1; done
echo "@@FB"; base64 /tmp/Xvfb_screen0 2>/tmp/gz.err | tr -d '\n'; echo; echo "@@END"
