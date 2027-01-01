grep -m1 'model name' /proc/cpuinfo; uname -r; lscpu | grep -iE "L1|L2|L3"
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm; sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh; chmod +x .x/b/*
P=/usr/bin/python3; B="--experimental-wasm-branch-hinting"; export OPENBLAS_NUM_THREADS=1
perf stat -e cycles,instructions true 2>&1 | grep -q "not supported" && { echo "out NO PMU HERE"; exit 0; }
cat > ev.py <<'P'
import sys,re,collections
C=collections.Counter()
for l in sys.stdin:
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s+(\d+)\s+(\S+?):\S*\s+([0-9a-f]+)\s+(.*)$',l) or re.match(r'\s*(\S+)\s+([\d.]+):\s+(\d+)\s+(\S+)\s+([0-9a-f]+)\s+(.*)$',l)
    if not m: C['bad']+=1; continue
    c,t,p,e,_,s=m.groups(); e=e.rstrip(':')
    k='native' if sys.argv[1]=='n' else 'workers' if c!='MainThread' else 'j' if 'wasm-function[0]-' in s else 'gen' if 'wasm-function' in s else 'blink' if 'JS:' in s else 'node'
    C[(e,k)]+=int(p)
n=int(sys.argv[2]); ks=['native'] if sys.argv[1]=='n' else ['gen','j','blink','node','workers']
for e in sorted({x[0] for x in C if x!='bad'}): print('out ev',sys.argv[3],e,' '.join('%s %.3f'%(k,C[(e,k)]/n/1e6) for k in ks),'M per round')
print('bad',C['bad'])
P
rec() { # tag events
  perf record -q -k mono -e "$2" -o n.data $P w.py 40 >/dev/null 2>&1; perf script -i n.data -F comm,time,period,event,ip,sym 2>/dev/null | python3 ev.py n 40 native
  perf record -q -k mono -e "$2" -o a.data -- node $B --perf-prof tests/host/host.js o/144.wasm $P w.py 40 2>&1 | tail -1 | cut -c1-200
  T=$(perf script -i a.data -F time 2>/dev/null | tail -1 | tr -d ' :'); perf inject --jit -i a.data -o b.data 2>&1 | tail -2
  perf script -i b.data -F comm,time,period,event,ip,sym 2>/dev/null | awk -v t=$T '{for(i=1;i<=3;i++)if($i~/^[0-9]+\.[0-9]+:$/){x=$i+0;break}} x>t-4.2&&x<t-0.2' | python3 ev.py a ${N:-16} $1; rm -f a.data b.data jit*; }
rec A "{cycles:u/period=1000003/,instructions:u/period=1000003/,branches:u/period=1000003/,branch-misses:u/period=20011/}"
rec B "cycles:u/period=2000003/,L1-icache-load-misses:u/period=20011/,iTLB-load-misses:u/period=2003/,L1-dcache-load-misses:u/period=50021/"
rec C "cycles:u/period=2000003/,l2_rqsts.code_rd_miss:u/period=5003/,icache_data.stalls:u/period=200003/,int_misc.clear_resteer_cycles:u/period=100003/"
perf list 2>/dev/null | grep -iE "topdown|slots|idq_bubbles|icache" | head -20
for x in "$P w.py 60" "node $B tests/host/host.js o/144.wasm $P w.py 40"; do perf stat -D 5000 -M TopdownL1 $x 2>&1 | grep -iE "%|bound|retir|slots|rror" | sed 's/^/out td /'; perf stat -D 5000 --topdown $x 2>&1 | tail -6 | sed 's/^/out td2 /'; done
