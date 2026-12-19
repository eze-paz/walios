# t-tabmem.sh: phases for t-tabmem.mjs (memory of the tab). Each "@MEM x" is measured 2.5 s after it appears, while the script sleeps.
grep -E "MemTotal|MemFree|Shmem:|^Cached" /proc/meminfo 2>/dev/null; echo "@MEM idle"; sleep 5
python3 bench.py 1 >/dev/null; echo "@MEM after-python"; sleep 5
i=0; while [ $i -lt 30 ]; do sh -c 'a=$(seq 1 20000); echo ${#a}' >/dev/null; i=$((i+1)); done; echo "@MEM after-shells"; sleep 5
python3 -c "x = bytearray(300 << 20); print(len(x))"; echo "@MEM after-300MB"; sleep 5
sleep 10; grep -E "MemFree|Shmem:|^Cached" /proc/meminfo 2>/dev/null; echo "@MEM idle-15s"; sleep 5
