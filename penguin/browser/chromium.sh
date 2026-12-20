#!/bin/sh
# chromium [url...]: Alpine's x86-64 Chromium, run by Blink (walios's x86-64 emulator, /usr/bin/blink), in Penguin's XFCE desktop
# (x11-live.mjs CHROMIUM=1, installed as /usr/bin/chromium). Its root is at /opt/x86_64, loaded by the page after the desktop starts.
# The flags are those that work under Blink (notes/chromium-xfce.md): one process (fork in x86 programs is open), no GPU, no sandbox,
# V8 without its JIT, no audio; --test-type: no warning bar about --no-sandbox. CHROMIUM_FLAGS adds more.
now() { cut -d' ' -f1 /proc/uptime; }
echo "@x $(now) s: chromium launched" >/dev/console
i=0; while [ ! -e /run/chromium-ready ]; do [ $i = 0 ] && echo "@x $(now) s: chromium waits for its files" >/dev/console; i=1; sleep 0.5; done
[ $# = 0 ] && set -- file:///usr/share/walios/chromium/simple.html
mkdir -p /tmp/chromium
echo "launch $(date +%H%M%S.%N)" >>/tmp/chromium.log   # in the clock of Chromium's own log lines
exec env BLINK_OVERLAYS=/opt/x86_64:/ blink /opt/x86_64/usr/lib/chromium/chromium --ozone-platform=x11 --no-sandbox --no-zygote --single-process \
  --disable-gpu --disable-software-rasterizer --js-flags="--jitless --no-freeze-flags-after-init" --disable-dev-shm-usage --no-first-run \
  --no-default-browser-check --test-type --disable-crash-reporter --disable-breakpad --disable-crashpad-for-testing --disable-audio-output --mute-audio \
  --disable-features=Vulkan --user-data-dir=/tmp/chromium ${CHROMIUM_FLAGS:-} "$@" >>/tmp/chromium.log 2>&1
