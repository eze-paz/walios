grep -m1 'model name' /proc/cpuinfo
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh; mkdir -p pp; cd pp
perf record -q -k mono -e cpu-clock -F 1000 -o a.data -- node --experimental-wasm-branch-hinting --perf-prof ../tests/host/host.js ../o/a.wasm /usr/bin/python3 ../w.py 40 2>&1 | tail -2
perf inject --jit -i a.data -o b.data 2>&1 | tail -1
perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt; grep -m3 wasm-f s.txt
python3 ../.x/entry.py
