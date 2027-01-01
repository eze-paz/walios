grep -m1 'model name' /proc/cpuinfo; nproc
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
(cd tests/x86 && npm init -y && npm i --no-save playwright@1.63.0 && npx playwright install --with-deps chromium) >/dev/null 2>&1
mkdir -p dl/rt dl/kernel; bb=$(node -e "console.log(require('./tests/farm/request.json').busybox)"); cp tests/x86/run.mjs run.orig; python3 .x/seq.py
for f in busybox.wasm busybox.links; do bash build/farm/cdn/get.sh "$bb" $f dl/rt/$f; done >/dev/null
curl -fsSL --retry 5 -o dl/rt/rootfs.tar.gz "$(node build/farm/cdn/package-index.mjs --url rootfs.tar.gz)"; cp -r kernel/. dl/kernel/; cp o/a.wasm dl/rt/blink.wasm
export X86_SEQ='[["plain",""],["record","BLINK_AOTREC=/rec"],["own-hot","BLINK_AOT=/rec BLINK_AOTWHAT=1"],["plain",""],["own-hot","BLINK_AOT=/rec BLINK_AOTWHAT=1"],["own-all","BLINK_AOT=/rec"]]'
for c in w-py w-pandas w-sklearn w-scipy w-torch; do
  node tests/x86/real/plan.mjs --only py-$c --out $RUNNER_TEMP/real 2>&1 | grep vtime | sed 's/^/out /'
  X86_FRESH=1 X86_MS=900000 X86_RAW=1 node tests/x86/run.mjs --cases $RUNNER_TEMP/real --rt dl/rt --kernel dl/kernel 2>&1 | grep -aE "^T |^aot|/rec|^coi|rror|trap" | cut -c1-260 | sed "s/^/out chrome $c /"
done
# what is left in the ceiling run (node)
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn 2>&1 | tail -1; P=/tmp/v/bin/python3; c=w-sklearn
node -e "import('./tests/x86/real/list.mjs').then(m=>{let r;const f=(x,d)=>{if(!x||typeof x!=='object'||d>6)return;if(x.id==='py-$c')r=x;for(const v of Object.values(x))f(v,d+1)};f({...m},0);require('fs').writeFileSync('$c.py',r.argv[2])})"
N="--experimental-wasm-branch-hinting"; E="$N --no-liftoff --no-wasm-lazy-compilation"
WALIENV_BLINK_AOTREC=$PWD/rec node $N tests/host/host.js o/a.wasm $P $c.py 2>&1 | grep -a "^T\|^aot" | sed 's/^/out prof rec /'
mkdir -p perfout; cd perfout; export WALIENV_BLINK_AOT=$PWD/../rec WALIENV_BLINK_AOTNOCHK=1 WALIENV_BLINK_AOTCLK=1
perf record -q -k mono -e cpu-clock -F 500 -o a.data -- timeout 300 node $E --perf-prof ../tests/host/host.js ../o/a.wasm $P ../$c.py 2>&1 | grep -a "^T\|^aot" | sed 's/^/out prof run /'
perf inject --jit -i a.data -o b.data 2>&1 | tail -1
perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt
python3 - <<'Q'
import re,collections
C=collections.Counter(); D=collections.Counter(); G=collections.Counter()
for l in open('s.txt'):
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s*([0-9a-f]+)\s+(.*)\s+\(([^()]*(?:\([^)]*\))?[^()]*)\)\s*$',l)
    if not m or not m[1].startswith(('MainThread','node')): continue
    s=m[4].split('+')[0]
    if s.startswith('JS:wasm-function'): D['generated '+s.rsplit('-',1)[-1]]+=2; G[m[5]+s]+=2
    elif s.startswith('JS:'): D['blink+js']+=2; C[s]+=2
    else: D['node/kernel']+=2
print('out prof ceiling ms',dict(D),'generated functions',len(G),'top10',sum(v for _,v in G.most_common(10)),'top100',sum(v for _,v in G.most_common(100)),'top1000',sum(v for _,v in G.most_common(1000)))
for k,v in C.most_common(25): print('out prof ceiling',v,k[:90])
Q
