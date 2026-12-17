# sh fs-bench-walios.sh [folders]: the same speed script (t-fs-bench.py) on walios's own kernel; /tmp is its memory, /root its browser storage
export TIMING=1 HOOK=./fs-hook.mjs TMO=${TMO:-110} OUT=9000
exec node -r ./pw-159.cjs run-chrome.mjs walios "cat > /tmp/fsbench.py <<'PY'
$(cat t-fs-bench.py)
PY
export N=${N:-1000}; for i in ${1:-/tmp /root}; do echo \"== \$i\"; python3 /tmp/fsbench.py \$i; done; python3 -c 'import numpy' && { echo == numpy; for i in 1 2 3; do python3 -c \"import time; t=time.time(); import numpy; print('import numpy %d ms' % ((time.time()-t)*1000))\"; done; }"
