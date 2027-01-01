grep -m1 'model name' /proc/cpuinfo
gcc -O2 -fPIC -shared -ftls-model=global-dynamic -o libtl.so .x/tlib.c; gcc -O2 -fno-builtin -o tls .x/tls.c -L. -ltl -Wl,-rpath,$PWD; objdump -d libtl.so | grep -A8 "<tl>:" | sed 's/^/out asm /'
H="node --experimental-wasm-branch-hinting tests/host/host.js"; echo "out tls native $(./tls)"
for i in 1 2; do for v in X=1 BLINK_D16=1; do echo "out tls blink $v $(WALIENV_LD_LIBRARY_PATH=$PWD env WALIENV_$v $H o/cpu.wasm ./tls 2>&1 | tail -1)"; done; done
# which instructions still go to handlers
python3 -m venv /tmp/v && /tmp/v/bin/pip -q install pandas scikit-learn 2>&1 | tail -1
sed -n "/^mkdir -p W; python3/,/^P$/p" .x/custom-who.sh > mk.sh; bash mk.sh
for p in py pandas sklearn; do WALI_JIT_STATS=1 WALIENV_OPENBLAS_NUM_THREADS=1 WALIENV_OMP_NUM_THREADS=1 $H o/stat.wasm /tmp/v/bin/python3 W/w_$p.py 2>&1 | grep -aE "^T |walijit" | cut -c1-1500 | sed "s/^/out $p /"; done
