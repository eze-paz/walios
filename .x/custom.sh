# diag: one program in Chromium with the renderer's memory sampled, browser messages and dmesg
grep -m1 'model name' /proc/cpuinfo; free -m | head -2; cat /sys/kernel/mm/transparent_hugepage/enabled /sys/kernel/mm/transparent_hugepage/shmem_enabled
(cd tests/x86 && npm init -y && npm i --no-save playwright@1.63.0 && npx playwright install --with-deps chromium) >/dev/null 2>&1
mkdir -p dl/rt dl/kernel; bb=$(node -e "console.log(require('./tests/farm/request.json').busybox)")
for f in busybox.wasm busybox.links; do bash build/farm/cdn/get.sh "$bb" $f dl/rt/$f; done; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
curl -fsSL --retry 5 -o dl/rt/rootfs.tar.gz "$(node build/farm/cdn/package-index.mjs --url rootfs.tar.gz)"; cp -r kernel/. dl/kernel/
python3 - <<'P'
p='dl/kernel/wali-worker.js'; s=open(p).read()
a="      if (opts.onForkReady) opts.onForkReady();\n"
assert s.count(a)==1
s=s.replace(a,"""      if (src.length > 500*65536) { const t1=performance.now(), d=new BigUint64Array(src.buffer,0,src.length>>>3), F=0xF7F7F7F7F7F7F7F7n, c=new BigUint64Array(this.memory.buffer,0,src.length>>>3); let nz=0,f7=0,mix=0,cn=0; const nm=(x)=>{let n=0,f=0;for(let i=0;i<8192;i+=8){const v=x[i];if(v)n++;if(v===F)f++;}return [n,f];};
        const map=[]; for(let p=0;p<src.length/65536;p++){const s=d.subarray(p*8192,p*8192+8192);const [n,f]=nm(s);if(n){nz++;if(f===n&&n>=1000)f7++;else if(f>100)mix+=f/1024;}if(nm(c.subarray(p*8192,p*8192+8192))[0])cn++; map.push(n?(f===n?'f':f>100?'m':'x'):'.');}
        post(`[host] fork ${(t1-T0).toFixed(1)} ms; of ${src.length/65536} pages ${nz} used, ${cn} copied, ${f7} all poison, in others ${mix.toFixed(1)}; wipe ${wipe?wipe.reduce((n,r)=>n+(r[1]-r[0])/65536,0):0} ${globalThis.FK=(globalThis.FK||0)+1,globalThis.FK===3?map.join('').replace(/(.)\\1{3,}/g,(m,c)=>c+m.length+' '):''}\\n`, 2); }
"""+a)
b="      const pmaps = opts.forkFrom.smaps"
assert s.count(b)==1
s=s.replace(b,"      const T0=performance.now();\n"+b)
open(p,'w').write(s)
P
node --check dl/kernel/wali-worker.js
export X86_FRESH=1 X86_MS=600000 X86_RAW=1
while IFS='|' read -r tag prog build env; do [ -n "$tag" ] || continue
  [ -d $RUNNER_TEMP/r-$prog ] || node tests/x86/real/plan.mjs --only "$prog" --out "$RUNNER_TEMP/r-$prog" >/dev/null 2>&1
  cp o/$build.wasm dl/rt/blink.wasm; sudo dmesg -C; rm -f mem.txt
  ( while sleep 0.5; do ps -eo pid,rss,vsz,args | awk -v t=$SECONDS '/type=renderer/&&!/awk/{r+=$2;if($3>v)v=$3} END{print t, int(r/1024), int(v/1048576)}' ; done > mem.txt ) & S=$!
  DEBUG=pw:browser X86_ENV="$env" X86_TAG=$tag node tests/x86/run.mjs --cases $RUNNER_TEMP/r-$prog --rt dl/rt --kernel dl/kernel >log.txt 2>&1
  kill $S; grep -aE "SPIKE|host\]" log.txt | head -6 | cut -c1-2500 | sed "s/^/out $tag /"
  grep -aE "^vtime|^coi" log.txt | cut -c1-300 | sed "s/^/out $tag /"
  grep -aE "\[err\]" log.txt | grep -avE "dbus|gcm|DevTools|vaapi|GPU|gpu" | cut -c1-400 | grep -v "#[0-9]" | tail -25 | sed "s/^/out $tag /"
  awk -v t=$tag '{if($2>m)m=$2; l=l" "$2} END{print "out",t,"renderer MB max",m," every 0.5 s:",substr(l,length(l)-900)}' mem.txt
  sudo dmesg | tail -5 | cut -c1-250 | sed "s/^/out $tag dmesg /"
done < .x/diag.txt
