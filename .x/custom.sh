grep -m1 'model name' /proc/cpuinfo; uname -r; nproc
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common python3-venv) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn 2>&1 | tail -1; P=/tmp/v/bin/python3
cat > w.py <<'Q'
import time; t0=time.time()
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
print("T import %.2f cpu %.2f"%(time.time()-t0,time.process_time()),flush=True)
Q
H="node --experimental-wasm-branch-hinting"
R() { env $3 WALI_JIT_STATS=1 $H tests/host/host.js o/$2.wasm $P w.py 2>&1 | grep -a "^T\|walijit. pid" | cut -c1-260 | sed "s/ cpu.*//;s/^/out $1 /"; }
for i in 1 2 3; do for h in 500 1000 2000 4000 8000 16000; do R hot$h k WALIENV_BLINK_WASMJIT_HOT=$h; done; done
mkdir -p perfout; cd perfout
for h in 250 2000 8000; do echo "out ==== hot $h"; export WALIENV_BLINK_WASMJIT_HOT=$h
perf record -q -k mono -e cpu-clock -F 1000 -o a.data -- timeout 300 $H --perf-prof ../tests/host/host.js ../o/k.wasm $P ../w.py 2>&1 | tail -5
perf inject --jit -i a.data -o b.data 2>&1 | tail -2
perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt
python3 ../.x/an3.py | sed "s/^/h$h /;s/^h$h out/out h$h/"; rm -f *.dump jitted-*.so; done
