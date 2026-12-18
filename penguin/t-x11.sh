# sh t-x11.sh [chromium firefox webkit]: the X display as walios has it, on Penguin: Xvfb started on its first client (by a program in Linux, then by
# the page), the page's view through walios's own kernel/walios-x11.js over 'tcp-open', and Xvfb's screen read in place ('fbuf-open', x11-fbuf.js).
# Needs: node fetch-bin.mjs pkg:xorg-server:deps pkg:xkbcomp pkg:twm pkg:xeyes pkg:xsetroot pkg:xdpyinfo
APPS=xorg-server,xkbcomp,xkeyboard-config,font-misc-misc,font-cursor-misc,font-dejavu,encodings,font-alias,twm,xeyes,xsetroot,xdpyinfo
starter=$(node --input-type=module -e "const m = await import('./x11-session.js'); process.stdout.write(m.starterScript())")
env=$(node --input-type=module -e "const m = await import('./x11-session.js'); process.stdout.write(m.autostartEnv())")
for b in ${*:-chromium firefox webkit}; do for first in ${FIRSTS:-guest page}; do
  script="export PENGUIN_AUTOSTART='$env' FIRST=$first
mkdir -p /etc; [ -s /etc/passwd ] || echo 'root:x:0:0:root:/root:/bin/sh' >/etc/passwd
cat >/sbin/penguin-autostart <<'E_O_F'
$starter
E_O_F
$(cat t-x11-guest.sh)"
  echo "== $b, $first first"
  APPS=$APPS NET=${NET-1} NETCFG=${NETCFG-'{"wisp":"sab"}'} NETPAGE=t-x11-page.js TMO=110 OUT=6000 BROWSER=$b node -r ./pw-159.cjs run-chrome.mjs linux "$script" 4 2>&1 | grep -E '^@x|ok |FAIL|^\[page|crash|panic|dimensions|^\[console\] \[out\]  ' | sed 's/^\[console\] \[out\] //'
done; done
