# sh t-look.sh [name] [browser]: pictures of the XFCE desktop on Penguin, with Penguin's look (look/, LOOK=0: as walios ships it), headless.
# The desktop of t-x11-desktop.sh; writes notes/look-<name>-desktop.jpg, -menu.jpg (Applications menu open) and -windows.jpg (Thunar and a
# terminal), 1280x720. LOOK_VARIANT=mint|xubuntu|yaru: a distribution look (look/variants.mjs) from bin/penguin-look-<variant>.tar.gz.
# MENU=x,y: where the Applications button is (default 40,14: top left).
# LOOK_TAR=<file>: a local look pack instead of the published one (look/look.json).
name=${1:-after}; b=${2:-chromium}
SKIP='atril|ristretto|xfce4-taskmanager|netsurf|mousepad'
L=$(node --input-type=module -e "
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const d = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const t = d.desktop.tars.filter((x) => !/^($SKIP)\$/.test(x.name)).map((x) => x.file), a = Object.keys(d.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
console.log([...t, ...Object.values(d.desktop.programs), ...a].join(' '));")
node fetch-bin.mjs $L >/dev/null || exit 1
[ "$LOOK" = 0 ] || [ -n "$LOOK_VARIANT" ] || node --input-type=module -e "await (await import('./look/look.mjs')).fetchLook()" || exit 1
F=; for f in $L; do b2=bin/${f##*/}; case $b2 in *.tar.gz) F="$F,$b2=.";; *) n=${b2##*/}; n=${n%.wasm}; [ $n = xorg-server ] && n=Xvfb; F="$F,$b2=usr/bin/$n";; esac; done
G=$(sed 's|^nc -l -p 8099|( nc -l -p 6098 >/dev/null; thunar /root/Desktop >/tmp/thunar-win.log 2>\&1 \& sleep 2; xfce4-terminal --geometry=68x15+560+230 >/tmp/term-win.log 2>\&1 \& ) \&\nnc -l -p 8099|' t-x11-desktop-guest.sh)
# COMPOSITOR=1: xfwm4's compositor on (look/guest.sh), for shadows
G=$(printf '%s\n' "$G" | sed 's|/tmp/xfconfd.log; do|/tmp/xfconfd.log /tmp/xfwm4.log; do|')
[ "$COMPOSITOR" = 1 ] && G=$(printf '%s\n' "$G" | sed 's|^\[ -f /etc/penguin-look.sh \]|export PENGUIN_LOOK_COMPOSITOR=1; [ -f /etc/penguin-look.sh ]|')
DIAG='grep -h -E "xfwm4 --|use_compositing" /usr/bin/startxfce4-walios /root/.config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml | sed "s/^/@x cfg /"'
G=$(printf '%s\n' "$G" | awk -v d="$DIAG" '/^free -m/ { print d } { print }')
# SCALE=2: HiDPI, X at 2560x1440 with GTK and xfwm4 at twice the size (look/guest.sh), pictures 2560x1440
page=t-look-page.js
if [ -n "$MENU" ]; then page=look-page-menu.tmp.js; { echo "window.LOOK_MENU_X = ${MENU%,*}; window.LOOK_MENU_Y = ${MENU#*,};"; cat t-look-page.js; } >$page; fi
if [ "${SCALE:-1}" = 2 ]; then G=$(printf '%s\n' "$G" | sed 's|1280x720x24|2560x1440x24|; s|^\[ -f /etc/penguin-look.sh \]|export PENGUIN_LOOK_SCALE=2; [ -f /etc/penguin-look.sh ]|')
  page=look-page-2x.tmp.js; sed 's/const W = 1280, H = 720,/const W = 2560, H = 1440,/; s/click(40, 14)/click(80, 28)/g' t-look-page.js >$page; fi
log=look-$name-$b.log
FILES=${F#,} HOOK=./look/hook.mjs NET=1 NETCFG='{"wisp":"sab"}' NETPAGE=$page TMO=110 OUT=4000 BROWSER=$b node -r ./pw-159.cjs run-chrome.mjs linux "$G" 4 >"$log" 2>&1
grep -a -E '^@x|FAIL|^\[page|crash|panic|^\[console\] \[out\]  ' "$log" | sed 's/^\[console\] \[out\] //' | cut -c1-300
for k in 1:desktop 2:menu 3:windows; do grep -a -o "@jpg${k%%:*} [A-Za-z0-9+/=]*" "$log" | cut -c7- | tr -d '\n' | base64 -d >notes/look-$name-${k#*:}.jpg 2>/dev/null && [ -s notes/look-$name-${k#*:}.jpg ] && echo "picture: notes/look-$name-${k#*:}.jpg"; done
