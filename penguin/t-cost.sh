# bash t-cost.sh sep,old,new [rounds] [cpu|np|bench] : best times of several versions of Python, taking turns in one page (names: to-block.mjs).
# cpu = bench.py's 7 workloads in short slices, np = numpy and small loops, bench = bench.py itself. BROWSER=firefox|webkit with PW=./pw-browsers.cjs
what=${3:-cpu}; [ $what = np ] && export MULTINP=1; export PKGS= ONLY=. TMO=110 BLOCKS=4095 OUT=90000 MULTI=$1 TIMING=1; V=$(echo $1 | tr , ' '); O=${LOG:-o.log}
[ $what = np ] && cmd='PYTHONPATH=/site-$v/_shims:/py/Lib:/site-$v py-$v /root/loopcost.py $v np' || cmd='PYTHONPATH=/py/Lib py-$v /root/loopcost.py $v'
[ $what = bench ] && cmd='PYTHONPATH=/py/Lib py-$v /root/bench.py 3 | sed "s/BENCH \(.*\) .* /@ $v \1 /"'
node -r ${PW:-./pw-159.cjs} run-chrome.mjs linux "i=0; while [ \$i -lt ${2:-3} ]; do for v in $V; do $cmd; done; i=\$((i+1)); done" 4 > $O 2>&1
grep "FAIL\|rror\|rashed" $O | head -5
awk -v V="$V" '/^@/ { k=$2" "$3; if (!(k in m) || $4+0 < m[k]) m[k]=$4+0; n[k]++; if (!($3 in s)) { s[$3]=1; t[++c]=$3 } } END { split(V, v, " "); printf "%-14s", "ms"; for (i=1;i in v;i++) printf "%10s", v[i]; print "   (" n[v[1]" "t[1]] " times)"; for (j=1;j<=c;j++) { printf "%-14s", t[j]; for (i=1;i in v;i++) { printf "%10.2f", m[v[i]" "t[j]]; a[i]+=m[v[i]" "t[j]] } print "" } printf "%-14s", "sum"; for (i=1;i in v;i++) printf "%10.1f", a[i]; print "" }' $O
