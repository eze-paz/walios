grep -m1 'model name' /proc/cpuinfo; uname -r; lscpu | grep -iE "L1|L2|L3"
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
mkdir -p o; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm; sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh; chmod +x .x/b/*
P=/usr/bin/python3; B="--experimental-wasm-branch-hinting"; export OPENBLAS_NUM_THREADS=1
perf stat -e cycles,instructions true 2>&1 | grep -q "not supported" && NOPMU=1
rec() { perf record -q -k mono -e "$2" -o a.data -- node $B --perf-prof tests/host/host.js o/144.wasm $P w.py 40 2>&1 | tail -3 | cut -c1-200
  T=$(perf script -i a.data -F time 2>/dev/null | tail -1 | tr -d ' :'); perf inject --jit -i a.data -o b.data 2>&1 | tail -2
  perf script -i b.data -F comm,time,period,event,ip,sym,symoff,dso 2>/dev/null | awk -v t=$T '{for(i=1;i<=3;i++)if($i~/^[0-9]+\.[0-9]+:$/){x=$i+0;break}} x>t-4.2&&x<t-0.2' > s.txt; grep -m2 wasm-function s.txt; python3 .x/cls.py ${N:-16} < s.txt; rm -f a.data b.data jit*; }
for x in 0 4 12; do WALIENV_BLINK_X=$x node $B tests/host/host.js o/st.wasm $P w.py 40 2>&1 | grep -E "dupstat|exitstat" | tail -2 | sed "s/^/out X$x /"; done
if [ "$NOPMU" ]; then rec A "cpu-clock/period=500000/u"; else
rec A "instructions/period=200003/u,cycles/period=200003/u,branches/period=100003/u"
rec B "resource_stalls.sb/period=100003/u,exe_activity.bound_on_loads/period=100003/u,memory_activity.stalls_l1d_miss/period=100003/u,memory_activity.stalls_l2_miss/period=100003/u,cycles/period=500009/u" || true
rec C "idq_bubbles.core/period=1000003/u,l2_rqsts.code_rd_miss/period=2003/u,l2_rqsts.all_code_rd/period=10007/u,dsb2mite_switches.penalty_cycles/period=100003/u"
fi
