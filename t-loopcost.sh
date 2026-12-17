# bash t-loopcost.sh none,plain,both [rounds] : best Chromium times of the loop check variants, taking turns in one page
export PKGS= ONLY=. TMO=110 BLOCKS=4095 OUT=60000 MULTI=$1; V=$(echo $1 | tr , ' ')
timeout 118 node -r ./pw-159.cjs run-chrome.mjs linux "i=0; while [ \$i -lt ${2:-4} ]; do for v in $V; do PYTHONPATH=/site-\$v/_shims:/py/Lib:/site-\$v py-\$v /root/loopcost.py \$v; done; i=\$((i+1)); done" 4 > o.log 2>&1
grep "FAIL\|rror" o.log | head -3
awk -v V="$V" '/^@/ { k=$2" "$3; if (!(k in m) || $4+0 < m[k]) m[k]=$4+0; n[k]++; if (!($3 in s)) { s[$3]=1; t[++c]=$3 } } END { split(V, v, " "); printf "%-8s", "ms"; for (i=1;i in v;i++) printf "%10s", v[i]; print "   (rounds " n[v[1]" loop"] ")"; for (j=1;j<=c;j++) { printf "%-8s", t[j]; for (i=1;i in v;i++) printf "%10.2f", m[v[i]" "t[j]]; print "" } }' o.log
