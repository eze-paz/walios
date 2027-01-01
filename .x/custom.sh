grep -m1 'model name' /proc/cpuinfo; export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn pandas scipy 2>&1 | tail -1; P=/tmp/v/bin/python3
bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm >/dev/null; mkdir -p rec
for c in ${PROGS:-w-py w-pandas w-sklearn w-scipy}; do node -e "import('./tests/x86/real/list.mjs').then(m=>{let r;const f=(x,d)=>{if(!x||typeof x!=='object'||d>6)return;if(x.id==='py-$c')r=x;for(const v of Object.values(x))f(v,d+1)};f({...m},0);require('fs').writeFileSync('$c.py',r.argv[2])})"; done
H="tests/host/host.js"; N="--experimental-wasm-branch-hinting"; E="$N --no-liftoff --no-wasm-lazy-compilation"
r() { local tag=$1 c=$2 b=$3 fl="$4"; shift 4; env "$@" timeout 400 node $fl $H o/$b.wasm $P $c.py 2>&1 | grep -aE "^T |^aot|rror|trap" | head -5 | sed "s/^/out $c $tag: /"; }
for c in ${PROGS:-w-py w-pandas w-sklearn w-scipy}; do
  $P $c.py 2>&1 | grep "^T" | sed "s/^/out $c native: /"; $P $c.py 2>&1 | grep "^T" | sed "s/^/out $c native: /"
  r record $c a "$N" WALIENV_BLINK_AOTREC=$PWD/rec/$c; ls -la rec/$c
  A=WALIENV_BLINK_AOT=$PWD/rec/$c
  for i in 1 2; do
    r 144 $c 144 "$N" X=1
    r 144-eager $c 144 "$E" X=1
    r aot-all-free-eager $c a "$E" $A WALIENV_BLINK_AOTCLK=1
    r aot-hot-free-eager $c a "$E" $A WALIENV_BLINK_AOTCLK=1 WALIENV_BLINK_AOTWHAT=1
    r aot-all-v8-pays $c a "$N" $A WALIENV_BLINK_AOTCLK=2
  done
done
