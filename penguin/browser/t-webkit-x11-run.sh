# sh browser/t-webkit-x11-run.sh [out.png]: WebKitGTK's MiniBrowser in a window on Penguin (browser/t-webkit-x11.sh), with walios's
# desktop packages (Xvfb, fonts, GTK data) as the X side; the screen becomes out.png (default webkit-x11.png). Runs on the Mac through
# the queue (Node). Needs bin/webkit2gtk-4.1.pkg.tar.gz (walios farm package webkit2gtk-4.1). PRE: shell lines run first. CPUS (default 4).
OUT=${1:-webkit-x11.png}; LOG=${LOG:-webkit-x11.log}
SKIP='atril|ristretto|xfce4-taskmanager|netsurf|mousepad|xfce4-terminal'
L=$(node --input-type=module -e "
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const d = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const t = d.desktop.tars.filter((x) => !/^($SKIP)\$/.test(x.name)).map((x) => x.file), a = Object.keys(d.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
console.log([...t, ...Object.values(d.desktop.programs), ...a, ...['xwd', 'xwininfo', 'xprop'].map((p) => d.packages[p].file)].join(' '));")
node fetch-bin.mjs $L >/dev/null || exit 1
# '=.' is the root: Git Bash on Windows turns a '=/' into '=C:/Program Files/Git/'
F=; for f in $L; do b=bin/${f##*/}; case $b in *.tar.gz) F="$F,$b=.";; *) n=${b##*/}; n=${n%.wasm}; [ $n = xorg-server ] && n=Xvfb; F="$F,$b=usr/bin/$n";; esac; done
F="$F,bin/webkit2gtk-4.1.pkg.tar.gz=."
# ICUDATA=file.tar.gz: ICU's data file as an extra package (a webkit2gtk-4.1 package older than farm run 268 has none)
[ -n "${ICUDATA:-}" ] && F="$F,$ICUDATA=."
S="${PRE:-}
export SOON=${SOON:-} WAIT=${WAIT:-60} PAGE=${PAGE:-simple} MBFLAGS='${MBFLAGS:-}'
$(cat browser/t-webkit-x11.sh)"
FILES=${F#,} OUT=9000000 node run-node.mjs "$S" ${CPUS:-4} 110 >"$LOG" 2>&1
grep -a "^@t\|FAIL\|MiniBrowser\|WebKit\|ERROR\|trap\|js ran\|xvfb\|screen.xwd" "$LOG" | grep -v "^@@" | cut -c1-260 | head -50
python -I -c "
import sys, re, base64, gzip
t = open(sys.argv[1], encoding='utf-8', errors='replace').read()
m = re.search(r'@@FB\s*([A-Za-z0-9+/=\s]+?)\s*@@END', t)
open(sys.argv[2], 'w').write('@@FB ' + base64.b64encode(gzip.decompress(base64.b64decode(re.sub(r'\s', '', m.group(1))))).decode() + ' @@END')
" "$LOG" "$LOG.fb" && python -I xwd2png.py "$LOG.fb" "$OUT"
