# sh browser/t-chromium-x11-run.sh [out.png]: Chromium in a window on Penguin (browser/t-chromium-x11.sh), with walios's desktop
# packages (Xvfb, fonts, XFCE) as the X side; the screen becomes out.png (default chromium-x11.png). Runs on the Mac through the queue (Node).
# PRE: shell lines run first (e.g. export BLINK_NOWASMJIT=1). BLINKWASM: the blink.wasm to use.
# Needs: node browser/fetch.mjs penguin-blink-N and the Chromium root bin/x86/chromium.tar.gz (see t-chromium.sh),
# node browser/apk-x86.mjs bin/x86/xwd.tar.gz xwd. CPUS (default 4).
OUT=${1:-chromium-x11.png}; LOG=${LOG:-chromium-x11.log}
SKIP='atril|ristretto|xfce4-taskmanager|netsurf|mousepad|xfce4-terminal'
L=$(node --input-type=module -e "
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const d = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const t = d.desktop.tars.filter((x) => !/^($SKIP)\$/.test(x.name)).map((x) => x.file), a = Object.keys(d.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
console.log([...t, ...Object.values(d.desktop.programs), ...a].join(' '));")
node fetch-bin.mjs $L >/dev/null || exit 1
# '=.' is the root: Git Bash on Windows turns a '=/' into '=C:/Program Files/Git/'
F=; for f in $L; do b=bin/${f##*/}; case $b in *.tar.gz) F="$F,$b=.";; *) n=${b##*/}; n=${n%.wasm}; [ $n = xorg-server ] && n=Xvfb; F="$F,$b=usr/bin/$n";; esac; done
F="$F,${BLINKWASM:-bin/browser/blink.wasm}=usr/libexec/blink,bin/x86/chromium.tar.gz=opt/x86_64,bin/x86/xwd.tar.gz=opt/x86_64,bin/x86/xclients.tar.gz=opt/x86_64"
S="${PRE:-}
export WAIT=${WAIT:-70} XFCE=${XFCE:-} PAGE=${PAGE:-simple} BLINKFLAGS='${BLINKFLAGS:-}' CHROMEFLAGS='${CHROMEFLAGS:-}' XINFO=${XINFO:-}
$(cat browser/t-chromium-x11.sh)"
FILES=${F#,} OUT=9000000 node run-node.mjs "$S" ${CPUS:-4} 110 >"$LOG" 2>&1
grep -a "^@t\|FAIL\|chromium\|ERROR\|FATAL\|xvfb" "$LOG" | grep -v "^@@" | cut -c1-240 | head -40
python -I -c "
import sys, re, base64, gzip
t = open(sys.argv[1], encoding='utf-8', errors='replace').read()
m = re.search(r'@@FB\s*([A-Za-z0-9+/=\s]+?)\s*@@END', t)
open(sys.argv[2], 'w').write('@@FB ' + base64.b64encode(gzip.decompress(base64.b64decode(re.sub(r'\s', '', m.group(1))))).decode() + ' @@END')
" "$LOG" "$LOG.fb" && python -I xwd2png.py "$LOG.fb" "$OUT"
