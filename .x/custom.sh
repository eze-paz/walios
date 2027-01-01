grep -m1 'model name' /proc/cpuinfo; nproc; mkdir -p o; sed -n "/^cat > w.py/,/^P$/p" .x/perf-py.sh > mk.sh; bash mk.sh; chmod +x .x/b/*
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1 WALIENV_BLINK_CSTAT=1
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn 2>&1 | tail -1; P=/tmp/v/bin/python3
node -e "import('./tests/x86/real/list.mjs').then(m=>{let r;const f=(x,d)=>{if(!x||typeof x!=='object'||d>6)return;if(x.id==='py-w-sklearn')r=x;for(const v of Object.values(x))f(v,d+1)};f({...m},0);require('fs').writeFileSync('sk.py',r.argv[2])})"
N="--experimental-wasm-branch-hinting --trace-wasm-compilation-times"
s() { n=$1; shift; for p in "w.py 40" sk.py; do
  env $(node -p "Object.entries($1).map(([a,b])=>'WALIENV_'+a+'='+b).join(' ')") /usr/bin/time -f "maxrss %M KB user %U" timeout 300 node $N tests/host/host.js o/x.wasm $P $p > l.txt 2> e.txt; cat e.txt >> l.txt; [ "$n $p" = "0 w.py 40" ] && grep -a "ompiled function" l.txt | grep -a TurboFan | head -2 | sed 's/^/out sample /'
  python3 - "$n" "$p" <<'Q'
import re,sys
t=open('l.txt',errors='replace').read(); c={}
for m in re.finditer(r'[Cc]ompiled (?:function|wasm)[^\n]*?using (\w+), took (\d+) ms(?: \(\d+ ms[^)]*\))? and (\d+)[^\n]*?(?:codesize (\d+)[^\n]*)?\n',t):
    a=c.setdefault(m[1],[0,0,0,0]); a[0]+=1; a[1]+=int(m[2]); a[2]+=int(m[4] or 0); a[3]+=int(m[3])
st=re.findall(r'cstat .*',t); T=re.findall(r'^T .*',t,re.M)
print('out',sys.argv[1],sys.argv[2],T[-1:],re.findall(r"maxrss .*",t),'|',max(st,key=len) if st else t[-300:],',|V8 n ms code mem',c)
Q
done; }
node -p "require('./.x/req.json').variants.map(v=>v.tag+' '+JSON.stringify(v.env)).join('\n')" | while read a b; do s $a "$b" </dev/null; done
