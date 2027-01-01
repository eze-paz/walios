grep -m1 'model name' /proc/cpuinfo; uname -r; nproc
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common python3-venv clang-18 lld-18) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1; mkdir -p o; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn 2>&1 | tail -1; P=/tmp/v/bin/python3
cat > w.py <<'Q'
import time; t0=time.time()
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
print("T import %.2f cpu %.2f"%(time.time()-t0,time.process_time()),flush=True)
Q
$P w.py; $P w.py | sed 's/^/out native /'
if [ -f .x/disp.c ]; then clang-18 --target=wasm32 -O2 -mtail-call -mbulk-memory -nostdlib -Wl,--no-entry -Wl,--export-dynamic -Wl,--initial-memory=33554432 -o disp.wasm .x/disp.c && for i in 1 2; do node .x/disp.mjs | sed 's/^/out /'; done; fi
H="node --experimental-wasm-branch-hinting"
[ -n "$(node -p "require('./.x/req.json').quick||''")" ] && exit 0
for i in 1 2; do $H tests/host/host.js o/144.wasm $P w.py 2>&1 | grep -a "^T" | sed "s/^/out 144 /"; done
[ -f o/stat.wasm ] && WALI_JIT_STATS=1 $H tests/host/host.js o/stat.wasm $P w.py 2>&1 | grep -a "^T\|^.walijit" | cut -c1-280 | sed "s/^/out stat /"
[ -f o/stat.wasm ] && WALI_JIT_STATS=1 $H tests/host/host.js o/stat.wasm $P w.py 2>&1 | grep -a "pairs\|ops" | sed "s/^/full /"
mkdir -p perfout; cd perfout
perf record -q -k mono -e cpu-clock -F 1000 -o a.data -- timeout 300 $H --perf-prof ../tests/host/host.js ../o/144.wasm $P ../w.py 2>&1 | tail -5
perf inject --jit -i a.data -o b.data 2>&1 | tail -2
perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt
python3 ../.x/an3.py; python3 ../.x/an2.py; echo "== two"; cat two.txt | head -9000
