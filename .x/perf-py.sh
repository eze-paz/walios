grep -m1 'model name' /proc/cpuinfo; uname -r
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0
mkdir -p perfout; export OPENBLAS_NUM_THREADS=1
node -e "import('./tests/x86/real/list.mjs').then(m=>{const l=Object.values(m).flat(9).concat();const f=(x)=>{for(const c of Array.isArray(x)?x:Object.values(x||{})){if(c&&typeof c==='object'){if(JSON.stringify(c).includes('collections.Counter')&&!Array.isArray(c)){return c}const r=f(c);if(r)return r}}};const c=f(l);console.log(JSON.stringify(c).slice(0,3000))})" > perfout/case.json; head -c 600 perfout/case.json; echo
cat > w.py <<'P'
import time,sys,os; N=int(sys.argv[1]); t0=time.time()
import json,re,collections
t1=time.time(); L=[t1]
for _ in range(N):
    d = [{"id": i, "name": "n%d" % (i * 7 % 1000), "v": [i, i / 3, str(i)]} for i in range(6000)]
    s = json.dumps(d); e = json.loads(s); c = collections.Counter(x["name"] for x in e)
    r = (len(s), len(re.findall(r'"n(\d+)"', s)), sum(c.values()), sum(hash(k) & 1 for k in map(str, range(50000))) > 0, sorted(e, key=lambda x: x["name"])[5]["id"]); L.append(time.time())
print("iters", " ".join("%.2f"%(b-a) for a,b in zip(L,L[1:])), flush=True)
t2=time.time(); print("T import %.2f work %.2f cpu %.2f"%(t1-t0,t2-t1,time.process_time()),flush=True)
P
P=/usr/bin/python3; $P w.py 40
bash build/farm/cdn/get.sh blink-wali-137 blink.wasm o/137.wasm; gcc -O2 -static -o mic .x/mic.c
ev() { case $1 in *:*) echo "WALIENV_${1#*:}";; esac; }
m() { env $(ev $1) node --experimental-wasm-branch-hinting tests/host/host.js o/${1%%:*}.wasm $P w.py 40 2>&1 | python3 -c "
import sys
for l in sys.stdin:
    if l.startswith('iters'): v=[float(x) for x in l.split()[1:]]; print('$1 first 12: %.2f  last 20: %.1f ms each'%(sum(v[:12]), sum(v[-20:])*50))"; }
for r in 1 2 3; do for v in 137 "$@"; do m $v; done; done
for v in 137 "$@" 137 "$@"; do env $(ev $v) node --experimental-wasm-branch-hinting tests/host/host.js o/${v%%:*}.wasm ./mic 2>&1 | awk -v v=$v '/^mic/{s=s" "$NF} END{print "mic",v,s}'; done
V=${@: -1}; export $(ev $V); V=${V%%:*}
cd perfout
perf record -q -k mono -e cpu-clock -F 1000 -o a.data -- timeout 200 node --experimental-wasm-branch-hinting --perf-prof ../tests/host/host.js ../o/$V.wasm $P ../w.py 40 2>&1 | tail -5
perf inject --jit -i a.data -o b.data 2>&1 | tail -2
perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt; head -3 s.txt; grep -m3 "wasm-function" s.txt
python3 ../.x/an.py | tee an.txt | head -150
rm -f a.data b.data jitted-*.so jit-*.dump s.txt *v8.log
