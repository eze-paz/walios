grep -m1 'model name' /proc/cpuinfo; uname -r
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common python3-venv) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0
mkdir -p perfout; export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn 2>&1 | tail -1; P=/tmp/v/bin/python3
cat > w.py <<'Q'
import time; t0=time.time()
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
print("T import %.2f cpu %.2f"%(time.time()-t0,time.process_time()),flush=True)
Q
$P w.py; $P w.py; bash build/farm/cdn/get.sh blink-wali-137 blink.wasm o/137.wasm
run() { env $2 $3 node --experimental-wasm-branch-hinting $4 tests/host/host.js o/$1.wasm $P w.py 2>&1 | grep -a "^T" | sed "s/^/$1 $2 $3 $4 /"; }
V=${@: -1}
for r in 1 2; do run 137; run $V; run $V "" "" --no-wasm-tier-up; run $V "" "" --no-liftoff; done
cd perfout
perf record -q -k mono -e cpu-clock -F 1000 -o a.data -- timeout 300 node --experimental-wasm-branch-hinting --perf-prof ../tests/host/host.js ../o/$V.wasm $P ../w.py 2>&1 | tail -5
perf inject --jit -i a.data -o b.data 2>&1 | tail -2
perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt
python3 ../.x/an.py | tee an.txt | head -150
python3 - <<'Q'
import re,collections
C=collections.Counter(); n=0
for l in open('s.txt'):
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s*([0-9a-f]+)\s+(.*)\s+\(([^()]*(?:\([^)]*\))?[^()]*)\)\s*$',l)
    if not m: continue
    s=m[4].split('+')[0]
    if m[1]!='MainThread': C['W '+s]+=1
    elif not s.startswith('JS:wasm-function'): C['M '+s]+=1
for k,v in C.most_common(90): print('top',v,k[:120])
Q
rm -f a.data b.data jitted-*.so jit-*.dump s.txt *v8.log
