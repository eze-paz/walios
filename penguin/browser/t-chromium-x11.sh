# Alpine's x86-64 Chromium in a window: Xvfb in Penguin, Chromium under Blink with --ozone-platform=x11, the screen printed
# at the end (x86 xwd -root, gzipped, base64, between @@FB and @@END). Run with browser/t-chromium-x11-run.sh (it adds Xvfb and the fonts).
# WAIT: seconds to wait for the page (default 70). XFCE=1 starts walios's XFCE desktop first and Chromium in it.
# PAGE=simple (default: a script writes its result) or a URL. XVFBFLAGS: more Xvfb options.
chmod +x /usr/libexec/blink
ln -sf /usr/bin/xkbcomp /bin/xkbcomp
mkdir -p /etc /run/user/0 /tmp/home; [ -s /etc/passwd ] || printf 'root:x:0:0:root:/root:/bin/sh\nmessagebus:x:100:101::/:/bin/false\n' > /etc/passwd; [ -s /etc/group ] || printf 'root:x:0:\nmessagebus:x:101:\n' > /etc/group
s() { cut -d' ' -f1 /proc/uptime; }
# no -fbdir: Xvfb with its screen in a shared file map dies (musl free) once Chromium draws; the screen is read with x86 xwd
Xvfb :0 -screen 0 768x480x24 -ac -nolock ${XVFBFLAGS:-} >/tmp/xvfb.log 2>&1 &
export DISPLAY=:0 HOME=/tmp/home
i=0; until xsetroot -solid "#2b3a44" 2>/dev/null || [ $i -ge 60 ]; do sleep 0.5; i=$((i+1)); done
echo "@t $(s) X ready"
if [ "${XFCE:-}" = 1 ]; then
  export XDG_RUNTIME_DIR=/run/user/0 HOME=/root; cd /root
  dbus-daemon --session --nofork --print-address=1 --address=unix:path=/run/user/0/bus >/run/user/0/dbus-addr 2>/tmp/xfce-dbus.log &
  i=0; until [ -s /run/user/0/dbus-addr ] || [ $i -ge 30 ]; do sleep 0.5; i=$((i+1)); done
  export DBUS_SESSION_BUS_ADDRESS=$(head -1 /run/user/0/dbus-addr)
  /usr/lib/xfce4/xfconf/xfconfd >/tmp/xfconfd.log 2>&1 &
  sleep 2; startxfce4-walios >/tmp/session.log 2>&1 &
  sleep 15; echo "@t $(s) XFCE started"
fi
cat > /tmp/t.html <<'H'
<html><body style="font: 20px sans-serif; background: #f4f0e8"><h1>Chromium in Penguin</h1><p id="a">script did not run</p>
<p>x86-64 Chromium, Blink's emulator in wasm, Linux in wasm, X11 to Xvfb</p>
<script>
let s = 0; for (let i = 0; i < 100000; i++) s += i;
document.getElementById('a').textContent = 'js ran: ' + s + ' ' + navigator.userAgent.split(' ').pop();
</script></body></html>
H
U=file:///tmp/t.html; [ "${PAGE:-simple}" = simple ] || U=$PAGE
t0=$(s)
env BLINK_OVERLAYS=/opt/x86_64:/ /usr/libexec/blink ${BLINKFLAGS:-} /opt/x86_64/usr/lib/chromium/chromium --ozone-platform=x11 --no-sandbox --no-zygote --single-process \
  --disable-gpu --disable-software-rasterizer --js-flags="${JSFLAGS:---jitless --no-freeze-flags-after-init}" --disable-dev-shm-usage --no-first-run \
  --disable-crash-reporter --disable-breakpad --disable-crashpad-for-testing --disable-audio-output --mute-audio --disable-features=Vulkan \
  --user-data-dir=/tmp/home/c --enable-logging=stderr --v=0 --window-position=0,0 --window-size=768,480 ${CHROMEFLAGS:-} $U > /tmp/chr.log 2>&1 &
pid=$!
end=$(( $(date +%s) + ${WAIT:-70} )); while [ $(date +%s) -lt $end ] && kill -0 $pid 2>/dev/null; do sleep 1; done   # (a signal can end one sleep early)
[ -n "${SHOT:-}" ] && sleep $SHOT
echo "@t $(s) dump ($(( ${WAIT:-70} )) s after start at $t0); chromium $(kill -0 $pid 2>/dev/null && echo running || echo 'has exited')"
grep -vE '^[0-9a-f]{12}-[0-9a-f]{12} ' /tmp/chr.log | grep -v '^$' | grep -v 'dbus\|Detached Thread' | tail -25 | cut -c1-240
echo "== xvfb"; tail -c 400 /tmp/xvfb.log
[ -n "${XINFO:-}" ] && { env BLINK_OVERLAYS=/opt/x86_64:/ BLINK_NOWASMJIT=1 /usr/libexec/blink /opt/x86_64/usr/bin/xdpyinfo 2>&1 | grep -iE "dimensions|resolution|depth of root"; grep -iE "dpi|scale|rgba|hint" /tmp/chr.log | head -5; }
env BLINK_OVERLAYS=/opt/x86_64:/ BLINK_NOWASMJIT=1 /usr/libexec/blink /opt/x86_64/usr/bin/xwd -root -silent > /tmp/screen.xwd; ls -l /tmp/screen.xwd
echo "@@FB"; gzip -c /tmp/screen.xwd | base64 | tr -d '\n'; echo; echo "@@END"
kill $pid 2>/dev/null
