# diag: one program in Chromium with the renderer's memory sampled, browser messages and dmesg
grep -m1 'model name' /proc/cpuinfo; free -m | head -2; cat /sys/kernel/mm/transparent_hugepage/enabled /sys/kernel/mm/transparent_hugepage/shmem_enabled
(cd tests/x86 && npm init -y && npm i --no-save playwright@1.63.0 && npx playwright install --with-deps chromium) >/dev/null 2>&1
mkdir -p dl/rt dl/kernel; bb=$(node -e "console.log(require('./tests/farm/request.json').busybox)")
for f in busybox.wasm busybox.links; do bash build/farm/cdn/get.sh "$bb" $f dl/rt/$f; done; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
curl -fsSL --retry 5 -o dl/rt/rootfs.tar.gz "$(node build/farm/cdn/package-index.mjs --url rootfs.tar.gz)"; cp -r kernel/. dl/kernel/
export X86_FRESH=1 X86_MS=600000 X86_RAW=1
while IFS='|' read -r tag prog build env; do [ -n "$tag" ] || continue
  [ -d $RUNNER_TEMP/r-$prog ] || node tests/x86/real/plan.mjs --only "$prog" --out "$RUNNER_TEMP/r-$prog" >/dev/null 2>&1
  cp o/$build.wasm dl/rt/blink.wasm; sudo dmesg -C; rm -f mem.txt
  ( while sleep 0.5; do ps -eo pid,rss,vsz,args | awk -v t=$SECONDS '/type=renderer/&&!/awk/{r+=$2;if($3>v)v=$3} END{print t, int(r/1024), int(v/1048576)}' ; done > mem.txt ) & S=$!
  DEBUG=pw:browser X86_ENV="$env" X86_TAG=$tag node tests/x86/run.mjs --cases $RUNNER_TEMP/r-$prog --rt dl/rt --kernel dl/kernel >log.txt 2>&1
  kill $S; grep -aE "SPIKE|host\]" log.txt | head -20 | cut -c1-400 | sed "s/^/out $tag /"
  grep -aE "^vtime|^coi" log.txt | cut -c1-300 | sed "s/^/out $tag /"
  grep -aE "\[err\]" log.txt | grep -avE "dbus|gcm|DevTools|vaapi|GPU|gpu" | cut -c1-400 | grep -v "#[0-9]" | tail -25 | sed "s/^/out $tag /"
  awk -v t=$tag '{if($2>m)m=$2; l=l" "$2} END{print "out",t,"renderer MB max",m," every 0.5 s:",substr(l,length(l)-900)}' mem.txt
  sudo dmesg | tail -5 | cut -c1-250 | sed "s/^/out $tag dmesg /"
done < .x/diag.txt
