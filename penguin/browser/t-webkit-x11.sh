# WebKitGTK's MiniBrowser in a window: Xvfb in Penguin, MiniBrowser on a local page whose script writes its result, the screen
# printed at the end (xwd -root, gzipped, base64, between @@FB and @@END). Run with browser/t-webkit-x11-run.sh (it adds the packages).
# WAIT: seconds to wait for the page (default 60). PAGE=simple (default) or a URL.
ln -sf /usr/bin/xkbcomp /bin/xkbcomp
mkdir -p /etc /run/user/0 /root /tmp; [ -s /etc/passwd ] || printf 'root:x:0:0:root:/root:/bin/sh\nmessagebus:x:100:101::/:/bin/false\n' > /etc/passwd; [ -s /etc/group ] || printf 'root:x:0:\nmessagebus:x:101:\n' > /etc/group
s() { cut -d' ' -f1 /proc/uptime; }
Xvfb :0 -screen 0 768x480x24 -ac -nolock >/tmp/xvfb.log 2>&1 &
export DISPLAY=:0 HOME=/root XDG_RUNTIME_DIR=/run/user/0 FONTCONFIG_FILE=/etc/fonts/fonts.conf XDG_DATA_DIRS=/usr/share
i=0; until xsetroot -solid "#2b3a44" 2>/dev/null || [ $i -ge 60 ]; do sleep 0.5; i=$((i+1)); done
echo "@t $(s) X ready"
dbus-daemon --session --nofork --print-address=1 --address=unix:path=/run/user/0/bus >/run/user/0/dbus-addr 2>/tmp/dbus.log &
i=0; until [ -s /run/user/0/dbus-addr ] || [ $i -ge 30 ]; do sleep 0.5; i=$((i+1)); done
export DBUS_SESSION_BUS_ADDRESS=$(head -1 /run/user/0/dbus-addr)
cat > /tmp/t.html <<'H'
<html><body style="font: 20px sans-serif; background: #f4f0e8"><h1>WebKitGTK in Penguin</h1><p id="a">script did not run</p>
<p>WebKitGTK compiled to wasm, Linux in wasm, X11 to Xvfb</p>
<script>
let s = 0; for (let i = 0; i < 100000; i++) s += i;
document.getElementById('a').textContent = 'js ran: ' + s;
document.title = 'js ran: ' + s;
</script></body></html>
H
U=file:///tmp/t.html; [ "${PAGE:-simple}" = simple ] || U=$PAGE
chmod 755 /usr/bin/MiniBrowser /usr/libexec/webkit2gtk-4.1/* 2>/dev/null   # (a package packed on Windows has no modes)
ls -l /usr/bin/MiniBrowser /usr/libexec/webkit2gtk-4.1/ | cut -c1-120
# the two processes MiniBrowser starts run under a wrapper that notes how each one ended (an exit status over 128 is a signal)
for p in WebKitWebProcess WebKitNetworkProcess; do d=/usr/libexec/webkit2gtk-4.1; mv $d/$p $d/$p.real
  printf '#!/bin/sh\n%s/%s.real "$@" 2>>/tmp/%s.log; echo "%s ended: status $?" >>/tmp/ended.log\n' $d $p $p $p > $d/$p; chmod 755 $d/$p; done
export WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
t0=$(s)
/usr/bin/MiniBrowser ${MBFLAGS:-} $U > /tmp/mb.log 2>&1 &
pid=$!
# the page's script sets the title: the time it shows up is the time to a page that ran its script
end=$(( $(date +%s) + ${WAIT:-60} )); seen=; while [ $(date +%s) -lt $end ] && kill -0 $pid 2>/dev/null; do
  [ -z "$seen" ] && xwininfo -root -tree 2>/dev/null | grep -q "js ran" && { seen=1; echo "@t $(s) page shown, script ran (MiniBrowser started at $t0)"; [ -n "${SOON:-}" ] && { sleep $SOON; break; }; }
  sleep 0.5; done
echo "@t $(s) dump (started at $t0); MiniBrowser $(kill -0 $pid 2>/dev/null && echo running || echo 'has exited')"
echo "== ps"; ps 2>/dev/null | grep -i "webkit\|minibrowser" | grep -v grep | cut -c1-160
echo "== title"; xprop -root _NET_ACTIVE_WINDOW 2>/dev/null | cut -c1-100; xwininfo -root -tree 2>/dev/null | grep -i "js ran\|minibrowser\|webkit" | head -5 | cut -c1-160
echo "== mb.log"; tail -30 /tmp/mb.log | cut -c1-300
echo "== ended"; cat /tmp/ended.log 2>/dev/null; for p in WebKitWebProcess WebKitNetworkProcess; do echo "-- $p"; tail -15 /tmp/$p.log 2>/dev/null | cut -c1-300; done
echo "== dmesg"; dmesg 2>/dev/null | tail -${DMESG:-25} | cut -c1-240
echo "== xvfb"; tail -c 300 /tmp/xvfb.log
xwd -root -silent > /tmp/screen.xwd; ls -l /tmp/screen.xwd
echo "@@FB"; gzip -c /tmp/screen.xwd | base64 | tr -d '\n'; echo; echo "@@END"
kill $pid 2>/dev/null
