grep -m1 'model name' /proc/cpuinfo; nproc; export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1
(cd tests/x86 && npm init -y && npm i --no-save playwright@1.63.0 && npx playwright install --with-deps chromium) >/dev/null 2>&1
/usr/bin/python3 -m venv /tmp/v && /tmp/v/bin/pip -q install scikit-learn pandas scipy 2>&1 | tail -1; P=/tmp/v/bin/python3
bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm >/dev/null; mkdir -p rec
sed -i "s|^      const X = this.inst.exports, t = X.__indirect_function_table;|      if (process.env.AOT_DUMP) fs.writeFileSync(process.env.AOT_DUMP + '/' + (this._jitMods \|\| 0) + '.wasm', bytes);\n&|" tests/host/host.js; grep -c AOT_DUMP tests/host/host.js
ALL="w-py w-pandas w-sklearn w-scipy"
for c in $ALL; do node -e "import('./tests/x86/real/list.mjs').then(m=>{let r;const f=(x,d)=>{if(!x||typeof x!=='object'||d>6)return;if(x.id==='py-$c')r=x;for(const v of Object.values(x))f(v,d+1)};f({...m},0);require('fs').writeFileSync('$c.py',r.argv[2])})"; done
H="tests/host/host.js"; N="--experimental-wasm-branch-hinting"; E="$N --no-liftoff --no-wasm-lazy-compilation"
r() { local tag=$1 c=$2 b=$3 fl="$4"; shift 4; env "$@" /usr/bin/time -f "aot-time wall %e user %U sys %S MB %M" timeout 400 node $fl $H o/$b.wasm $P $c.py 2>&1 | grep -aE "^T |^aot|rror|trap" | head -5 | cut -c1-260 | sed "s/^/out $c $tag: /"; }
K=WALIENV_BLINK_AOTNOCHK=1; L=WALIENV_BLINK_AOT; W=WALIENV_BLINK_AOTWHAT=1
for c in $ALL; do r record $c a "$N" WALIENV_BLINK_AOTREC=$PWD/rec/$c; done; ls -la rec; gzip -k9c rec/w-sklearn | wc -c
for c in $ALL; do
  O=; for o in $ALL; do [ $o = $c ] || O=$O:$PWD/rec/$o; done; O=${O#:}
  for i in 1 2; do
    r 144 $c 144 "$N" X=1
    r own-hot-paid $c a "$N" $L=$PWD/rec/$c $W
    r others-hot-paid $c a "$N" $L=$O $W
  done
  r own-all-free-nochk $c a "$E" $L=$PWD/rec/$c $K WALIENV_BLINK_AOTCLK=1
done
X=$(readlink -f $P); V=$(python3 -c "
import sys
d=open('rec/w-py','rb').read(); import struct
n=struct.unpack_from('<I',d)[0]; p=4
for i in range(n):
    l=struct.unpack_from('<I',d,p)[0]; s=d[p+4:p+4+l].decode(); p+=4+l
    if 'python3' in s.split('/')[-1]: print(s); break"); echo "out exe $V"
python3 .x/static.py $X -0x400000 rec/static $V; mkdir -p d/static d/hot d/opt d/one
for i in 1 2; do r static-free w-py a "$E" $L=$PWD/rec/static $K WALIENV_BLINK_AOTCLK=1 WALIENV_BLINK_AOTBATCH=1024; done
r static-dump w-py a "$N" AOT_DUMP=$PWD/d/static $L=$PWD/rec/static $K WALIENV_BLINK_AOTBATCH=1024 WALIENV_BLINK_WASMJIT_HOT=65000
r hot-dump w-sklearn a "$N" AOT_DUMP=$PWD/d/hot $L=$PWD/rec/w-sklearn $K $W WALIENV_BLINK_AOTBATCH=1024 WALIENV_BLINK_WASMJIT_HOT=65000
for k in static hot; do node $E --allow-natives-syntax .x/ser.js d/$k $k; node $N --liftoff-only --no-wasm-lazy-compilation --allow-natives-syntax .x/ser.js d/$k $k-liftoff; done
f=$(ls -S d/static | head -1); cp d/static/$f d/one/
# real Chromium: one page, one process after another: plain, record, own list, plain, own list
mkdir -p dl/rt dl/kernel; bb=$(node -e "console.log(require('./tests/farm/request.json').busybox)")
for f in busybox.wasm busybox.links; do bash build/farm/cdn/get.sh "$bb" $f dl/rt/$f; done >/dev/null
curl -fsSL --retry 5 -o dl/rt/rootfs.tar.gz "$(node build/farm/cdn/package-index.mjs --url rootfs.tar.gz)"; cp -r kernel/. dl/kernel/; cp o/a.wasm dl/rt/blink.wasm
unset OPENBLAS_NUM_THREADS OMP_NUM_THREADS PYTHONHASHSEED
for c in w-py w-pandas w-sklearn w-torch; do
  node tests/x86/real/plan.mjs --only py-$c --out $RUNNER_TEMP/real 2>&1 | grep vtime | sed 's/^/out /'
  export X86_ARGV=$(node -e "
    const r=JSON.parse(require('fs').readFileSync('$RUNNER_TEMP/real/cases.json'))[0],q=(s)=>\"'\"+s.replace(/'/g,\"'\\\\''\")+\"'\",p=r.argv.map(q).join(' ');
    const t=(n,e)=>'echo \"T tag '+n+'\" >&2; '+e+' '+p+';';
    console.log(JSON.stringify({[r.t]:['/bin/sh','-c',t('plain','')+t('record','BLINK_AOTREC=/rec')+t('own-hot','BLINK_AOT=/rec BLINK_AOTWHAT=1')+t('plain','')+t('own-hot','BLINK_AOT=/rec BLINK_AOTWHAT=1')+t('own-all','BLINK_AOT=/rec')]}))")
  X86_TAIL=3000 X86_FRESH=1 X86_MS=900000 X86_RAW=1 node tests/x86/run.mjs --cases $RUNNER_TEMP/real --rt dl/rt --kernel dl/kernel 2>&1 | grep -aE "^vtime|^aot|^coi" | cut -c1-300 | sed "s/^/out chrome $c /"
done
