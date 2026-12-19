# sh t-look.sh [name] [browser]: pictures of the XFCE desktop on Penguin, with Penguin's look (look/, LOOK=0: as walios ships it), headless.
# The desktop of t-x11-desktop.sh plus a Thunar window; writes notes/look-<name>-desktop.jpg and notes/look-<name>-menu.jpg (1280x720).
# LOOK_TAR=<file>: a local look pack instead of the published one (look/look.json).
name=${1:-after}; b=${2:-chromium}
SKIP='atril|ristretto|xfce4-taskmanager|netsurf|mousepad|xfce4-terminal'
L=$(node --input-type=module -e "
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const d = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const t = d.desktop.tars.filter((x) => !/^($SKIP)\$/.test(x.name)).map((x) => x.file), a = Object.keys(d.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
console.log([...t, ...Object.values(d.desktop.programs), ...a].join(' '));")
node fetch-bin.mjs $L >/dev/null || exit 1
[ "$LOOK" = 0 ] || node --input-type=module -e "await (await import('./look/look.mjs')).fetchLook()" || exit 1
F=; for f in $L; do b2=bin/${f##*/}; case $b2 in *.tar.gz) F="$F,$b2=.";; *) n=${b2##*/}; n=${n%.wasm}; [ $n = xorg-server ] && n=Xvfb; F="$F,$b2=usr/bin/$n";; esac; done
G=$(sed 's|^nc -l -p 8099|( sleep 8; thunar /root/Desktop >/tmp/thunar-win.log 2>\&1 \& ) \&\nnc -l -p 8099|' t-x11-desktop-guest.sh)
log=look-$name-$b.log
FILES=${F#,} HOOK=./look/hook.mjs NET=1 NETCFG='{"wisp":"sab"}' NETPAGE=t-look-page.js TMO=110 OUT=4000 BROWSER=$b node -r ./pw-159.cjs run-chrome.mjs linux "$G" 4 >"$log" 2>&1
grep -a -E '^@x|FAIL|^\[page|crash|panic|^\[console\] \[out\]  ' "$log" | sed 's/^\[console\] \[out\] //' | cut -c1-300
for k in 1:desktop 2:menu; do grep -a -o "@jpg${k%%:*} [A-Za-z0-9+/=]*" "$log" | cut -c7- | tr -d '\n' | base64 -d >notes/look-$name-${k#*:}.jpg 2>/dev/null && [ -s notes/look-$name-${k#*:}.jpg ] && echo "picture: notes/look-$name-${k#*:}.jpg"; done
