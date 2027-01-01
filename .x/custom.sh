grep -m1 'model name' /proc/cpuinfo; chmod +x .x/b/*; export WALI_JIT_STATS=1
sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh
H="node --experimental-wasm-branch-hinting tests/host/host.js"
.x/b/bench1.elf --help 2>&1 | head -5 | sed 's/^/out help /'
$H o/s.wasm .x/b/bench1.elf 2>&1 | grep -aE "steady|out stats" | cut -c1-700 | sed 's/^/out b /'
$H o/s.wasm /usr/bin/python3 w.py 40 2>&1 | grep -aE "^iters|out stats" | sed 's/^/out p /'
