grep -m1 'model name' /proc/cpuinfo; uname -r; lscpu | grep -iE "L1|L2|L3"
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
mkdir -p o; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm; sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh; chmod +x .x/b/*
P=/usr/bin/python3; B="--experimental-wasm-branch-hinting"; export OPENBLAS_NUM_THREADS=1
perf stat -e cycles,instructions true 2>&1 | grep -q "not supported" && NOPMU=1
m() { WALIENV_BLINK_X=$1 node $B tests/host/host.js o/x.wasm $P w.py 80 2>&1 | python3 -c "
import sys
for l in sys.stdin:
    if l.startswith('iters'): v=[float(x) for x in l.split()[1:]]; print('out py X$1 first 12: %.2f  13-40: %.1f  41-80: %.1f ms'%(sum(v[:12]), sum(v[12:40])/28*1000, sum(v[40:])*25))"; }
for r in 1 2 3; do for x in 0 4 16 36 52; do m $x; done; done
for x in 0 36 52; do WALIENV_BLINK_X=$x node $B tests/host/host.js o/st.wasm $P w.py 40 2>&1 | grep -E "dupstat|exitstat" | tail -2 | sed "s/^/out X$x /"; done
[ "$NOPMU" ] && exit 0
cat > ev.py <<'Q'
import sys,re,collections
C=collections.Counter()
for l in sys.stdin:
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s+(\d+)\s+(\S+)\s+([0-9a-f]+)\s+(.*)$',l)
    if not m or m[1]!='MainThread': continue
    s=m[6]; C[(m[4].split('/')[0],'j' if 'wasm-function[0]-' in s else 'gen' if 'wasm-function' in s else 'blink' if 'JS:' in s else 'node')]+=int(m[3])
for e in sorted({x[0] for x in C}): print('out ev X'+sys.argv[1],e,' '.join('%s %.2f'%(k,C[(e,k)]/1e6) for k in ['gen','j','blink','node']),'M in the last 4 s')
Q
for x in 0 52 36; do WALIENV_BLINK_X=$x perf record -q -k mono -e "cycles/period=1000003/u,instructions/period=1000003/u,br_misp_retired.all_branches/period=5003/u,icache_data.stalls/period=100003/u,mem_load_retired.l1_miss/period=20011/u" -o a.data -- node $B --perf-prof tests/host/host.js o/x.wasm $P w.py 60 2>&1 | tail -1 | cut -c1-200
  T=$(perf script -i a.data -F time 2>/dev/null | tail -1 | tr -d ' :'); perf inject --jit -i a.data -o b.data 2>&1 | tail -2
  perf script -i b.data -F comm,time,period,event,ip,sym 2>/dev/null | awk -v t=$T '{for(i=1;i<=3;i++)if($i~/^[0-9]+\.[0-9]+:$/){x=$i+0;break}} x>t-4.2&&x<t-0.2' | python3 ev.py $x; rm -f a.data b.data jit*; done
