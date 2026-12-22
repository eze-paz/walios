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
# SIZE=WxH (default 1280x720) and SCALE=2 (HiDPI: X at twice that, GTK and xfwm4 at scale 2, look/guest.sh); OUT=look2: picture names
# notes/look2-<name>-<view>.jpg; DRAG=1: after the pictures, a window is dragged and the screen's updates are timed (@drag line)
SIZE=${SIZE:-1280x720}; K=${SCALE:-1}; LW=${SIZE%x*}; LH=${SIZE#*x}; XW=$((LW * K)); XH=$((LH * K))
TX=$(((LW * 7 / 16) * K)); TY=$(((LH * 5 / 16) * K))
G=$(sed "s|^nc -l -p 8099|( nc -l -p 6098 >/dev/null; command -v penguin_run >/dev/null \|\| penguin_run() { sh -c \"\$*\"; }; penguin_run 'thunar \$HOME/Desktop >/tmp/thunar-win.log 2>\&1 \&'; sleep 2; penguin_run 'xfce4-terminal --geometry=68x15+$TX+$TY >/tmp/term-win.log 2>\&1 \&' ) \&\nnc -l -p 8099|; s|1280x720x24|${XW}x${XH}x24|" t-x11-desktop-guest.sh)
G=$(printf '%s\n' "$G" | sed 's|/tmp/xfconfd.log; do|/tmp/xfconfd.log /tmp/xfwm4.log /tmp/term-win.log /tmp/thunar-win.log; do|')
# COMPOSITOR=1 or 0: xfwm4's compositor on or off whatever the look says (look/guest.sh)
[ -n "$COMPOSITOR" ] && G=$(printf '%s\n' "$G" | sed "s|^\[ -f /etc/penguin-look.sh \]|export PENGUIN_LOOK_COMPOSITOR=$COMPOSITOR; [ -f /etc/penguin-look.sh ]|")
[ "$K" = 2 ] && G=$(printf '%s\n' "$G" | sed 's|^\[ -f /etc/penguin-look.sh \]|export PENGUIN_LOOK_SCALE=2; [ -f /etc/penguin-look.sh ]|')
DIAG='{ id penguin; cat /etc/penguin-look.conf; grep -h -o "xfwm4 --compositor=[a-z]*" /usr/bin/startxfce4-walios*; grep -o "use_compositing[^/]*" /home/penguin/.config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml; t=$(sed -n "s/.*\"theme\" type=\"string\" value=\"\([^\"]*\)\".*/\1/p" /home/penguin/.config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml); echo "theme $t"; grep -A5 penguin-shadow /usr/share/themes/$t/xfwm4/themerc | tr "\n" " "; echo; grep -i -h -E "composit|shadow" /tmp/xfwm4.log | head -3; ps | grep -E "xfwm4|thunar|terminal" | grep -v grep; } 2>&1 | sed "s/^/@x diag /"'
G=$(printf '%s\n' "$G" | D="$DIAG" awk '/^free -m/ { print ENVIRON["D"] } { print }')   # ENVIRON: awk -v would eat the backslashes
page=look-page.tmp.js; M=${MENU:-40,14}
{ echo "window.LOOK_W = $XW; window.LOOK_H = $XH; window.LOOK_K = $K; window.LOOK_MENU_X = ${M%,*}; window.LOOK_MENU_Y = ${M#*,}; window.LOOK_DRAG = ${DRAG:-0}; window.LOOK_TX = $((LW * 7 / 16)); window.LOOK_TY = $((LH * 5 / 16));"; cat t-look-page.js; } >$page
log=look-$name-$b.log
FILES=${F#,} HOOK=./look/hook.mjs NET=1 NETCFG='{"wisp":"sab"}' NETPAGE=$page TMO=110 BROWSER=$b node -r ./pw-159.cjs run-chrome.mjs linux "$G" 4 >"$log" 2>&1
grep -a -E '@drag|^@x|FAIL|^\[page|crash|panic|^\[console\] \[out\]  ' "$log" | sed 's/^\[console\] \[out\] //' | cut -c1-300
o=${OUT:-look}; rm -f $page
for k in 1:desktop 2:menu 3:windows; do grep -a -o "@jpg${k%%:*} [A-Za-z0-9+/=]*" "$log" | cut -c7- | tr -d '\n' | base64 -d >notes/$o-$name-${k#*:}.jpg 2>/dev/null && [ -s notes/$o-$name-${k#*:}.jpg ] && echo "picture: notes/$o-$name-${k#*:}.jpg"; done
