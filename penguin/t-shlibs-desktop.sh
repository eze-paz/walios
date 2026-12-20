# sh t-shlibs-desktop.sh <chromium|firefox|webkit> <static|shared> [out.png]: walios's XFCE desktop (desktop.sh's packages) with today's static
# programs, or with the shared-library build (bin/shlibs/: walios-shlibs.tar.gz and the rebuilt packages, from release pg-shared-libs-N,
# SHLIBS_TAG=...). Prints @d download (compressed and unpacked bytes), @i initramfs, @t start times (shlibs/desktop-guest.sh: settled = the four
# XFCE programs running and the screen unchanged for 5 s), @p shared memory touched (the pool's pages, run-chrome [pool] line; /proc has no VmRSS for Penguin programs), @f free; writes the screen as a PNG.
B=${1:-chromium}; V=${2:-shared}; OUT=${3:-shlibs-desktop-$B-$V.png}; LOG=${LOG:-shlibs-desktop-$B-$V.log}
SKIP='atril|ristretto|xfce4-taskmanager|netsurf|mousepad|xfce4-terminal'
L=$(node --input-type=module -e "
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const d = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const t = d.desktop.tars.filter((x) => !/^($SKIP)\$/.test(x.name)).map((x) => x.file), a = Object.keys(d.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
console.log([...t, ...Object.values(d.desktop.programs), ...a].join(' '));")
node fetch-bin.mjs $L >/dev/null || exit 1
if [ "$V" = shared ] && [ ! -f bin/shlibs/walios-shlibs.tar.gz ]; then
  T=${SHLIBS_TAG:?set SHLIBS_TAG=pg-shared-libs-N (the release) or put its files in bin/shlibs/}; mkdir -p bin/shlibs
  for f in walios-shlibs.tar.gz sizes.json xfconf.pkg.tar.gz exo.pkg.tar.gz xfwm4.pkg.tar.gz xfce4-panel.pkg.tar.gz xfdesktop.pkg.tar.gz thunar.pkg.tar.gz xfce4-settings.pkg.tar.gz; do
    curl -fsSL -o bin/shlibs/$f https://github.com/eze-paz/walios/releases/download/$T/$f || rm -f bin/shlibs/$f; done
fi
F=; for f in $L; do b=bin/${f##*/}; case $b in
  *.tar.gz) [ "$V" = shared ] && [ -f bin/shlibs/${b##*/} ] && b=bin/shlibs/${b##*/}; F="$F,$b=.";;
  *) n=${b##*/}; n=${n%.wasm}; [ $n = xorg-server ] && n=Xvfb; F="$F,$b=usr/bin/$n";; esac; done
[ "$V" = shared ] && F="$F,bin/shlibs/walios-shlibs.tar.gz=."
F=${F#,}
node -e "const fs=require('fs'),z=require('zlib');let c=0,u=0;for(const s of process.argv[1].split(',')){const f=s.slice(0,s.lastIndexOf('='));const b=fs.readFileSync(f);c+=b.length;u+=/\.gz$/.test(f)?z.gunzipSync(b).length:b.length}console.log('@d download '+c+' bytes compressed, '+u+' bytes unpacked (tar)')" "$F" | tee "$LOG.d"
# shlibs/mem-hook.mjs also reads process.env.GCTRACE, process.env.SNAP and process.env.JSFLAGS (named here so that remote.mjs passes them to the Mac)
HK=size; [ -n "${MEM:-}" ] && HK=mem && export MIRROR=1   # MEM=1: also the whole browser's memory once settled (shlibs/mem-hook.mjs, macOS)
FILES=$F TIMING=1 TMO=110 OUT=9000000 BROWSER=$B HOOK=./shlibs/$HK-hook.mjs node -r ./pw-159.cjs run-chrome.mjs linux "$(cat ${GUEST:-shlibs/desktop-guest.sh})" >"$LOG" 2>&1
cat "$LOG.d" >> "$LOG"; awk '/^\[pool\]/{for(i=2;i<=NF;i++){split($i,a,"=");v[a[1]]=a[2]} print "@p shared memory touched " v["touched"]*65536 " bytes, peak " v["peak"]*65536 " bytes"}' "$LOG" >> "$LOG"; grep -a "^@[dtimfp] \|FAIL\|error while loading\|\[ld\]" "$LOG" | head -40; python -I xwd2png.py "$LOG" "$OUT"
