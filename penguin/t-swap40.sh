# five Pythons, each filling memory with its own pattern, waiting, then checking every byte
cat > /tmp/p.py <<'P'
import sys, time
k = int(sys.argv[1]); mb = int(sys.argv[2]); b = [bytearray(bytes([k * 10 + i % 7]) * 1048576) for i in range(mb)]
print('filled', k, flush=True); time.sleep(3)
print('ok   program' if all(x.count(k * 10 + i % 7) == 1048576 for i, x in enumerate(b)) else 'FAIL program', k, mb, 'MB', flush=True)
P
for i in 1 2 3 4 5; do python3 /tmp/p.py $i 40 & done; wait
python3 -c "print('ok   pipe', sum(range(10)))" | cat | cat
