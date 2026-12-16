cat > /tmp/w.py <<'P'
import sys, time
x = bytearray(2000000); time.sleep(12)
try: y = bytearray(int(sys.argv[1]) * 1048576); print('ok   grew', flush=True)
except MemoryError: print('FAIL no memory', flush=True)
P
i=0; while [ $i -lt 30 ]; do python3 /tmp/w.py 20 & i=$((i+1)); done; wait; echo finished
