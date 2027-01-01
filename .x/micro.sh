# micro.sh: small benchmarks and 40 rounds of plain Python, in node; 144 and each variant in turns
grep -m1 'model name' /proc/cpuinfo; q() { node -p "const r=require('./.x/req.json');$1"; }
mkdir -p o; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm; chmod +x .x/b/*; gcc -O2 -fno-tree-vectorize -static -o ms .x/miss.c; sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh
H="node --experimental-wasm-branch-hinting tests/host/host.js"; .x/b/bench1.elf 2>&1 | awk '/steady_ns/{s=s" "$1" "int($5/1000)} END{print "bench native",s}'; python3 w.py 40 | awk '/^iters/{s=0;for(i=NF-19;i<=NF;i++)s+=$i;print "pyloop native",s*50,"ms a round"}'
m() { env $3 $H o/$2.wasm .x/b/bench1.elf 2>&1 | awk -v v="$1" '/steady_ns/{s=s" "$1" "int($5/1000)} END{print "bench",v,s}'; env $3 $H o/$2.wasm ./ms 2>&1 | grep -a "^miss" | sed "s/^/bench $1 /"
      env $3 $H o/$2.wasm /usr/bin/python3 w.py 40 2>&1 | awk -v v="$1" '/^iters/{s=0;for(i=NF-19;i<=NF;i++)s+=$i;f=0;for(i=2;i<=13;i++)f+=$i;print "pyloop",v,s*50,"ms a round; first 12:",f,"s"}'; }
for i in $(seq $(q 'r.rounds||2')); do m 144 144 X=1; q "(r.variants||[]).map(v=>[v.tag,v.build,Object.entries(v.env||{X:1}).map(([a,b])=>'WALIENV_'+a+'='+b).join(' ')].join('\t')).join('\n')" | while IFS=$'\t' read -r a b c; do [ -n "$a" ] && m "$a" "$b" "$c" </dev/null; done; done
