# t-warm.sh: bench.py five times in one page, the sum of its 7 workloads each time: first cold, then with the compiled code of the runs before.
# TIMING=1 BLOCKS=4095 BROWSER=firefox node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-warm.sh)" 4; with MULTI=old,new PY="py-old py-new" for versions (to-block.mjs)
for p in ${PY:-python3}; do for i in 1 2 3 4 5; do PYTHONPATH=/py/Lib $p bench.py | awk -v p=$p -v i=$i '/^BENCH [a-z]/ { s += $3; l = l " " $3 } END { printf "@ %s run %d: %.1f  %s\n", p, i, s, l }'; done; done
