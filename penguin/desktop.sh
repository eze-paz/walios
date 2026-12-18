# sh desktop.sh [chromium|firefox|webkit] [out.png]: walios's XFCE desktop demo (demos/desktop.html) on Penguin.
# Fetches the demo's packages from walios's package index (its "desktop" section, without the five apps), puts them in the
# initramfs, runs t-desktop.sh and turns the Xvfb screen it prints into a PNG. About 60 s on the Mac.
# The screen is 768x480 because the output that comes back from the Mac stops at about 2.1 MB.
B=${1:-chromium}; OUT=${2:-desktop-$B.png}; LOG=${LOG:-desktop-$B.log}
SKIP='atril|ristretto|xfce4-taskmanager|netsurf|mousepad|xfce4-terminal'
L=$(node --input-type=module -e "
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const d = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const t = d.desktop.tars.filter((x) => !/^($SKIP)\$/.test(x.name)).map((x) => x.file), a = Object.keys(d.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
console.log([...t, ...Object.values(d.desktop.programs), ...a].join(' '));")
node fetch-bin.mjs $L >/dev/null || exit 1
# '=.' is the root: Git Bash on Windows turns a '=/' into '=C:/Program Files/Git/'
F=; for f in $L; do b=bin/${f##*/}; case $b in *.tar.gz) F="$F,$b=.";; *) n=${b##*/}; n=${n%.wasm}; [ $n = xorg-server ] && n=Xvfb; F="$F,$b=usr/bin/$n";; esac; done
FILES=${F#,} TMO=110 OUT=9000000 BROWSER=$B node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-desktop.sh)" >"$LOG" 2>&1
grep -a "^@t\|FAIL" "$LOG"; python -I xwd2png.py "$LOG" "$OUT"
