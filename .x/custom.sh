grep -m1 'model name' /proc/cpuinfo; export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1
(sudo apt-get update -qq; sudo apt-get install -y -qq linux-tools-$(uname -r) linux-tools-common binaryen) >/dev/null 2>&1; sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0 >/dev/null
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn pandas scipy 2>&1 | tail -1; /tmp/v/bin/pip -q install torch --index-url https://download.pytorch.org/whl/cpu 2>&1 | tail -1; P=/tmp/v/bin/python3
bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm >/dev/null; mkdir -p rec
sed -i "s|^      const X = this.inst.exports, t = X.__indirect_function_table;|      if (process.env.AOT_DUMP) fs.writeFileSync(process.env.AOT_DUMP + '/' + (this._jitMods \|\| 0) + '.wasm', bytes);\n&|" tests/host/host.js; grep -c AOT_DUMP tests/host/host.js
ALL="w-py w-pandas w-sklearn w-torch"
for c in $ALL; do node -e "import('./tests/x86/real/list.mjs').then(m=>{let r;const f=(x,d)=>{if(!x||typeof x!=='object'||d>6)return;if(x.id==='py-$c')r=x;for(const v of Object.values(x))f(v,d+1)};f({...m},0);require('fs').writeFileSync('$c.py',r.argv[2])})"; done
H="tests/host/host.js"; N="--experimental-wasm-branch-hinting"; E="$N --no-liftoff --no-wasm-lazy-compilation"
r() { local tag=$1 c=$2 b=$3 fl="$4"; shift 4; env "$@" timeout 400 node $fl $H o/$b.wasm $P $c.py 2>&1 | grep -aE "^T |^aot|rror|trap" | head -5 | sed "s/^/out $c $tag: /"; }
K=WALIENV_BLINK_AOTNOCHK=1
for c in $ALL; do
  $P $c.py 2>&1 | grep "^T" | sed "s/^/out $c native: /"
  r record $c a "$N" WALIENV_BLINK_AOTREC=$PWD/rec/$c
  A=WALIENV_BLINK_AOT=$PWD/rec/$c
  for i in 1 2; do
    r 144 $c 144 "$N" X=1
    r all-free-nochk-4M $c b "$E" $A $K WALIENV_BLINK_AOTCLK=1
    r hot-v8-pays $c a "$N" $A WALIENV_BLINK_AOTCLK=2 WALIENV_BLINK_AOTWHAT=1
    r hot-all-paid $c a "$N" $A WALIENV_BLINK_AOTWHAT=1
  done
done
# the whole python binary, from its disassembly
cat > b.py <<'Q'
import ctypes; print("BASE %#x"%ctypes.cast(ctypes.pythonapi.Py_IsInitialized,ctypes.c_void_p).value)
Q
X=$(readlink -f $P); V=$(readelf -W --dyn-syms $X | awk '$8=="Py_IsInitialized"{print $2}'); B=$(node $N $H o/144.wasm $P b.py | awk '/BASE/{print $2}'); echo "out base $B sym $V"
python3 .x/static.py $X $((B - 0x$V)) rec/static; mkdir -p d/static d/hot d/opt
for i in 1 2; do r static-free w-py b "$E" WALIENV_BLINK_AOT=$PWD/rec/static $K WALIENV_BLINK_AOTCLK=1 WALIENV_BLINK_AOTBATCH=1024; done
r static-dump w-py b "$N" AOT_DUMP=$PWD/d/static WALIENV_BLINK_AOT=$PWD/rec/static $K WALIENV_BLINK_AOTBATCH=1024 WALIENV_BLINK_WASMJIT_HOT=65000
r hot-dump w-sklearn b "$N" AOT_DUMP=$PWD/d/hot WALIENV_BLINK_AOT=$PWD/rec/w-sklearn $K WALIENV_BLINK_AOTWHAT=1 WALIENV_BLINK_AOTBATCH=1024 WALIENV_BLINK_WASMJIT_HOT=65000
for k in static hot; do node $E --allow-natives-syntax .x/ser.js d/$k $k; node $N --liftoff-only --no-wasm-lazy-compilation --allow-natives-syntax .x/ser.js d/$k $k-liftoff; done
f=$(ls -S d/static | head -1); ls -la d/static/$f; /usr/bin/time -f "out wasm-opt %es %MKB" wasm-opt -all -O2 d/static/$f -o d/opt/0.wasm 2>&1 | tail -2; ls -la d/opt
mkdir -p d/one; cp d/static/$f d/one/; node $E --allow-natives-syntax .x/ser.js d/one one-plain; node $E --allow-natives-syntax .x/ser.js d/opt one-opt
# what is left in the ceiling run
mkdir -p perfout; cd perfout
for v in 144 b; do
  [ $v = b ] && export WALIENV_BLINK_AOT=$PWD/../rec/w-sklearn $K WALIENV_BLINK_AOTCLK=1
  F="$N"; [ $v = b ] && F="$E"
  perf record -q -k mono -e cpu-clock -F 500 -o a.data -- timeout 300 node $F --perf-prof ../tests/host/host.js ../o/$v.wasm $P ../w-sklearn.py 2>&1 | grep -a "^T"
  perf inject --jit -i a.data -o b.data 2>&1 | tail -1
  perf script -i b.data -F comm,time,ip,sym,symoff,dso 2>/dev/null > s.txt
  python3 - $v <<'Q'
import re,collections,sys
C=collections.Counter(); D=collections.Counter()
for l in open('s.txt'):
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s*([0-9a-f]+)\s+(.*)\s+\(([^()]*(?:\([^)]*\))?[^()]*)\)\s*$',l)
    if not m or not m[1].startswith(('MainThread','node')): continue
    s=m[4].split('+')[0]
    if s.startswith('JS:wasm-function'): D['generated '+s.rsplit('-',1)[-1]]+=2
    elif s.startswith('JS:'): D['blink+js']+=2; C[s]+=2
    else: D['node/kernel']+=2; C['N '+s]+=2
print('out prof',sys.argv[1],'ms',dict(D))
for k,v in C.most_common(28): print('out prof',sys.argv[1],v,k[:90])
Q
  rm -f a.data b.data jitted-*.so jit-*.dump s.txt *v8.log
done
