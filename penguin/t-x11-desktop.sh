# sh t-x11-desktop.sh [chromium firefox webkit]: walios's XFCE desktop (demos/desktop.html) on Penguin, shown the way that page shows it: the page
# connects to Xvfb with 'tcp-open' and reads its screen in place with 'fbuf-open' (walios-x11.js unchanged). Builds on the spike's desktop.sh
# (walios-linux-spike 75ee938): its packages, /etc/passwd and /etc/group, xfconfd started by hand. Writes notes/x11-desktop-<browser>.png (from the page).
SKIP='atril|ristretto|xfce4-taskmanager|netsurf|mousepad|xfce4-terminal'
L=$(node --input-type=module -e "
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const d = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const t = d.desktop.tars.filter((x) => !/^($SKIP)\$/.test(x.name)).map((x) => x.file), a = Object.keys(d.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
console.log([...t, ...Object.values(d.desktop.programs), ...a].join(' '));")
node fetch-bin.mjs $L >/dev/null || exit 1
# '=.' is the root: Git Bash on Windows turns a '=/' into '=C:/Program Files/Git/'
F=; for f in $L; do b=bin/${f##*/}; case $b in *.tar.gz) F="$F,$b=.";; *) n=${b##*/}; n=${n%.wasm}; [ $n = xorg-server ] && n=Xvfb; F="$F,$b=usr/bin/$n";; esac; done
for b in ${*:-chromium firefox webkit}; do
  echo "== $b"; log=${LOG:-x11-desktop-$b.log}
  FILES=${F#,} NET=${NET-1} NETCFG=${NETCFG-'{"wisp":"sab"}'} NETPAGE=${NETPAGE:-t-x11-desktop-page.js} TMO=110 OUT=9000 BROWSER=$b node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-x11-desktop-guest.sh)" 4 >"$log" 2>&1
  grep -a -E '^@x|ok |FAIL|^\[page|crash|panic|^\[console\] \[out\]  ' "$log" | sed 's/^\[console\] \[out\] //' | cut -c1-400
  grep -a -o '@png [A-Za-z0-9+/=]*' "$log" | cut -c6- | tr -d '\n' | base64 -d >notes/x11-desktop-$b.png 2>/dev/null && echo "picture: notes/x11-desktop-$b.png"
done
