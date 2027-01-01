grep -m1 'model name' /proc/cpuinfo; uname -r; lscpu | grep -iE "L1|L2|L3|hyperv"
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common valgrind) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
mkdir -p o; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm; sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh
perf stat -e cycles,instructions,branches,branch-misses,L1-icache-load-misses,iTLB-load-misses /usr/bin/python3 w.py 10 2>&1 | sed 's/^/out stat /'
cat /sys/kernel/mm/transparent_hugepage/enabled; node --v8-options | grep -iE "^ +--[a-z-]*(wasm|switch|turbo-)" | cut -c1-160 > vo.txt; wc -l vo.txt; grep -iE "check|table|switch|jump|spectre|mitig|hint|inlin|loop|sched|alloc|split" vo.txt
P=/usr/bin/python3; B="--experimental-wasm-branch-hinting"; export OPENBLAS_NUM_THREADS=1
m() { node $B $2 tests/host/host.js o/144.wasm $P w.py 40 2>&1 | python3 -c "
import sys
for l in sys.stdin:
    if l.startswith('iters'): v=[float(x) for x in l.split()[1:]]; print('out py $1 first 12: %.2f  last 20: %.1f ms'%(sum(v[:12]), sum(v[-20:])*50))
    elif 'rror' in l: print('out', l[:200])"; }
$P w.py 40 | tail -1
for r in 1 2 3; do m base; m nostackcheck --no-wasm-stack-checks; m nobounds --no-wasm-bounds-checks; m noloopopt "--no-wasm-loop-peeling --no-wasm-loop-unrolling"; done
echo always | sudo tee /sys/kernel/mm/transparent_hugepage/enabled /sys/kernel/mm/transparent_hugepage/defrag >/dev/null; m thp; m thp
(node $B tests/host/host.js o/144.wasm $P w.py 40 >/dev/null 2>&1 & p=$!; sleep 9; awk '/^[0-9a-f]+-/{h=$0} /^AnonHuge/{if($2>0)print "out huge",$2,h} /^Rss/{r=$2} /^VmFlags/{if(h~/ rwx/||h~/ r-x/)x+=r} END{print "out exec rss kB",x}' /proc/$p/smaps | sort -k3 -n | tail -12; wait)
echo madvise | sudo tee /sys/kernel/mm/transparent_hugepage/enabled >/dev/null
for n in 10 40; do WALI_JIT_STATS=1 node $B tests/host/host.js o/st.wasm $P w.py $n 2>&1 | grep -A4 walijit | sed "s/^/out st$n /"; done
for n in 2 6; do valgrind --tool=callgrind --callgrind-out-file=cg.$n $P w.py $n 2>&1 | grep refs | sed "s/^/out native Ir $n /"; done
mkdir -p perfout; cd perfout
perf record -q -k mono -e cpu-clock -F 2000 -o n.data $P ../w.py 300 >/dev/null 2>&1; perf report -i n.data --stdio --percent-limit 0.8 2>/dev/null | grep -v "^#" | head -40
perf record -q -k mono -e cpu-clock -F 2000 -o a.data -- node $B --perf-prof ../tests/host/host.js ../o/144.wasm $P ../w.py 60 2>&1 | tail -3
perf inject --jit -i a.data -o b.data 2>&1 | tail -2; perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt
python3 ../.x/an.py > an.txt; head -60 an.txt | sed 's/^/out an /'
ls -la top.txt; gzip -9 -c top.txt > ../out/top.txt.gz; python3 ../.x/hot.py top.txt
