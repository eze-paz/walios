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
R() { env $3 $H tests/host/host.js o/$2.wasm $P w.py 2>&1 | grep -a "^T\|rror\|fault\|walijit. pid\|fastrun" | cut -c1-260 | sed "s/ cpu.*//;s/^/out $1 /"; }
for c in 7; do R stat$c stat "WALIENV_BLINK_COLD=$c WALI_JIT_STATS=1"; R big$c bigstat "WALIENV_BLINK_COLD=$c WALI_JIT_STATS=1"; done
for i in 1 2 3 4; do R 144 144 X=1; R cold7 k WALIENV_BLINK_COLD=7; R big7 big WALIENV_BLINK_COLD=7; done
