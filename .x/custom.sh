grep -m1 'model name' /proc/cpuinfo; uname -r; lscpu | grep -iE "L1|L2|L3"
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
mkdir -p o; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm; sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh; chmod +x .x/b/*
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
  perf record -q -k mono -e "$2" -o n.data $P w.py 40 2>&1 >/dev/null | head -5; perf script -i n.data -F comm,time,period,event,ip,sym 2>/dev/null | python3 ev.py n 40 native
  perf record -q -k mono -e "$2" -o a.data -- node $B --perf-prof tests/host/host.js o/144.wasm $P w.py 40 2>&1 | tail -1 | cut -c1-200
  T=$(perf script -i a.data -F time 2>/dev/null | tail -1 | tr -d ' :'); perf inject --jit -i a.data -o b.data 2>&1 | tail -2
  perf script -i b.data -F comm,time,period,event,ip,sym 2>/dev/null | awk -v t=$T '{for(i=1;i<=3;i++)if($i~/^[0-9]+\.[0-9]+:$/){x=$i+0;break}} x>t-4.2&&x<t-0.2' | python3 ev.py a ${N:-16} $1; rm -f a.data b.data jit*; }
rec A "{cycles/period=1000003/u,instructions/period=1000003/u,branches/period=1000003/u,branch-misses/period=20011/u}"
rec B "cycles/period=2000003/u,icache_data.stalls/period=20011/u,itlb_misses.walk_completed/period=2003/u,mem_load_retired.l1_miss/period=50021/u"
rec C "cycles/period=2000003/u,idq_bubbles.core/period=2000003/u,l2_rqsts.code_rd_miss/period=5003/u,icache_data.stalls/period=200003/u,int_misc.clear_resteer_cycles/period=100003/u"
