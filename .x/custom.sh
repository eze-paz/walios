grep -m1 'model name' /proc/cpuinfo; chmod +x .x/b/*
mkdir -p h && cp .x/hop.mjs h/ && (cd h && npm init -y >/dev/null && npm i --no-save wabt >/dev/null 2>&1 && node hop.mjs 2>&1 | head -20 && node hop.mjs 2>&1 | head -20)
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh; mkdir -p pp; cd pp
perf record -q -k mono -e cpu-clock -F 1000 -o a.data -- node --experimental-wasm-branch-hinting --perf-prof ../tests/host/host.js ../o/a.wasm /usr/bin/python3 ../w.py 40 2>&1 | tail -2
perf inject --jit -i a.data -o b.data 2>&1 | tail -1
perf script -i b.data -F ip,sym,symoff,dso 2>/dev/null > s.txt; grep -m3 wasm s.txt
python3 - <<'P'
import re,collections
tot=0; reg=0; h=collections.Counter(); other=collections.Counter()
for l in open('s.txt'):
    if not l.strip(): continue
    tot+=1; m=re.match(r'\s*[0-9a-f]+\s+(.*)\+0x([0-9a-f]+)\s+\((.*)\)',l)
    if not m: other['?']+=1; continue
    n,o,d=m[1],int(m[2],16),m[3]
    if 'wasm-function' in n or re.search(r'\bJS:\*?\d|wasm',n): reg+=1; h[min(o//32,64)]+=1
    other[re.sub(r'\d+','N',n)[:40]]+=1
print('out perf samples',tot,'wasm-ish',reg); print('out perf by 32 bytes from the function start:',' '.join(str(h[i]) for i in range(65)))
for k,v in other.most_common(14): print('out perf',v,k)
P
